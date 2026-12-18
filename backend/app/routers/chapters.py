import asyncio
import json
from typing import Any, AsyncIterator, Literal
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from app.core.cleaner import classify_chapter_title, compute_content_hash
from app.core.dictionary import (
    convert_to_sino_vietnamese,
    convert_to_sino_vietnamese_tokens,
    filter_relevant_glossary,
)
from app.core.source_lookup import lookup_source_segment, suggest_term_entry
from app.core.translator import (
    cancel_job,
    compute_chapter_qa,
    get_active_project_job,
    get_job,
    start_batch_job,
    translate_single_chapter,
)
from app.database import get_db
from app.schemas import (
    BatchDeleteChaptersRequest,
    BatchTranslateRequest,
    ActiveJobResponse,
    CancelBatchJobResponse,
    ChapterDetailOut,
    ChapterMergeRequest,
    ChapterReorderRequest,
    ChapterSourceLookupRequest,
    ChapterSourceLookupResponse,
    ChapterSplitRequest,
    ChapterSummaryOut,
    ChapterTermSuggestRequest,
    ChapterTermSuggestResponse,
    ChapterUpdate,
    MergeChaptersResponse,
    SplitChapterResponse,
    TranslateBatchResponse,
    TranslateChapterResponse,
    TranslateChapterRequest,
)

router = APIRouter(tags=["chapters"])


@router.get("/projects/{project_id}/chapters", response_model=list[ChapterSummaryOut])
async def list_chapters(project_id: int) -> list[ChapterSummaryOut]:
    async with get_db() as db:
        cur = await db.execute(
            """
            SELECT id, project_id, chapter_index, title_raw, title_translated,
                   status, error_message, qa_warnings,
                   volume_title, chapter_type, display_label
            FROM chapters
            WHERE project_id = ?
            ORDER BY chapter_index ASC
            """,
            (project_id,),
        )
        rows = await cur.fetchall()
    return [ChapterSummaryOut(**dict(r)) for r in rows]


@router.post("/projects/{project_id}/chapters/delete-batch")
async def delete_chapters_batch(
    project_id: int,
    payload: BatchDeleteChaptersRequest,
) -> dict[str, int]:
    if get_active_project_job(project_id):
        raise HTTPException(
            status_code=409,
            detail="Không thể xóa chương khi đang chạy dịch hàng loạt.",
        )

    unique_ids = list(dict.fromkeys(payload.chapter_ids))
    placeholders = ", ".join("?" for _ in unique_ids)
    async with get_db() as db:
        cur = await db.execute(
            f"DELETE FROM chapters WHERE project_id = ? AND id IN ({placeholders})",
            (project_id, *unique_ids),
        )
        deleted_count = cur.rowcount

        rem_cur = await db.execute(
            "SELECT id FROM chapters WHERE project_id = ? ORDER BY chapter_index ASC, id ASC",
            (project_id,),
        )
        remaining_ids = [row["id"] for row in await rem_cur.fetchall()]
        if remaining_ids:
            await db.executemany(
                "UPDATE chapters SET chapter_index = ? WHERE id = ?",
                [(idx + 1, cid) for idx, cid in enumerate(remaining_ids)],
            )
        await db.commit()

    return {"deleted": deleted_count}


@router.post("/projects/{project_id}/chapters/reorder")
async def reorder_chapters(
    project_id: int,
    payload: ChapterReorderRequest,
) -> dict[str, int]:
    if get_active_project_job(project_id):
        raise HTTPException(
            status_code=409,
            detail="Không thể đổi thứ tự chương khi đang chạy dịch hàng loạt.",
        )

    async with get_db() as db:
        cur = await db.execute(
            "SELECT id, status FROM chapters WHERE project_id = ? ORDER BY chapter_index ASC, id ASC",
            (project_id,),
        )
        existing = [dict(r) for r in await cur.fetchall()]
        if not existing:
            raise HTTPException(status_code=404, detail="Truyện chưa có chương nào.")

        existing_ids = [r["id"] for r in existing]
        if len(payload.ordered_ids) != len(existing_ids) or set(payload.ordered_ids) != set(existing_ids):
            raise HTTPException(
                status_code=400,
                detail="Danh sách sắp xếp không khớp với các chương hiện có của truyện.",
            )

        old_prev: dict[int, int | None] = {
            cid: (existing_ids[i - 1] if i > 0 else None) for i, cid in enumerate(existing_ids)
        }
        status_by_id = {r["id"]: r["status"] for r in existing}
        affected_done = 0
        for idx, cid in enumerate(payload.ordered_ids):
            new_prev = payload.ordered_ids[idx - 1] if idx > 0 else None
            if status_by_id.get(cid) == "done" and (
                new_prev != old_prev[cid] or cid != existing_ids[idx]
            ):
                affected_done += 1

        await db.executemany(
            "UPDATE chapters SET chapter_index = ? WHERE id = ? AND project_id = ?",
            [(idx + 1, cid, project_id) for idx, cid in enumerate(payload.ordered_ids)],
        )
        await db.commit()

    return {"reordered": len(payload.ordered_ids), "affected_done": affected_done}


@router.post("/projects/{project_id}/chapters/merge")
async def merge_chapters(
    project_id: int,
    payload: ChapterMergeRequest,
) -> MergeChaptersResponse:
    if get_active_project_job(project_id):
        raise HTTPException(
            status_code=409,
            detail="Không thể gộp chương khi đang chạy dịch hàng loạt.",
        )

    unique_ids = list(dict.fromkeys(payload.chapter_ids))
    if len(unique_ids) < 2:
        raise HTTPException(status_code=400, detail="Vui lòng chọn ít nhất 2 chương để gộp.")

    placeholders = ", ".join("?" for _ in unique_ids)
    async with get_db() as db:
        cur = await db.execute(
            f"""
            SELECT * FROM chapters
            WHERE project_id = ? AND id IN ({placeholders})
            ORDER BY chapter_index ASC, id ASC
            """,
            (project_id, *unique_ids),
        )
        rows = [dict(r) for r in await cur.fetchall()]
        if len(rows) < 2:
            raise HTTPException(status_code=404, detail="Không tìm thấy đủ chương để gộp.")
        if any(r["status"] == "translating" for r in rows):
            raise HTTPException(status_code=409, detail="Có chương đang được dịch, không thể gộp.")

        first = rows[0]
        raw_parts = [first["content_raw"]]
        for nxt in rows[1:]:
            t = (nxt["title_raw"] or "").strip()
            body = (nxt["content_raw"] or "").strip()
            block = f"{t}\n\n{body}".strip() if t else body
            if block:
                raw_parts.append(block)
        new_raw = "\n\n".join(p for p in raw_parts if p).strip()
        new_sino = convert_to_sino_vietnamese(new_raw)
        new_hash = compute_content_hash(new_raw)

        all_done = all(r["status"] == "done" and (r["content_translated"] or "").strip() for r in rows)
        if all_done:
            trans_parts = [first["content_translated"]]
            for nxt in rows[1:]:
                tt = (nxt["title_translated"] or "").strip()
                tb = (nxt["content_translated"] or "").strip()
                tblock = f"{tt}\n\n{tb}".strip() if tt else tb
                if tblock:
                    trans_parts.append(tblock)
            new_trans = "\n\n".join(p for p in trans_parts if p).strip()
            new_status: Literal["done", "pending"] = "done"
            new_summary = " ".join(
                (r["summary"] or "").strip() for r in rows if (r["summary"] or "").strip()
            ).strip()
        else:
            new_trans = first["content_translated"]
            new_status = "pending"
            new_summary = first["summary"]

        new_qa = (
            await compute_chapter_qa(project_id, new_raw, new_trans)
            if new_trans.strip()
            else ""
        )

        await db.execute(
            """
            UPDATE chapters
            SET content_raw = ?,
                content_sino_vietnamese = ?,
                content_translated = ?,
                summary = ?,
                status = ?,
                qa_warnings = ?,
                content_hash = ?
            WHERE id = ? AND project_id = ?
            """,
            (
                new_raw,
                new_sino,
                new_trans,
                new_summary,
                new_status,
                new_qa,
                new_hash,
                first["id"],
                project_id,
            ),
        )

        remove_ids = [r["id"] for r in rows[1:]]
        rm_placeholders = ", ".join("?" for _ in remove_ids)
        await db.execute(
            f"DELETE FROM chapters WHERE project_id = ? AND id IN ({rm_placeholders})",
            (project_id, *remove_ids),
        )

        rem_cur = await db.execute(
            "SELECT id FROM chapters WHERE project_id = ? ORDER BY chapter_index ASC, id ASC",
            (project_id,),
        )
        remaining_ids = [row["id"] for row in await rem_cur.fetchall()]
        if remaining_ids:
            await db.executemany(
                "UPDATE chapters SET chapter_index = ? WHERE id = ?",
                [(idx + 1, cid) for idx, cid in enumerate(remaining_ids)],
            )
        await db.commit()

    return {
        "merged_into_id": first["id"],
        "removed_count": len(remove_ids),
        "status": new_status,
    }


@router.post("/chapters/{chapter_id}/split")
async def split_chapter(
    chapter_id: int,
    payload: ChapterSplitRequest,
) -> SplitChapterResponse:
    async with get_db() as db:
        cur = await db.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy chương.")
        chapter = dict(row)

    project_id = chapter["project_id"]
    if get_active_project_job(project_id):
        raise HTTPException(
            status_code=409,
            detail="Không thể tách chương khi đang chạy dịch hàng loạt.",
        )
    if chapter["status"] == "translating":
        raise HTTPException(status_code=409, detail="Chương đang được dịch, không thể tách.")

    lines = (chapter["content_raw"] or "").splitlines()
    if payload.split_line_index < 0 or payload.split_line_index >= len(lines):
        raise HTTPException(status_code=400, detail="Vị trí dòng tách không hợp lệ.")

    upper_raw = "\n".join(lines[: payload.split_line_index]).strip()
    split_line = lines[payload.split_line_index].strip()

    custom_title = (payload.new_title_raw or "").strip()
    if payload.use_line_as_title:
        new_title_raw = custom_title or split_line
        lower_lines = lines[payload.split_line_index + 1 :]
    else:
        new_title_raw = custom_title
        lower_lines = lines[payload.split_line_index :]

    if not new_title_raw:
        raise HTTPException(
            status_code=400,
            detail="Vui lòng nhập tiêu đề cho chương mới hoặc chọn dòng tiêu đề hợp lệ.",
        )

    lower_raw = "\n".join(lower_lines).strip()
    if not upper_raw or not lower_raw:
        raise HTTPException(
            status_code=400,
            detail="Không thể tách nếu một trong hai phần không có nội dung.",
        )

    upper_sino = convert_to_sino_vietnamese(upper_raw)
    lower_sino = convert_to_sino_vietnamese(lower_raw)
    upper_hash = compute_content_hash(upper_raw)
    lower_hash = compute_content_hash(lower_raw)
    ctype, dlabel = classify_chapter_title(new_title_raw)
    target_idx = chapter["chapter_index"] + 1

    async with get_db() as db:
        done_cur = await db.execute(
            "SELECT COUNT(*) AS cnt FROM chapters WHERE project_id = ? AND chapter_index > ? AND status = 'done'",
            (project_id, chapter["chapter_index"]),
        )
        count_row = await done_cur.fetchone()
        if count_row is None:
            raise HTTPException(status_code=500, detail="Không thể đếm số chương đã dịch.")
        affected_done_after = int(count_row["cnt"])

        await db.execute(
            """
            UPDATE chapters
            SET content_raw = ?,
                content_sino_vietnamese = ?,
                content_hash = ?
            WHERE id = ?
            """,
            (upper_raw, upper_sino, upper_hash, chapter_id),
        )
        await db.execute(
            "UPDATE chapters SET chapter_index = chapter_index + 1 WHERE project_id = ? AND chapter_index > ?",
            (project_id, chapter["chapter_index"]),
        )
        ins_cur = await db.execute(
            """
            INSERT INTO chapters (
                project_id, chapter_index, title_raw, content_raw,
                content_sino_vietnamese, volume_title, chapter_type,
                display_label, content_hash
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                project_id,
                target_idx,
                new_title_raw,
                lower_raw,
                lower_sino,
                chapter.get("volume_title", ""),
                ctype,
                dlabel,
                lower_hash,
            ),
        )
        new_id = ins_cur.lastrowid
        await db.commit()

    return {
        "original_chapter_id": chapter_id,
        "new_chapter_id": new_id,
        "new_chapter_index": target_idx,
        "was_done": chapter["status"] == "done",
        "affected_done_after": affected_done_after,
    }


@router.get("/chapters/{chapter_id}", response_model=ChapterDetailOut)
async def get_chapter(chapter_id: int) -> ChapterDetailOut:
    async with get_db() as db:
        cur = await db.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,))
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy chương.")
    data = dict(row)
    if data["content_raw"]:
        data["content_sino_vietnamese"] = convert_to_sino_vietnamese(data["content_raw"])
        data["sino_lines"] = convert_to_sino_vietnamese_tokens(data["content_raw"])
    return ChapterDetailOut.model_validate(data)


@router.patch("/chapters/{chapter_id}", response_model=ChapterDetailOut)
async def update_chapter(chapter_id: int, payload: ChapterUpdate) -> ChapterDetailOut:
    updates = payload.model_dump(exclude_none=True)
    for text_field in ("title_raw", "volume_title", "display_label"):
        if text_field in updates:
            updates[text_field] = updates[text_field].strip()
    if updates:
        async with get_db() as db:
            cur = await db.execute(
                "SELECT project_id, content_raw, content_translated, status FROM chapters WHERE id = ?",
                (chapter_id,),
            )
            existing = await cur.fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Không tìm thấy chương.")

            if "content_raw" in updates:
                new_raw = str(updates["content_raw"])
                updates["content_hash"] = compute_content_hash(new_raw)
                updates["content_sino_vietnamese"] = (
                    convert_to_sino_vietnamese(new_raw) if new_raw else ""
                )

            if "content_translated" in updates or "content_raw" in updates:
                effective_raw = str(updates.get("content_raw", existing["content_raw"]))
                effective_trans = str(
                    updates.get("content_translated", existing["content_translated"])
                )
                updates["qa_warnings"] = await compute_chapter_qa(
                    existing["project_id"], effective_raw, effective_trans
                )
            if "content_translated" in updates:
                new_text = str(updates["content_translated"])
                if new_text.strip() and existing["status"] == "pending":
                    updates["status"] = "done"

            set_clause = ", ".join(f"{k} = ?" for k in updates)
            values: list[Any] = [*updates.values(), chapter_id]
            await db.execute(f"UPDATE chapters SET {set_clause} WHERE id = ?", values)
            await db.commit()
    return await get_chapter(chapter_id)


@router.post("/chapters/{chapter_id}/translate")
async def translate_chapter_endpoint(
    chapter_id: int,
    payload: TranslateChapterRequest = TranslateChapterRequest(),
) -> TranslateChapterResponse:
    try:
        return await translate_single_chapter(
            chapter_id,
            use_rolling_summary=payload.use_rolling_summary,
            run_polish=payload.run_polish,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/chapters/{chapter_id}/lookup-source")
async def lookup_chapter_source(
    chapter_id: int,
    payload: ChapterSourceLookupRequest,
) -> ChapterSourceLookupResponse:
    async with get_db() as db:
        cur = await db.execute(
            "SELECT content_raw FROM chapters WHERE id = ?",
            (chapter_id,),
        )
        row = await cur.fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy chương.")

    raw_context = payload.raw_context.strip() or str(row["content_raw"] or "")[:4000]
    try:
        return await lookup_source_segment(
            selected_text=payload.selected_text,
            trans_paragraph=payload.trans_paragraph,
            raw_context=raw_context,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def _extract_term_context(full_raw: str, source_term: str, limit: int = 3000) -> str:
    if not full_raw:
        return ""
    term = source_term.strip()
    if term:
        matching = [p.strip() for p in full_raw.splitlines() if term in p and p.strip()]
        if matching:
            return "\n".join(matching)[:limit]
    return full_raw[:limit]


@router.post("/chapters/{chapter_id}/suggest-term")
async def suggest_chapter_term(
    chapter_id: int,
    payload: ChapterTermSuggestRequest,
) -> ChapterTermSuggestResponse:
    async with get_db() as db:
        cur = await db.execute(
            """
            SELECT c.project_id, c.content_raw, p.style_prompt
            FROM chapters c
            JOIN projects p ON p.id = c.project_id
            WHERE c.id = ?
            """,
            (chapter_id,),
        )
        row = await cur.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy chương.")

        project_id = int(row["project_id"])
        full_raw = str(row["content_raw"] or "")
        style_prompt = str(row["style_prompt"] or "")
        g_cur = await db.execute(
            "SELECT source_term, target_term, category, aliases, note FROM glossary WHERE project_id = ?",
            (project_id,),
        )
        glossary_rows = [dict(g_row) for g_row in await g_cur.fetchall()]

    raw_context = payload.raw_context.strip() or _extract_term_context(full_raw, payload.source_term)
    relevant_rows = filter_relevant_glossary(raw_context or payload.source_term, glossary_rows)
    hint_pool = relevant_rows or glossary_rows[:30]
    glossary_hints = [
        (
            str(item.get("source_term", "")),
            str(item.get("target_term", "")),
            str(item.get("category", "character")),
        )
        for item in hint_pool
    ]

    try:
        return await suggest_term_entry(
            source_term=payload.source_term,
            raw_context=raw_context,
            selected_translation=payload.selected_translation,
            style_prompt=style_prompt,
            glossary_hints=glossary_hints,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/projects/{project_id}/translate-batch")
async def translate_batch_endpoint(
    project_id: int,
    payload: BatchTranslateRequest,
) -> TranslateBatchResponse:
    if not payload.chapter_ids:
        if payload.start_index is None or payload.end_index is None:
            raise HTTPException(
                status_code=400,
                detail="Vui lòng chọn khoảng chương hoặc tick chọn các chương cần dịch.",
            )
        if payload.start_index > payload.end_index:
            raise HTTPException(
                status_code=400,
                detail="Chương bắt đầu phải nhỏ hơn hoặc bằng chương kết thúc.",
            )
    try:
        job = await start_batch_job(
            project_id=project_id,
            start_index=payload.start_index,
            end_index=payload.end_index,
            chapter_ids=payload.chapter_ids,
            use_rolling_summary=payload.use_rolling_summary,
            overwrite_done=payload.overwrite_done,
            run_polish=payload.run_polish,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"job_id": job.job_id, "total": job.total}


@router.get("/projects/{project_id}/active-job")
async def get_project_active_job(project_id: int) -> ActiveJobResponse | None:
    job = get_active_project_job(project_id)
    if not job:
        return None
    return {
        "job_id": job.job_id,
        "total": job.total,
        "completed": job.completed,
        "done": job.done,
        "cancelled": job.cancelled,
    }


@router.post("/jobs/{job_id}/cancel")
async def cancel_batch_job(job_id: str) -> CancelBatchJobResponse:
    job = cancel_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình dịch.")
    return {"job_id": job.job_id, "cancelled": job.cancelled, "done": job.done}


@router.get("/jobs/{job_id}/stream")
async def stream_job_progress(job_id: str) -> StreamingResponse:
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình dịch.")

    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    job.queues.append(queue)

    async def _event_generator() -> AsyncIterator[str]:
        try:
            if job.done:
                yield f"data: {json.dumps({'type': 'complete', 'completed': job.completed, 'total': job.total, 'cancelled': job.cancelled})}\n\n"
                return
            yield f"data: {json.dumps({'type': 'progress', 'completed': job.completed, 'total': job.total})}\n\n"
            while True:
                event = await queue.get()
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if event.get("type") == "complete":
                    break
        finally:
            if queue in job.queues:
                job.queues.remove(queue)

    return StreamingResponse(_event_generator(), media_type="text/event-stream")
