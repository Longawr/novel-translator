from fastapi import APIRouter, HTTPException

from app.database import get_db
from app.schemas import (
    GlossaryBulkImport,
    GlossaryCreate,
    GlossaryOut,
    GlossaryUpdate,
)

router = APIRouter(tags=["glossary"])


@router.get("/projects/{project_id}/glossary", response_model=list[GlossaryOut])
async def list_glossary(project_id: int) -> list[GlossaryOut]:
    async with get_db() as db:
        cur = await db.execute(
            "SELECT * FROM glossary WHERE project_id = ? ORDER BY is_verified ASC, id DESC",
            (project_id,),
        )
        rows = await cur.fetchall()
    return [
        GlossaryOut.model_validate({**dict(row), "is_verified": bool(row["is_verified"])})
        for row in rows
    ]


@router.post("/projects/{project_id}/glossary", response_model=GlossaryOut)
async def upsert_glossary_term(project_id: int, payload: GlossaryCreate) -> GlossaryOut:
    async with get_db() as db:
        await db.execute(
            """
            INSERT INTO glossary (project_id, source_term, target_term, category, aliases, note, is_verified)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(project_id, source_term) DO UPDATE SET
                target_term = excluded.target_term,
                category = excluded.category,
                aliases = excluded.aliases,
                note = excluded.note,
                is_verified = excluded.is_verified
            """,
            (
                project_id,
                payload.source_term.strip(),
                payload.target_term.strip(),
                payload.category,
                payload.aliases.strip(),
                payload.note.strip(),
                1 if payload.is_verified else 0,
            ),
        )
        await db.commit()
        cur = await db.execute(
            "SELECT * FROM glossary WHERE project_id = ? AND source_term = ?",
            (project_id, payload.source_term.strip()),
        )
        row = await cur.fetchone()
    if row is None:
        raise HTTPException(status_code=500, detail="Không thể tải thuật ngữ vừa lưu.")
    return GlossaryOut.model_validate({**dict(row), "is_verified": bool(row["is_verified"])})


@router.post("/projects/{project_id}/glossary/bulk")
async def bulk_import_glossary(project_id: int, payload: GlossaryBulkImport) -> dict[str, int]:
    """Import QuickTranslator format: source=target or source|alias1,alias2=target per line."""
    items: list[tuple[int, str, str, str]] = []
    for line in payload.raw_lines.splitlines():
        if "=" not in line:
            continue
        left, dst = line.split("=", 1)
        dst = dst.split("/", 1)[0].strip()
        if "|" in left:
            src, aliases = left.split("|", 1)
        else:
            src, aliases = left, ""
        src = src.strip()
        aliases = aliases.strip()
        if src and dst:
            items.append((project_id, src, dst, aliases))

    if not items:
        return {"imported": 0}

    async with get_db() as db:
        await db.executemany(
            """
            INSERT INTO glossary (project_id, source_term, target_term, category, aliases, is_verified)
            VALUES (?, ?, ?, 'character', ?, 1)
            ON CONFLICT(project_id, source_term) DO UPDATE SET
                target_term = excluded.target_term,
                aliases = CASE WHEN excluded.aliases != '' THEN excluded.aliases ELSE glossary.aliases END,
                is_verified = 1
            """,
            items,
        )
        await db.commit()
    return {"imported": len(items)}


@router.patch("/glossary/{term_id}", response_model=GlossaryOut)
async def update_glossary_term(term_id: int, payload: GlossaryUpdate) -> GlossaryOut:
    updates = payload.model_dump(exclude_none=True)
    if "is_verified" in updates:
        updates["is_verified"] = 1 if updates["is_verified"] else 0

    async with get_db() as db:
        if updates:
            set_clause = ", ".join(f"{k} = ?" for k in updates)
            cur = await db.execute(
                f"UPDATE glossary SET {set_clause} WHERE id = ?",
                [*updates.values(), term_id],
            )
            await db.commit()
            if cur.rowcount == 0:
                raise HTTPException(status_code=404, detail="Không tìm thấy thuật ngữ.")
        cur = await db.execute("SELECT * FROM glossary WHERE id = ?", (term_id,))
        row = await cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy thuật ngữ.")
    return GlossaryOut.model_validate({**dict(row), "is_verified": bool(row["is_verified"])})


@router.delete("/glossary/{term_id}")
async def delete_glossary_term(term_id: int) -> dict[str, str]:
    async with get_db() as db:
        cur = await db.execute("DELETE FROM glossary WHERE id = ?", (term_id,))
        await db.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Không tìm thấy thuật ngữ.")
    return {"status": "deleted"}
