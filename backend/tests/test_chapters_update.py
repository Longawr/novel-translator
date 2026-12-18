import tempfile
import unittest
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import patch

import aiosqlite

from app.core.cleaner import compute_content_hash
from app.database import SCHEMA_SQL
from app.routers.chapters import update_chapter
from app.schemas import ChapterUpdate


class ChapterUpdateRawTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self._db_path = Path(self._tmpdir.name) / "test.db"
        async with aiosqlite.connect(self._db_path) as db:
            await db.executescript(SCHEMA_SQL)
            await db.commit()

    async def asyncTearDown(self) -> None:
        self._tmpdir.cleanup()

    @asynccontextmanager
    async def _get_test_db(self) -> AsyncGenerator[aiosqlite.Connection]:
        db = await aiosqlite.connect(self._db_path)
        db.row_factory = aiosqlite.Row
        await db.execute("PRAGMA foreign_keys = ON;")
        try:
            yield db
        finally:
            await db.close()

    async def test_update_chapter_content_raw_recomputes_hash_and_hanviet(self) -> None:
        async with self._get_test_db() as db:
            proj_cur = await db.execute(
                "INSERT INTO projects (title) VALUES (?)", ("Truyện test",)
            )
            project_id = proj_cur.lastrowid
            assert project_id is not None
            chap_cur = await db.execute(
                """
                INSERT INTO chapters (
                    project_id, chapter_index, title_raw, content_raw, content_hash, content_translated, status
                )
                VALUES (?, 1, ?, ?, ?, ?, 'done')
                """,
                (project_id, "第1章", "旧内容。", "old-hash", "Nội dung cũ."),
            )
            chapter_id = chap_cur.lastrowid
            assert chapter_id is not None
            await db.commit()

        with (
            patch("app.routers.chapters.get_db", self._get_test_db),
            patch("app.core.translator.get_db", self._get_test_db),
        ):
            updated = await update_chapter(
                chapter_id, ChapterUpdate(content_raw="韩立看着前方。")
            )

        self.assertEqual(updated.content_raw, "韩立看着前方。")
        self.assertEqual(updated.content_sino_vietnamese, "hàn lập khán trước tiền phương.")
        self.assertTrue(updated.sino_lines)

        async with self._get_test_db() as db:
            cur = await db.execute(
                "SELECT content_hash FROM chapters WHERE id = ?", (chapter_id,)
            )
            row = await cur.fetchone()
        assert row is not None
        self.assertEqual(row["content_hash"], compute_content_hash("韩立看着前方。"))
