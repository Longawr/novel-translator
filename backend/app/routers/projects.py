import asyncio
import re
import time
import uuid
from pathlib import Path
from typing import Any, TypedDict
from urllib.parse import quote, urlparse

import aiosqlite
from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response

from app.core.cleaner import (
    ParsedChapter,
    compute_content_hash,
    decode_text_bytes,
    natural_sort_key,
    normalize_chinese,
    normalize_title_key,
    parse_epub_bytes,
    smart_chapter_sort_key,
    split_chapters,
)
from app.core.dictionary import convert_to_sino_vietnamese
from app.core.exporter import export_project_epub, export_project_txt
from app.core.translator import bootstrap_project_bible, compute_chapter_qa, get_active_project_job
from app.core.url_importer import UrlImportError, fetch_and_parse_url
from app.database import get_db
from app.schemas import (
    BootstrapRequest,
    BootstrapStoryBibleResponse,
    GlobalReplaceRequest,
    ImportConfirmRequest,
    ImportPreviewFailedUrlOut,
    ImportPreviewItemOut,
    ImportPreviewOut,
    ProjectCreate,
    ProjectOut,
    ProjectUpdate,
    UrlImportPreviewRequest,
)


class _ExistingChapterRow(TypedDict):
    id: int
    chapter_index: int
    title_raw: str
    volume_title: str
    content_raw: str
    content_hash: str


class _StoredImportItem(TypedDict):
    temp_id: int
    title_raw: str
    content_raw: str
    volume_title: str
    chapter_type: str
    display_label: str
    content_hash: str
    duplicate_chapter_id: int | None
    duplicate_chapter_index: int | None
    duplicate_in_batch_index: int | None
    duplicate_reason: str | None


def _validate_custom_pattern(custom_pattern: str) -> None:
    if custom_pattern.strip():
        try:
            re.compile(custom_pattern)
        except re.error as exc:
            raise HTTPException(
                status_code=400,
                detail=f"Mẫu biểu thức chính quy (regex) không hợp lệ: {exc}",
            ) from exc


async def _load_import_context(
    db: aiosqlite.Connection,
    project_id: int,
) -> tuple[bool, list[_ExistingChapterRow]]:
    cur = await db.execute("SELECT convert_trad_to_simp FROM projects WHERE id = ?", (project_id,))
    proj = await cur.fetchone()
    if not proj:
        raise HTTPException(status_code=404, detail="Không tìm thấy truyện.")
    convert_t2s = bool(proj["convert_trad_to_simp"])

    existing_cur = await db.execute(
        """
        SELECT id, chapter_index, title_raw, volume_title, content_raw, content_hash
        FROM chapters
        WHERE project_id = ?
        """,
        (project_id,),
    )
    existing_rows: list[_ExistingChapterRow] = [
        {
            "id": int(r["id"]),
            "chapter_index": int(r["chapter_index"]),
            "title_raw": str(r["title_raw"] or ""),
            "volume_title": str(r["volume_title"] or ""),
            "content_raw": str(r["content_raw"] or ""),
            "content_hash": str(r["content_hash"] or ""),
        }
        for r in await existing_cur.fetchall()
    ]
    return convert_t2s, existing_rows


def _build_import_preview_response(
    project_id: int,
    existing_rows: list[_ExistingChapterRow],
    parsed: list[ParsedChapter],
    failed_urls: list[ImportPreviewFailedUrlOut] | None = None,
) -> ImportPreviewOut:
    by_hash: dict[str, _ExistingChapterRow] = {}
    by_vol_title: dict[tuple[str, str], _ExistingChapterRow] = {}
    for row in existing_rows:
        h = row["content_hash"] or compute_content_hash(row["content_raw"])
        by_hash[h] = row
        t_key = normalize_title_key(row["title_raw"])
        if t_key:
            v_key = normalize_title_key(row["volume_title"])
            by_vol_title[(v_key, t_key)] = row

    stored_items: list[_StoredImportItem] = []
    preview_items: list[ImportPreviewItemOut] = []
    seen_batch_hashes: dict[str, int] = {}
    duplicate_count = 0
    batch_duplicate_count = 0

    for temp_id, ch in enumerate(parsed):
        dup_row = by_hash.get(ch.content_hash)
        dup_reason: str | None = "content" if dup_row else None
        if not dup_row:
            t_key = normalize_title_key(ch.title_raw)
            v_key = normalize_title_key(ch.volume_title)
            if t_key and (v_key, t_key) in by_vol_title:
                dup_row = by_vol_title[(v_key, t_key)]
                dup_reason = "title"

        dup_batch_idx: int | None = None
        if dup_row:
            duplicate_count += 1
        else:
            dup_batch_idx = seen_batch_hashes.get(ch.content_hash)
            if dup_batch_idx is not None:
                batch_duplicate_count += 1
                dup_reason = "content"
            else:
                seen_batch_hashes[ch.content_hash] = temp_id + 1

        stored_items.append(
            {
                "temp_id": temp_id,
                "title_raw": ch.title_raw,
                "content_raw": ch.content_raw,
                "volume_title": ch.volume_title,
                "chapter_type": ch.chapter_type,
                "display_label": ch.display_label,
                "content_hash": ch.content_hash,
                "duplicate_chapter_id": dup_row["id"] if dup_row else None,
                "duplicate_chapter_index": dup_row["chapter_index"] if dup_row else None,
                "duplicate_in_batch_index": dup_batch_idx,
                "duplicate_reason": dup_reason,
            }
        )
        preview_items.append(
            {
                "temp_id": temp_id,
                "title_raw": ch.title_raw,
                "volume_title": ch.volume_title,
                "chapter_type": ch.chapter_type,
                "display_label": ch.display_label,
                "char_count": len(ch.content_raw),
                "snippet": ch.content_raw[:140],
                "duplicate_chapter_id": dup_row["id"] if dup_row else None,
                "duplicate_chapter_index": dup_row["chapter_index"] if dup_row else None,
                "duplicate_in_batch_index": dup_batch_idx,
                "duplicate_reason": dup_reason,
            }
        )

    _prune_import_previews()
    preview_id = uuid.uuid4().hex[:16]
    _import_previews[preview_id] = {
        "project_id": project_id,
        "created_at": time.time(),
        "items": stored_items,
    }

    return {
        "preview_id": preview_id,
        "total": len(preview_items),
        "duplicate_count": duplicate_count,
        "batch_duplicate_count": batch_duplicate_count,
        "items": preview_items,
        "failed_urls": failed_urls or [],
    }

router = APIRouter(prefix="/projects", tags=["projects"])

_import_previews: dict[str, dict[str, Any]] = {}


def _prune_import_previews() -> None:
    now = time.time()
    for pid, data in list(_import_previews.items()):
        if now - data["created_at"] > 1800:
            _import_previews.pop(pid, None)
    ordered = sorted(_import_previews.items(), key=lambda kv: kv[1]["created_at"])
    for pid, _ in ordered[:-10]:
        _import_previews.pop(pid, None)


def _parse_uploaded_files(
    files_data: list[tuple[str, bytes]],
    convert_t2s: bool,
    custom_pattern: str = "",
) -> list[ParsedChapter]:
    if not files_data:
        raise HTTPException(status_code=400, detail="Vui lòng chọn ít nhất một file.")

    _validate_custom_pattern(custom_pattern)

    sorted_files = sorted(files_data, key=lambda item: natural_sort_key(item[0]))
    per_file_entries: list[tuple[str, list[ParsedChapter]]] = []

    for filename, raw_bytes in sorted_files:
        lower = filename.lower()
        if lower.endswith(".epub"):
            file_chapters = parse_epub_bytes(raw_bytes, convert_t2s=convert_t2s)
        elif lower.endswith(".txt"):
            decoded = decode_text_bytes(raw_bytes)
            normalized = normalize_chinese(decoded, convert_t2s=convert_t2s)
            file_chapters = split_chapters(
                normalized,
                custom_pattern=custom_pattern,
                fallback_title=Path(filename).stem,
            )
        else:
            raise HTTPException(status_code=400, detail="Chỉ hỗ trợ định dạng .txt hoặc .epub.")
        if file_chapters:
            per_file_entries.append((filename, file_chapters))

    if not per_file_entries:
        raise HTTPException(status_code=400, detail="Không tách được chương nào từ file đã chọn.")

    if len(per_file_entries) > 1 and all(len(chs) == 1 for _, chs in per_file_entries):
        single_sorted = sorted(
            [(fname, chs[0]) for fname, chs in per_file_entries],
            key=lambda pair: smart_chapter_sort_key(pair[1], pair[0]),
        )
        return [pair[1] for pair in single_sorted]

    parsed: list[ParsedChapter] = []
    for _, chs in per_file_entries:
        parsed.extend(chs)
    return parsed


async def _fetch_project_out(db: aiosqlite.Connection, project_id: int) -> ProjectOut:
    cur = await db.execute(
        """
        SELECT p.*,
               COUNT(c.id) AS chapter_count,
               SUM(CASE WHEN c.status = 'done' THEN 1 ELSE 0 END) AS done_count
        FROM projects p
        LEFT JOIN chapters c ON c.project_id = p.id
        WHERE p.id = ?
        GROUP BY p.id
        """,
        (project_id,),
    )
    row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy truyện.")
    project_data = dict(row)
    project_data["convert_trad_to_simp"] = bool(project_data["convert_trad_to_simp"])
    project_data["done_count"] = project_data["done_count"] or 0
    return ProjectOut.model_validate(project_data)


@router.get("", response_model=list[ProjectOut])
async def list_projects() -> list[ProjectOut]:
    async with get_db() as db:
        cur = await db.execute(
            """
            SELECT p.*,
                   COUNT(c.id) AS chapter_count,
                   SUM(CASE WHEN c.status = 'done' THEN 1 ELSE 0 END) AS done_count
            FROM projects p
            LEFT JOIN chapters c ON c.project_id = p.id
            GROUP BY p.id
            ORDER BY p.id DESC
            """
        )
        rows = await cur.fetchall()
    result: list[ProjectOut] = []
    for row in rows:
        project_data = dict(row)
        project_data["convert_trad_to_simp"] = bool(project_data["convert_trad_to_simp"])
        project_data["done_count"] = project_data["done_count"] or 0
        result.append(ProjectOut.model_validate(project_data))
    return result


@router.post("", response_model=ProjectOut)
async def create_project(payload: ProjectCreate) -> ProjectOut:
    async with get_db() as db:
        cur = await db.execute(
            """
            INSERT INTO projects (title, style_prompt, api_profile_id, model_provider, model_name, convert_trad_to_simp)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                payload.title.strip(),
                payload.style_prompt.strip(),
                payload.api_profile_id.strip(),
                payload.model_provider,
                payload.model_name.strip(),
                1 if payload.convert_trad_to_simp else 0,
            ),
        )
        await db.commit()
        if cur.lastrowid is None:
            raise HTTPException(status_code=500, detail="Không thể xác định ID truyện vừa tạo.")
        return await _fetch_project_out(db, cur.lastrowid)


@router.patch("/{project_id}", response_model=ProjectOut)
async def update_project(project_id: int, payload: ProjectUpdate) -> ProjectOut:
    updates = payload.model_dump(exclude_none=True)
    if not updates:
        async with get_db() as db:
            return await _fetch_project_out(db, project_id)

    if "convert_trad_to_simp" in updates:
        updates["convert_trad_to_simp"] = 1 if updates["convert_trad_to_simp"] else 0

    set_clause = ", ".join(f"{k} = ?" for k in updates)
    values: list[Any] = [*updates.values(), project_id]
    async with get_db() as db:
        await db.execute(f"UPDATE projects SET {set_clause} WHERE id = ?", values)
        await db.commit()
        return await _fetch_project_out(db, project_id)


@router.delete("/{project_id}")
async def delete_project(project_id: int) -> dict[str, str]:
    async with get_db() as db:
        cur = await db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        await db.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Không tìm thấy truyện.")
    return {"status": "deleted"}


@router.post("/{project_id}/import/preview")
async def preview_import_novel(
    project_id: int,
    files: list[UploadFile] = File(...),
    custom_pattern: str = Form(""),
) -> ImportPreviewOut:
    async with get_db() as db:
        convert_t2s, existing_rows = await _load_import_context(db, project_id)

    files_data: list[tuple[str, bytes]] = []
    for f in files:
        raw_bytes = await f.read()
        if raw_bytes:
            files_data.append((f.filename or "novel.txt", raw_bytes))

    parsed = _parse_uploaded_files(
        files_data,
        convert_t2s=convert_t2s,
        custom_pattern=custom_pattern,
    )
    return _build_import_preview_response(project_id, existing_rows, parsed)


@router.post("/{project_id}/import/preview-url")
async def preview_import_novel_from_urls(
    project_id: int,
    payload: UrlImportPreviewRequest,
) -> ImportPreviewOut:
    _validate_custom_pattern(payload.custom_pattern)

    cleaned_urls = list(dict.fromkeys(u.strip() for u in payload.urls if u.strip()))
    if not cleaned_urls:
        raise HTTPException(status_code=400, detail="Vui lòng nhập ít nhất một URL hợp lệ.")

    async with get_db() as db:
        convert_t2s, existing_rows = await _load_import_context(db, project_id)

    sem = asyncio.Semaphore(4)
    host_locks: dict[str, asyncio.Lock] = {}
    last_host_fetch: dict[str, float] = {}

    async def _fetch_one(target_url: str) -> tuple[str, list[ParsedChapter] | None, str | None]:
        host = (urlparse(target_url).hostname or "").lower()
        host_lock = host_locks.setdefault(host, asyncio.Lock())
        async with sem, host_lock:
            last_ts = last_host_fetch.get(host)
            if last_ts is not None:
                elapsed = time.monotonic() - last_ts
                if elapsed < 0.4:
                    await asyncio.sleep(0.4 - elapsed)
            try:
                chapters = await fetch_and_parse_url(
                    target_url,
                    convert_t2s=convert_t2s,
                    custom_pattern=payload.custom_pattern,
                    content_selector=payload.content_selector,
                )
                return target_url, chapters, None
            except UrlImportError as exc:
                return target_url, None, str(exc)
            finally:
                last_host_fetch[host] = time.monotonic()

    results = await asyncio.gather(*(_fetch_one(u) for u in cleaned_urls))

    parsed: list[ParsedChapter] = []
    failed_urls: list[ImportPreviewFailedUrlOut] = []
    for target_url, chapters, err in results:
        if chapters:
            parsed.extend(chapters)
        elif err:
            failed_urls.append({"url": target_url, "error": err})

    if not parsed:
        detail = (
            failed_urls[0]["error"]
            if len(failed_urls) == 1
            else f"Không thể tải nội dung từ {len(failed_urls)} URL. Lỗi đầu tiên: {failed_urls[0]['error']}"
            if failed_urls
            else "Không trích xuất được chương nào từ URL đã nhập."
        )
        raise HTTPException(status_code=400, detail=detail)

    return _build_import_preview_response(
        project_id,
        existing_rows,
        parsed,
        failed_urls=failed_urls,
    )


@router.post("/{project_id}/import/confirm")
async def confirm_import_novel(
    project_id: int,
    payload: ImportConfirmRequest,
) -> dict[str, int]:
    preview = _import_previews.get(payload.preview_id)
    if not preview or preview["project_id"] != project_id:
        raise HTTPException(
            status_code=404,
            detail="Phiên xem trước đã hết hạn hoặc không hợp lệ. Vui lòng chọn lại file.",
        )

    all_items: list[dict[str, Any]] = preview["items"]
    selected_set = (
        set(payload.selected_temp_ids)
        if payload.selected_temp_ids is not None
        else {
            item["temp_id"]
            for item in all_items
            if item.get("duplicate_in_batch_index") is None
        }
    )

    if payload.insert_at is not None and get_active_project_job(project_id):
        raise HTTPException(
            status_code=409,
            detail="Không thể chèn chương vào giữa khi đang chạy dịch hàng loạt.",
        )

    inserted = 0
    updated = 0
    skipped = 0
    affected_done_after = 0

    async with get_db() as db:
        max_cur = await db.execute(
            "SELECT COALESCE(MAX(chapter_index), 0) AS max_idx FROM chapters WHERE project_id = ?",
            (project_id,),
        )
        max_row = await max_cur.fetchone()
        if max_row is None:
            raise HTTPException(status_code=500, detail="Không thể xác định chương cuối hiện tại.")
        max_idx = int(max_row["max_idx"])
        insert_pos = (
            min(max(1, payload.insert_at), max_idx + 1)
            if payload.insert_at is not None
            else max_idx + 1
        )

        pending_inserts: list[dict[str, str]] = []
        for item in all_items:
            tid = item["temp_id"]
            if tid not in selected_set:
                skipped += 1
                continue

            override = payload.items_override.get(tid)
            title_raw = (override.title_raw if override and override.title_raw is not None else item["title_raw"]).strip()
            volume_title = (override.volume_title if override and override.volume_title is not None else item["volume_title"]).strip()
            chapter_type = override.chapter_type if override and override.chapter_type else item["chapter_type"]
            display_label = (override.display_label if override and override.display_label is not None else item["display_label"]).strip()

            dup_id = item["duplicate_chapter_id"]
            if dup_id and payload.duplicate_strategy == "skip":
                skipped += 1
                continue

            sino_text = convert_to_sino_vietnamese(item["content_raw"])
            if dup_id and payload.duplicate_strategy == "update_raw":
                await db.execute(
                    """
                    UPDATE chapters
                    SET title_raw = ?,
                        content_raw = ?,
                        content_sino_vietnamese = ?,
                        volume_title = ?,
                        chapter_type = ?,
                        display_label = ?,
                        content_hash = ?
                    WHERE id = ? AND project_id = ?
                    """,
                    (
                        title_raw,
                        item["content_raw"],
                        sino_text,
                        volume_title,
                        chapter_type,
                        display_label,
                        item["content_hash"],
                        dup_id,
                        project_id,
                    ),
                )
                updated += 1
                continue

            pending_inserts.append(
                {
                    "title_raw": title_raw,
                    "content_raw": item["content_raw"],
                    "sino_text": sino_text,
                    "volume_title": volume_title,
                    "chapter_type": chapter_type,
                    "display_label": display_label,
                    "content_hash": item["content_hash"],
                }
            )

        if pending_inserts:
            if insert_pos <= max_idx:
                done_cur = await db.execute(
                    "SELECT COUNT(*) AS cnt FROM chapters WHERE project_id = ? AND chapter_index >= ? AND status = 'done'",
                    (project_id, insert_pos),
                )
                count_row = await done_cur.fetchone()
                if count_row is None:
                    raise HTTPException(status_code=500, detail="Không thể đếm số chương đã dịch.")
                affected_done_after = int(count_row["cnt"])
                await db.execute(
                    "UPDATE chapters SET chapter_index = chapter_index + ? WHERE project_id = ? AND chapter_index >= ?",
                    (len(pending_inserts), project_id, insert_pos),
                )

            rows_to_insert: list[tuple[int, int, str, str, str, str, str, str, str]] = [
                (
                    project_id,
                    insert_pos + offset,
                    entry["title_raw"],
                    entry["content_raw"],
                    entry["sino_text"],
                    entry["volume_title"],
                    entry["chapter_type"],
                    entry["display_label"],
                    entry["content_hash"],
                )
                for offset, entry in enumerate(pending_inserts)
            ]
            inserted = len(rows_to_insert)
            await db.executemany(
                """
                INSERT INTO chapters (
                    project_id, chapter_index, title_raw, content_raw,
                    content_sino_vietnamese, volume_title, chapter_type,
                    display_label, content_hash
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows_to_insert,
            )
        await db.commit()

    _import_previews.pop(payload.preview_id, None)
    return {
        "inserted": inserted,
        "updated": updated,
        "skipped": skipped,
        "affected_done_after": affected_done_after,
    }


@router.post("/{project_id}/import")
async def import_novel_file(project_id: int, file: UploadFile = File(...)) -> dict[str, int]:
    async with get_db() as db:
        cur = await db.execute("SELECT convert_trad_to_simp FROM projects WHERE id = ?", (project_id,))
        proj = await cur.fetchone()
        if not proj:
            raise HTTPException(status_code=404, detail="Không tìm thấy truyện.")
        convert_t2s = bool(proj["convert_trad_to_simp"])

        max_cur = await db.execute(
            "SELECT COALESCE(MAX(chapter_index), 0) AS max_idx FROM chapters WHERE project_id = ?",
            (project_id,),
        )
        max_row = await max_cur.fetchone()
        if max_row is None:
            raise HTTPException(status_code=500, detail="Không thể xác định chương cuối hiện tại.")
        start_idx = int(max_row["max_idx"]) + 1

    raw_bytes = await file.read()
    parsed_chapters = _parse_uploaded_files(
        [(file.filename or "novel.txt", raw_bytes)],
        convert_t2s=convert_t2s,
    )

    async with get_db() as db:
        rows_to_insert: list[tuple[int, int, str, str, str, str, str, str, str]] = []
        for offset, ch in enumerate(parsed_chapters):
            sino_text = convert_to_sino_vietnamese(ch.content_raw)
            rows_to_insert.append(
                (
                    project_id,
                    start_idx + offset,
                    ch.title_raw,
                    ch.content_raw,
                    sino_text,
                    ch.volume_title,
                    ch.chapter_type,
                    ch.display_label,
                    ch.content_hash,
                )
            )
        await db.executemany(
            """
            INSERT INTO chapters (
                project_id, chapter_index, title_raw, content_raw,
                content_sino_vietnamese, volume_title, chapter_type,
                display_label, content_hash
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows_to_insert,
        )
        await db.commit()

    return {"imported_chapters": len(parsed_chapters)}


@router.get("/{project_id}/export")
async def export_novel(
    project_id: int,
    format: str = Query("txt", pattern="^(txt|epub)$"),
) -> Response:
    async with get_db() as db:
        proj_cur = await db.execute("SELECT title FROM projects WHERE id = ?", (project_id,))
        proj = await proj_cur.fetchone()
        if not proj:
            raise HTTPException(status_code=404, detail="Không tìm thấy truyện.")

        chap_cur = await db.execute(
            "SELECT * FROM chapters WHERE project_id = ? ORDER BY chapter_index ASC",
            (project_id,),
        )
        chapters = [dict(r) for r in await chap_cur.fetchall()]

    if not chapters:
        raise HTTPException(status_code=400, detail="Truyện chưa có chương nào để xuất.")

    title = proj["title"]
    if format == "epub":
        data = export_project_epub(title, chapters)
        media_type = "application/epub+zip"
        ext = "epub"
    else:
        data = export_project_txt(title, chapters)
        media_type = "text/plain; charset=utf-8"
        ext = "txt"

    encoded_name = quote(f"{title}.{ext}")
    return Response(
        content=data,
        media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"},
    )


@router.post("/{project_id}/bootstrap")
async def bootstrap_story_bible_endpoint(
    project_id: int, payload: BootstrapRequest = BootstrapRequest()
) -> BootstrapStoryBibleResponse:
    try:
        return await bootstrap_project_bible(
            project_id=project_id,
            sample_chapters=payload.sample_chapters,
            overwrite_style=payload.overwrite_style,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Phân tích Story Bible thất bại: {exc}")


@router.post("/{project_id}/global-replace")
async def global_replace_endpoint(
    project_id: int, payload: GlobalReplaceRequest
) -> dict[str, int]:
    """Replace old_text with new_text across all translated chapters and refresh QA."""
    if payload.old_text == payload.new_text:
        return {"updated_chapters": 0}

    async with get_db() as db:
        cur = await db.execute(
            """
            SELECT id, title_translated, content_raw, content_translated
            FROM chapters
            WHERE project_id = ? AND (content_translated != '' OR title_translated != '')
            """,
            (project_id,),
        )
        rows = [dict(r) for r in await cur.fetchall()]

    updated_count = 0
    for row in rows:
        old_title = row["title_translated"] or ""
        old_body = row["content_translated"] or ""
        if payload.old_text not in old_title and payload.old_text not in old_body:
            continue

        new_title = old_title.replace(payload.old_text, payload.new_text)
        new_body = old_body.replace(payload.old_text, payload.new_text)
        qa_text = await compute_chapter_qa(project_id, row["content_raw"], new_body)

        async with get_db() as db:
            await db.execute(
                """
                UPDATE chapters
                SET title_translated = ?, content_translated = ?, qa_warnings = ?
                WHERE id = ?
                """,
                (new_title, new_body, qa_text, row["id"]),
            )
            await db.commit()
        updated_count += 1

    return {"updated_chapters": updated_count}
