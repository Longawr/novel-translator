import asyncio
import tempfile
import unittest
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import AsyncMock, patch

import aiosqlite

from app.config import DEFAULT_WORKFLOW, RuntimeConfig, WorkflowStep
from app.core.llm_client import StoryBibleResult, TranslatedChunkResult
from app.core.translator import start_batch_job, translate_single_chapter
from app.database import SCHEMA_SQL


def _make_runtime_config(*, bootstrap_enabled: bool = True) -> RuntimeConfig:
    workflow: dict[str, WorkflowStep] = {
        key: {
            "enabled": step["enabled"],
            "provider": "gemini",
            "base_url": "",
            "profile_id": "prof-1",
            "model_name": "mock-model",
            "temperature": step["temperature"],
        }
        for key, step in DEFAULT_WORKFLOW.items()
    }
    workflow["bootstrap"]["enabled"] = bootstrap_enabled
    return {
        "gemini_api_key": "test-key",
        "openai_api_key": "",
        "openai_base_url": "https://api.openai.com/v1",
        "default_provider": "gemini",
        "default_gemini_model": "gemini-3.5-flash-lite",
        "default_openai_model": "deepseek-chat",
        "max_concurrency": 3,
        "api_profiles": [
            {
                "id": "prof-1",
                "name": "Test Profile",
                "provider": "gemini",
                "base_url": "",
                "api_key": "test-key",
                "is_default": True,
            }
        ],
        "workflow": workflow,
    }


class AutoBootstrapBeforeFirstChapterTests(unittest.IsolatedAsyncioTestCase):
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

    async def _seed_project(
        self, *, style_prompt: str, chapter_count: int
    ) -> list[int]:
        async with self._get_test_db() as db:
            proj_cur = await db.execute(
                "INSERT INTO projects (title, style_prompt) VALUES (?, ?)",
                ("Truyện test", style_prompt),
            )
            project_id = proj_cur.lastrowid
            assert project_id is not None
            chapter_ids: list[int] = []
            for idx in range(1, chapter_count + 1):
                chap_cur = await db.execute(
                    """
                    INSERT INTO chapters (project_id, chapter_index, title_raw, content_raw)
                    VALUES (?, ?, ?, ?)
                    """,
                    (project_id, idx, f"第{idx}章", f"正文第{idx}章内容"),
                )
                chap_id = chap_cur.lastrowid
                assert chap_id is not None
                chapter_ids.append(chap_id)
            await db.commit()
        return chapter_ids

    async def test_skips_auto_bootstrap_when_only_one_chapter(self) -> None:
        chapter_ids = await self._seed_project(style_prompt="", chapter_count=1)
        cfg = _make_runtime_config(bootstrap_enabled=True)
        mock_bible = AsyncMock(
            return_value=StoryBibleResult(style_prompt="Văn phong mới", entities=[])
        )
        mock_translate = AsyncMock(
            return_value=TranslatedChunkResult(
                translated_title="Chương 1",
                translated_text="Nội dung chương 1",
                summary="Tóm tắt 1",
                new_entities=[],
            )
        )

        with (
            patch("app.core.translator.get_db", self._get_test_db),
            patch("app.core.translator.load_runtime_config", return_value=cfg),
            patch(
                "app.core.translator.resolve_llm_credential_pool",
                return_value=("gemini", ["test-key"], "", "mock-model", 0.2),
            ),
            patch("app.core.translator.analyze_story_bible", mock_bible),
            patch("app.core.translator.translate_chunk_with_retry", mock_translate),
        ):
            res = await translate_single_chapter(chapter_ids[0])

        self.assertEqual(res["status"], "done")
        mock_bible.assert_not_awaited()
        self.assertEqual(mock_translate.await_args_list[0].kwargs["style_prompt"], "")

    async def test_runs_auto_bootstrap_with_two_chapters_and_applies_style(self) -> None:
        chapter_ids = await self._seed_project(style_prompt="", chapter_count=2)
        cfg = _make_runtime_config(bootstrap_enabled=True)
        mock_bible = AsyncMock(
            return_value=StoryBibleResult(
                style_prompt="Tiên hiệp cổ phong",
                entities=[
                    {
                        "source": "韩立",
                        "target": "Hàn Lập",
                        "category": "character",
                        "aliases": "",
                        "note": "",
                    }
                ],
            )
        )
        mock_translate = AsyncMock(
            return_value=TranslatedChunkResult(
                translated_title="Chương 1",
                translated_text="Nội dung chương 1",
                summary="Tóm tắt 1",
                new_entities=[],
            )
        )

        with (
            patch("app.core.translator.get_db", self._get_test_db),
            patch("app.core.translator.load_runtime_config", return_value=cfg),
            patch(
                "app.core.translator.resolve_llm_credential_pool",
                return_value=("gemini", ["test-key"], "", "mock-model", 0.2),
            ),
            patch("app.core.translator.analyze_story_bible", mock_bible),
            patch("app.core.translator.translate_chunk_with_retry", mock_translate),
        ):
            res = await translate_single_chapter(chapter_ids[0])

        self.assertEqual(res["status"], "done")
        mock_bible.assert_awaited_once()
        sample_arg = mock_bible.await_args_list[0].kwargs["sample_text"]
        self.assertIn("Chương 1", sample_arg)
        self.assertIn("Chương 2", sample_arg)
        self.assertEqual(
            mock_translate.await_args_list[0].kwargs["style_prompt"],
            "Tiên hiệp cổ phong",
        )

    async def test_caps_auto_bootstrap_sample_to_three_chapters(self) -> None:
        chapter_ids = await self._seed_project(style_prompt="", chapter_count=5)
        cfg = _make_runtime_config(bootstrap_enabled=True)
        mock_bible = AsyncMock(
            return_value=StoryBibleResult(style_prompt="Đô thị hiện đại", entities=[])
        )
        mock_translate = AsyncMock(
            return_value=TranslatedChunkResult(
                translated_title="Chương 1",
                translated_text="Nội dung chương 1",
                summary="Tóm tắt 1",
                new_entities=[],
            )
        )

        with (
            patch("app.core.translator.get_db", self._get_test_db),
            patch("app.core.translator.load_runtime_config", return_value=cfg),
            patch(
                "app.core.translator.resolve_llm_credential_pool",
                return_value=("gemini", ["test-key"], "", "mock-model", 0.2),
            ),
            patch("app.core.translator.analyze_story_bible", mock_bible),
            patch("app.core.translator.translate_chunk_with_retry", mock_translate),
        ):
            await translate_single_chapter(chapter_ids[0])

        sample_arg = mock_bible.await_args_list[0].kwargs["sample_text"]
        self.assertIn("Chương 3", sample_arg)
        self.assertNotIn("Chương 4", sample_arg)

    async def test_skips_when_style_prompt_exists_or_not_first_chapter_or_unconfigured(self) -> None:
        with_style = await self._seed_project(
            style_prompt="Đã có văn phong", chapter_count=3
        )
        no_style = await self._seed_project(style_prompt="", chapter_count=3)
        cfg_disabled = _make_runtime_config(bootstrap_enabled=False)
        cfg_enabled = _make_runtime_config(bootstrap_enabled=True)
        mock_bible = AsyncMock(
            return_value=StoryBibleResult(style_prompt="Mới", entities=[])
        )
        mock_translate = AsyncMock(
            return_value=TranslatedChunkResult(
                translated_title="Chương",
                translated_text="Nội dung",
                summary="Tóm tắt",
                new_entities=[],
            )
        )

        with (
            patch("app.core.translator.get_db", self._get_test_db),
            patch("app.core.translator.load_runtime_config", return_value=cfg_enabled),
            patch(
                "app.core.translator.resolve_llm_credential_pool",
                return_value=("gemini", ["test-key"], "", "mock-model", 0.2),
            ),
            patch("app.core.translator.analyze_story_bible", mock_bible),
            patch("app.core.translator.translate_chunk_with_retry", mock_translate),
        ):
            await translate_single_chapter(with_style[0])
            await translate_single_chapter(no_style[1])

        with (
            patch("app.core.translator.get_db", self._get_test_db),
            patch("app.core.translator.load_runtime_config", return_value=cfg_disabled),
            patch("app.core.translator.analyze_story_bible", mock_bible),
            patch("app.core.translator.translate_chunk_with_retry", mock_translate),
        ):
            await translate_single_chapter(no_style[0])

        with (
            patch("app.core.translator.get_db", self._get_test_db),
            patch("app.core.translator.load_runtime_config", return_value=cfg_enabled),
            patch(
                "app.core.translator.resolve_llm_credential_pool",
                side_effect=ValueError("Chưa chọn API Key"),
            ),
            patch("app.core.translator.analyze_story_bible", mock_bible),
            patch("app.core.translator.translate_chunk_with_retry", mock_translate),
        ):
            res = await translate_single_chapter(no_style[0])

        self.assertEqual(res["status"], "done")
        mock_bible.assert_not_awaited()

    async def test_parallel_batch_runs_chapter_one_bootstrap_before_later_chapters(
        self,
    ) -> None:
        chapter_ids = await self._seed_project(style_prompt="", chapter_count=3)
        async with self._get_test_db() as db:
            proj_cur = await db.execute(
                "SELECT project_id FROM chapters WHERE id = ?", (chapter_ids[0],)
            )
            proj_row = await proj_cur.fetchone()
            assert proj_row is not None
            project_id = int(proj_row["project_id"])

        cfg = _make_runtime_config(bootstrap_enabled=True)
        mock_bible = AsyncMock(
            return_value=StoryBibleResult(style_prompt="Huyền huyễn", entities=[])
        )
        mock_translate = AsyncMock(
            return_value=TranslatedChunkResult(
                translated_title="Chương",
                translated_text="Nội dung",
                summary="Tóm tắt",
                new_entities=[],
            )
        )

        with (
            patch("app.core.translator.get_db", self._get_test_db),
            patch("app.core.translator.load_runtime_config", return_value=cfg),
            patch(
                "app.core.translator.resolve_llm_credential_pool",
                return_value=("gemini", ["test-key"], "", "mock-model", 0.2),
            ),
            patch("app.core.translator.analyze_story_bible", mock_bible),
            patch("app.core.translator.translate_chunk_with_retry", mock_translate),
        ):
            job = await start_batch_job(
                project_id=project_id,
                start_index=1,
                end_index=3,
                use_rolling_summary=False,
            )
            while not job.done:
                await asyncio.sleep(0.01)

        mock_bible.assert_awaited_once()
        self.assertEqual(mock_translate.await_count, 3)
        for call in mock_translate.await_args_list:
            self.assertEqual(call.kwargs["style_prompt"], "Huyền huyễn")
