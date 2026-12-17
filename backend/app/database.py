from contextlib import asynccontextmanager
from typing import AsyncGenerator
import aiosqlite

from app.config import DB_PATH, ensure_data_dirs

SCHEMA_SQL = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    style_prompt TEXT NOT NULL DEFAULT '',
    api_profile_id TEXT NOT NULL DEFAULT '',
    model_provider TEXT NOT NULL DEFAULT 'gemini',
    model_name TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
    convert_trad_to_simp INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chapters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    chapter_index INTEGER NOT NULL,
    title_raw TEXT NOT NULL DEFAULT '',
    title_translated TEXT NOT NULL DEFAULT '',
    content_raw TEXT NOT NULL,
    content_sino_vietnamese TEXT NOT NULL DEFAULT '',
    content_translated TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    error_message TEXT NOT NULL DEFAULT '',
    qa_warnings TEXT NOT NULL DEFAULT '',
    volume_title TEXT NOT NULL DEFAULT '',
    chapter_type TEXT NOT NULL DEFAULT 'main',
    display_label TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_chapters_project_order
    ON chapters(project_id, chapter_index);

CREATE TABLE IF NOT EXISTS glossary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_term TEXT NOT NULL,
    target_term TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'character',
    aliases TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    is_verified INTEGER NOT NULL DEFAULT 1,
    UNIQUE(project_id, source_term)
);

CREATE INDEX IF NOT EXISTS idx_glossary_project
    ON glossary(project_id);
"""


async def init_db() -> None:
    """Initialize SQLite schema, indexes, and lightweight migrations."""
    ensure_data_dirs()
    async with aiosqlite.connect(DB_PATH) as db:
        await db.executescript(SCHEMA_SQL)

        p_cols = {row[1] for row in await (await db.execute("PRAGMA table_info(projects)")).fetchall()}
        if "style_prompt" not in p_cols:
            await db.execute("ALTER TABLE projects ADD COLUMN style_prompt TEXT NOT NULL DEFAULT ''")
            if "style_profile" in p_cols and "system_prompt" in p_cols:
                await db.execute(
                    "UPDATE projects SET style_prompt = TRIM(style_profile || '\n' || system_prompt)"
                )
            elif "system_prompt" in p_cols:
                await db.execute("UPDATE projects SET style_prompt = system_prompt")
        if "api_profile_id" not in p_cols:
            await db.execute("ALTER TABLE projects ADD COLUMN api_profile_id TEXT NOT NULL DEFAULT ''")

        g_cols = {row[1] for row in await (await db.execute("PRAGMA table_info(glossary)")).fetchall()}
        if "note" not in g_cols:
            await db.execute("ALTER TABLE glossary ADD COLUMN note TEXT NOT NULL DEFAULT ''")
            if "gender_note" in g_cols:
                await db.execute("UPDATE glossary SET note = gender_note")
        if "aliases" not in g_cols:
            await db.execute("ALTER TABLE glossary ADD COLUMN aliases TEXT NOT NULL DEFAULT ''")

        c_cols = {row[1] for row in await (await db.execute("PRAGMA table_info(chapters)")).fetchall()}
        if "content_sino_vietnamese" not in c_cols:
            await db.execute(
                "ALTER TABLE chapters ADD COLUMN content_sino_vietnamese TEXT NOT NULL DEFAULT ''"
            )
            legacy_col = "content_" + "hanviet"
            if legacy_col in c_cols:
                await db.execute(
                    f"UPDATE chapters SET content_sino_vietnamese = {legacy_col}"
                )
        if "volume_title" not in c_cols:
            await db.execute("ALTER TABLE chapters ADD COLUMN volume_title TEXT NOT NULL DEFAULT ''")
        if "chapter_type" not in c_cols:
            await db.execute("ALTER TABLE chapters ADD COLUMN chapter_type TEXT NOT NULL DEFAULT 'main'")
        if "display_label" not in c_cols:
            await db.execute("ALTER TABLE chapters ADD COLUMN display_label TEXT NOT NULL DEFAULT ''")
        if "content_hash" not in c_cols:
            await db.execute("ALTER TABLE chapters ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''")

        await db.commit()


@asynccontextmanager
async def get_db() -> AsyncGenerator[aiosqlite.Connection, None]:
    """Yield an async SQLite connection with row_factory and foreign keys enabled."""
    ensure_data_dirs()
    db = await aiosqlite.connect(DB_PATH)
    db.row_factory = aiosqlite.Row
    await db.execute("PRAGMA foreign_keys = ON;")
    try:
        yield db
    finally:
        await db.close()
