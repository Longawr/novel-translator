import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

import aiosqlite

from app.config import load_runtime_config, resolve_llm_credential_pool
from app.core.cleaner import chunk_text
from app.core.dictionary import filter_relevant_glossary
from app.core.llm_client import (
    analyze_story_bible,
    polish_chapter_consistency,
    repair_hanzi_segments,
    translate_chunk_with_retry,
)
from app.core.qa import HANZI_RE, normalize_output_text, run_qa_checks
from app.database import get_db
from app.schemas import BootstrapStoryBibleResponse, TranslateChapterResponse


def _new_batch_queues() -> list[asyncio.Queue[dict[str, Any]]]:
    return []


@dataclass
class BatchJob:
    job_id: str
    project_id: int
    total: int
    completed: int = 0
    done: bool = False
    cancelled: bool = False
    created_at: float = field(default_factory=time.time)
    queues: list[asyncio.Queue[dict[str, Any]]] = field(
        default_factory=_new_batch_queues
    )

    def publish(self, event: dict[str, Any]) -> None:
        for q in list(self.queues):
            q.put_nowait(event)


_active_jobs: dict[str, BatchJob] = {}
_bootstrap_locks: dict[int, asyncio.Lock] = {}


def _get_bootstrap_lock(project_id: int) -> asyncio.Lock:
    lock = _bootstrap_locks.get(project_id)
    if lock is None:
        lock = asyncio.Lock()
        _bootstrap_locks[project_id] = lock
    return lock


def _prune_finished_jobs() -> None:
    now = time.time()
    finished = [j for j in _active_jobs.values() if j.done]
    for job in finished:
        if now - job.created_at > 3600:
            _active_jobs.pop(job.job_id, None)
    remaining_done = sorted((j for j in _active_jobs.values() if j.done), key=lambda x: x.created_at)
    for job in remaining_done[:-20]:
        _active_jobs.pop(job.job_id, None)


def get_job(job_id: str) -> BatchJob | None:
    return _active_jobs.get(job_id)


def get_active_project_job(project_id: int) -> BatchJob | None:
    for job in reversed(list(_active_jobs.values())):
        if job.project_id == project_id and not job.done:
            return job
    return None


def cancel_job(job_id: str) -> BatchJob | None:
    job = _active_jobs.get(job_id)
    if job and not job.done:
        job.cancelled = True
    return job


async def _load_project_context(
    project_id: int,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    async with get_db() as db:
        proj_cur = await db.execute("SELECT * FROM projects WHERE id = ?", (project_id,))
        proj_row = await proj_cur.fetchone()
        if not proj_row:
            raise ValueError(f"Không tìm thấy truyện ID {project_id}")

        gloss_cur = await db.execute(
            "SELECT source_term, target_term, category, aliases, note, is_verified FROM glossary WHERE project_id = ?",
            (project_id,),
        )
        glossary = [dict(r) for r in await gloss_cur.fetchall()]

    return dict(proj_row), glossary


async def _get_previous_context(
    project_id: int, chapter_index: int, limit: int = 2
) -> tuple[str, str]:
    """Return (rolling_summary_text, previous_chapter_translated_tail)."""
    async with get_db() as db:
        sum_cur = await db.execute(
            """
            SELECT chapter_index, summary
            FROM chapters
            WHERE project_id = ? AND chapter_index < ? AND summary != ''
            ORDER BY chapter_index DESC
            LIMIT ?
            """,
            (project_id, chapter_index, limit),
        )
        sum_rows = await sum_cur.fetchall()

        tail_cur = await db.execute(
            """
            SELECT content_translated
            FROM chapters
            WHERE project_id = ? AND chapter_index < ? AND content_translated != ''
            ORDER BY chapter_index DESC
            LIMIT 1
            """,
            (project_id, chapter_index),
        )
        tail_row = await tail_cur.fetchone()

    summary_text = ""
    if sum_rows:
        summary_text = "\n".join(
            f"Chương {r['chapter_index']}: {r['summary']}"
            for r in reversed(list(sum_rows))
        )

    tail_text = ""
    if tail_row and tail_row["content_translated"]:
        tail_text = tail_row["content_translated"][-550:].strip()

    return summary_text, tail_text


async def _upsert_suggested_entities(
    db: aiosqlite.Connection, project_id: int, entities: list[dict[str, str]]
) -> None:
    """Insert newly discovered entities as unverified and fill missing aliases/notes without overwriting verified terms."""
    for ent in entities:
        await db.execute(
            """
            INSERT INTO glossary (project_id, source_term, target_term, category, aliases, note, is_verified)
            VALUES (?, ?, ?, ?, ?, ?, 0)
            ON CONFLICT(project_id, source_term) DO UPDATE SET
                aliases = CASE
                    WHEN glossary.aliases = '' AND excluded.aliases != '' THEN excluded.aliases
                    ELSE glossary.aliases
                END,
                note = CASE
                    WHEN glossary.note = '' AND excluded.note != '' THEN excluded.note
                    ELSE glossary.note
                END
            """,
            (
                project_id,
                ent["source"],
                ent["target"],
                ent["category"],
                ent.get("aliases", ""),
                ent.get("note", ""),
            ),
        )


async def bootstrap_project_bible(
    project_id: int, sample_chapters: int = 3, overwrite_style: bool = True
) -> BootstrapStoryBibleResponse:
    """Analyze opening chapters to generate style_prompt and seed glossary entries."""
    async with get_db() as db:
        proj_cur = await db.execute("SELECT * FROM projects WHERE id = ?", (project_id,))
        proj_row = await proj_cur.fetchone()
        if not proj_row:
            raise ValueError(f"Không tìm thấy truyện ID {project_id}")
        proj = dict(proj_row)

        chap_cur = await db.execute(
            """
            SELECT chapter_index, title_raw, content_raw
            FROM chapters
            WHERE project_id = ?
            ORDER BY chapter_index ASC
            LIMIT ?
            """,
            (project_id, sample_chapters),
        )
        chapters = await chap_cur.fetchall()

    if not chapters:
        raise ValueError("Truyện chưa có chương nào để phân tích.")

    sample_text = "\n\n".join(
        f"=== Chương {c['chapter_index']}: {c['title_raw']} ===\n{c['content_raw'][:3000]}"
        for c in chapters
    )
    bible = await analyze_story_bible(sample_text=sample_text)

    async with get_db() as db:
        if bible.style_prompt and (overwrite_style or not proj["style_prompt"]):
            await db.execute(
                "UPDATE projects SET style_prompt = ? WHERE id = ?",
                (bible.style_prompt, project_id),
            )

        await _upsert_suggested_entities(db, project_id, bible.entities)
        await db.commit()

    return {
        "style_prompt": bible.style_prompt,
        "entities_found": len(bible.entities),
    }


async def _ensure_auto_bootstrap_for_first_chapter(project_id: int) -> bool:
    """Auto-prepare style_prompt and initial glossary before translating chapter 1 when >= 2 chapters exist."""
    bootstrap_step = load_runtime_config()["workflow"]["bootstrap"]
    if not bootstrap_step["enabled"]:
        return False
    try:
        resolve_llm_credential_pool("bootstrap")
    except ValueError:
        return False

    async with _get_bootstrap_lock(project_id):
        async with get_db() as db:
            proj_cur = await db.execute(
                "SELECT style_prompt FROM projects WHERE id = ?",
                (project_id,),
            )
            proj_row = await proj_cur.fetchone()
            if not proj_row or str(proj_row["style_prompt"] or "").strip():
                return False

            cnt_cur = await db.execute(
                "SELECT COUNT(*) AS cnt FROM chapters WHERE project_id = ?",
                (project_id,),
            )
            cnt_row = await cnt_cur.fetchone()
            chapter_count = int(cnt_row["cnt"]) if cnt_row is not None else 0

        if chapter_count < 2:
            return False

        await bootstrap_project_bible(
            project_id,
            sample_chapters=min(3, chapter_count),
            overwrite_style=False,
        )
        return True


async def _auto_repair_leftover_hanzi(
    translated_text: str,
    glossary: list[dict[str, Any]],
) -> str:
    """Send only lines containing leftover Hanzi back to LLM for targeted completion."""
    lines = translated_text.split("\n")
    bad_indices = [i for i, line in enumerate(lines) if HANZI_RE.search(line)]
    if not bad_indices:
        return translated_text

    # Batch up to 12 affected lines in one repair call
    target_indices = bad_indices[:12]
    segments_block = "\n---\n".join(lines[i] for i in target_indices)
    try:
        repaired_block = await repair_hanzi_segments(
            segments_block=segments_block,
            matched_glossary=glossary,
        )
    except ValueError:
        raise
    except Exception:
        return translated_text

    repaired_parts = [part.strip() for part in repaired_block.split("\n---\n")]
    if len(repaired_parts) == len(target_indices):
        for idx, repaired_line in zip(target_indices, repaired_parts):
            if repaired_line:
                lines[idx] = repaired_line
        return "\n".join(lines)

    return translated_text


async def compute_chapter_qa(
    project_id: int,
    raw_text: str,
    translated_text: str,
) -> str:
    """Recompute QA warnings for a chapter against current project glossary."""
    async with get_db() as db:
        cur = await db.execute(
            "SELECT source_term, target_term, category, aliases, note, is_verified FROM glossary WHERE project_id = ?",
            (project_id,),
        )
        glossary = [dict(r) for r in await cur.fetchall()]
    matched = filter_relevant_glossary(raw_text, glossary)
    return " | ".join(run_qa_checks(raw_text, translated_text, matched))


async def translate_single_chapter(
    chapter_id: int,
    use_rolling_summary: bool = True,
    run_polish: bool | None = None,
) -> TranslateChapterResponse:
    """Translate a chapter end-to-end with Two-Tier memory and Multi-Pass QA."""
    async with get_db() as db:
        cur = await db.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,))
        chap_row = await cur.fetchone()
        if not chap_row:
            raise ValueError(f"Không tìm thấy chương ID {chapter_id}")
        chapter = dict(chap_row)

        await db.execute(
            "UPDATE chapters SET status = 'translating', error_message = '' WHERE id = ?",
            (chapter_id,),
        )
        await db.commit()

    project_id = chapter["project_id"]
    try:
        if int(chapter["chapter_index"]) == 1:
            await _ensure_auto_bootstrap_for_first_chapter(project_id)
        project, glossary = await _load_project_context(project_id)
        if use_rolling_summary:
            prev_summary, prev_tail = await _get_previous_context(
                project_id, chapter["chapter_index"]
            )
        else:
            prev_summary, prev_tail = "", ""

        chunks = chunk_text(chapter["content_raw"], max_chars=2400)
        translated_parts: list[str] = []
        chunk_summaries: list[str] = []
        all_matched_by_src: dict[str, dict[str, Any]] = {}
        collected_entities: list[dict[str, str]] = []
        translated_title = chapter["title_translated"]

        rolling_ctx = prev_summary
        current_tail = prev_tail
        for idx, chunk in enumerate(chunks):
            matched_gloss = filter_relevant_glossary(
                (chapter["title_raw"] if idx == 0 else "") + "\n" + chunk,
                glossary,
            )
            for item in matched_gloss:
                all_matched_by_src[item["source_term"]] = item

            res = await translate_chunk_with_retry(
                style_prompt=project["style_prompt"],
                raw_chunk=chunk,
                title_raw=chapter["title_raw"] if idx == 0 else "",
                previous_summary=rolling_ctx,
                previous_tail=current_tail,
                matched_glossary=matched_gloss,
            )

            if idx == 0 and res.translated_title:
                translated_title = res.translated_title
            translated_parts.append(res.translated_text)
            if res.translated_text:
                current_tail = res.translated_text[-550:].strip()
            if res.summary:
                chunk_summaries.append(res.summary)
                rolling_ctx = (rolling_ctx + "\n" + res.summary).strip()[-1000:]
            collected_entities.extend(res.new_entities)

        full_translated = normalize_output_text("\n\n".join(translated_parts))
        unique_glossary = list(all_matched_by_src.values())

        # Pass 2: Repair leftover Hanzi lines automatically (if enabled in workflow)
        workflow_cfg = load_runtime_config()["workflow"]
        repair_enabled = workflow_cfg["repair"]["enabled"]
        if repair_enabled and HANZI_RE.search(full_translated):
            repaired = await _auto_repair_leftover_hanzi(
                full_translated, unique_glossary
            )
            full_translated = normalize_output_text(repaired)

        # Pass 3 (optional): Unify tone & glossary across multi-chunk chapter
        effective_polish = (
            workflow_cfg["polish"]["enabled"]
            if run_polish is None
            else bool(run_polish)
        )
        if effective_polish and len(chunks) > 1:
            polished = await polish_chapter_consistency(
                style_prompt=project["style_prompt"],
                translated_text=full_translated,
                matched_glossary=unique_glossary,
            )
            full_translated = normalize_output_text(polished)

        full_summary = " ".join(chunk_summaries).strip()
        warnings = run_qa_checks(chapter["content_raw"], full_translated, unique_glossary)
        qa_text = " | ".join(warnings)

        async with get_db() as db:
            await db.execute(
                """
                UPDATE chapters
                SET title_translated = ?,
                    content_translated = ?,
                    summary = ?,
                    status = 'done',
                    error_message = '',
                    qa_warnings = ?
                WHERE id = ?
                """,
                (translated_title, full_translated, full_summary, qa_text, chapter_id),
            )
            await _upsert_suggested_entities(db, project_id, collected_entities)
            await db.commit()

        return {
            "chapter_id": chapter_id,
            "chapter_index": chapter["chapter_index"],
            "status": "done",
            "qa_warnings": qa_text,
        }

    except Exception as exc:
        err_msg = str(exc)
        async with get_db() as db:
            await db.execute(
                "UPDATE chapters SET status = 'error', error_message = ? WHERE id = ?",
                (err_msg, chapter_id),
            )
            await db.commit()
        return {
            "chapter_id": chapter_id,
            "chapter_index": chapter["chapter_index"],
            "status": "error",
            "error_message": err_msg,
        }


async def start_batch_job(
    project_id: int,
    start_index: int | None = None,
    end_index: int | None = None,
    chapter_ids: list[int] | None = None,
    use_rolling_summary: bool = True,
    overwrite_done: bool = False,
    run_polish: bool | None = None,
) -> BatchJob:
    """Create and launch a background batch translation job with SSE updates."""
    _prune_finished_jobs()
    if get_active_project_job(project_id):
        raise ValueError("Truyện này đang có tiến trình dịch hàng loạt đang chạy.")

    async with get_db() as db:
        if chapter_ids:
            placeholders = ", ".join("?" for _ in chapter_ids)
            query = (
                f"SELECT id, chapter_index, status FROM chapters "
                f"WHERE project_id = ? AND id IN ({placeholders}) "
                f"ORDER BY chapter_index ASC"
            )
            cur = await db.execute(query, (project_id, *chapter_ids))
        else:
            if start_index is None or end_index is None:
                raise ValueError("Vui lòng chọn khoảng chương hoặc danh sách chương cần dịch.")
            query = (
                "SELECT id, chapter_index, status FROM chapters "
                "WHERE project_id = ? AND chapter_index BETWEEN ? AND ? "
                "ORDER BY chapter_index ASC"
            )
            cur = await db.execute(query, (project_id, start_index, end_index))
        rows = [dict(r) for r in await cur.fetchall()]

    targets = [
        r for r in rows if overwrite_done or r["status"] in ("pending", "error")
    ]
    if targets:
        resolve_llm_credential_pool("translate")
        workflow_cfg = load_runtime_config()["workflow"]
        if workflow_cfg["repair"]["enabled"]:
            resolve_llm_credential_pool("repair")
        effective_polish = (
            workflow_cfg["polish"]["enabled"]
            if run_polish is None
            else bool(run_polish)
        )
        if effective_polish:
            resolve_llm_credential_pool("polish")

    job_id = uuid.uuid4().hex[:12]
    job = BatchJob(job_id=job_id, project_id=project_id, total=len(targets))
    _active_jobs[job_id] = job

    async def _runner() -> None:
        try:
            if not targets:
                job.done = True
                job.publish({"type": "complete", "completed": 0, "total": 0, "cancelled": False})
                return

            if use_rolling_summary:
                # Sequential to pass rolling summary from chapter N to N+1
                for item in targets:
                    if job.cancelled:
                        break
                    job.publish({
                        "type": "progress",
                        "chapter_id": item["id"],
                        "chapter_index": item["chapter_index"],
                        "status": "translating",
                        "completed": job.completed,
                        "total": job.total,
                    })
                    res = await translate_single_chapter(
                        item["id"],
                        use_rolling_summary=True,
                        run_polish=run_polish,
                    )
                    job.completed += 1
                    job.publish({
                        "type": "chapter_done",
                        **res,
                        "completed": job.completed,
                        "total": job.total,
                    })
            else:
                cfg = load_runtime_config()
                sem = asyncio.Semaphore(max(1, cfg["max_concurrency"]))

                async def _worker(item: dict[str, Any]) -> None:
                    async with sem:
                        if job.cancelled:
                            return
                        job.publish({
                            "type": "progress",
                            "chapter_id": item["id"],
                            "chapter_index": item["chapter_index"],
                            "status": "translating",
                            "completed": job.completed,
                            "total": job.total,
                        })
                        res = await translate_single_chapter(
                            item["id"],
                            use_rolling_summary=False,
                            run_polish=run_polish,
                        )
                        job.completed += 1
                        job.publish({
                            "type": "chapter_done",
                            **res,
                            "completed": job.completed,
                            "total": job.total,
                        })

                first_targets = [
                    item for item in targets if int(item["chapter_index"]) == 1
                ]
                later_targets = [
                    item for item in targets if int(item["chapter_index"]) != 1
                ]
                if first_targets:
                    await asyncio.gather(*(_worker(item) for item in first_targets))
                if not job.cancelled and later_targets:
                    await asyncio.gather(*(_worker(item) for item in later_targets))
        finally:
            job.done = True
            job.publish({
                "type": "complete",
                "completed": job.completed,
                "total": job.total,
                "cancelled": job.cancelled,
            })

    asyncio.create_task(_runner())
    return job
