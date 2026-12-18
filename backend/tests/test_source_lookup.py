import json
import unittest
from unittest.mock import patch

from app.core.source_lookup import lookup_source_segment, suggest_term_entry


class SourceLookupTests(unittest.IsolatedAsyncioTestCase):
    async def test_gemini_lookup_returns_source_and_hanviet(self) -> None:
        gemini_json = json.dumps(
            {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "source_phrase": "看着",
                                            "source_sentence": "韩立看着远处的青云门。",
                                            "note": "Từ gốc chỉ hành động đang nhìn.",
                                        },
                                        ensure_ascii=False,
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
            ensure_ascii=False,
        )

        with (
            patch(
                "app.core.source_lookup.load_runtime_config",
                return_value={
                    "workflow": {
                        "repair": {"enabled": True},
                        "translate": {"enabled": True},
                    }
                },
            ),
            patch(
                "app.core.source_lookup.resolve_llm_credential_pool",
                return_value=("gemini", ["key-1"], "", "gemini-2.5-flash", 0.1),
            ),
            patch(
                "app.core.source_lookup._post_json",
                return_value=gemini_json,
            ),
        ):
            res = await lookup_source_segment(
                selected_text="nhìn",
                trans_paragraph="Hàn Lập nhìn Thanh Vân Môn ở đằng xa.",
                raw_context="韩立看着远处的青云门。",
            )

        self.assertEqual(res["source_phrase"], "看着")
        self.assertEqual(res["source_phrase_hv"], "khán trước")
        self.assertEqual(res["source_sentence"], "韩立看着远处的青云门。")
        self.assertIn("trước", res["source_sentence_hv"])
        self.assertEqual(res["note"], "Từ gốc chỉ hành động đang nhìn.")

    async def test_openai_lookup_fails_over_keys_and_falls_back_to_translate_pool(self) -> None:
        openai_json = json.dumps(
            {
                "choices": [
                    {
                        "message": {
                            "content": '```json\n{"source_phrase": "青云门", "source_sentence": "韩立看着远处的青云门。", "note": ""}\n```'
                        }
                    }
                ]
            },
            ensure_ascii=False,
        )

        def _fake_resolve(task: str) -> tuple[str, list[str], str, str, float]:
            if task == "repair":
                raise ValueError("repair chưa cấu hình")
            return (
                "openai",
                ["bad-key", "good-key"],
                "https://api.deepseek.com/v1",
                "deepseek-chat",
                0.3,
            )

        calls: list[str] = []

        def _fake_post(
            url: str,
            headers: dict[str, str],
            payload: dict[str, object],
            timeout: float = 20.0,
        ) -> str:
            del url, payload, timeout
            auth = headers.get("Authorization", "")
            calls.append(auth)
            if "bad-key" in auth:
                raise RuntimeError("rate limit")
            return openai_json

        with (
            patch(
                "app.core.source_lookup.load_runtime_config",
                return_value={
                    "workflow": {
                        "repair": {"enabled": True},
                        "translate": {"enabled": True},
                    }
                },
            ),
            patch(
                "app.core.source_lookup.resolve_llm_credential_pool",
                side_effect=_fake_resolve,
            ),
            patch("app.core.source_lookup._post_json", side_effect=_fake_post),
        ):
            res = await lookup_source_segment(
                selected_text="Thanh Vân Môn",
                trans_paragraph="Hàn Lập nhìn Thanh Vân Môn ở đằng xa.",
                raw_context="韩立看着远处的青云门。",
            )

        self.assertEqual(calls, ["Bearer bad-key", "Bearer good-key"])
        self.assertEqual(res["source_phrase"], "青云门")
        self.assertTrue(res["source_phrase_hv"])

    async def test_suggest_term_entry_returns_glossary_and_missing_hanviet(self) -> None:
        openai_json = json.dumps(
            {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "target_term": "Hermione",
                                    "category": "character",
                                    "aliases": "赫敏·格兰杰",
                                    "note": "Tên nhân vật chính giữ nguyên tiếng Anh theo văn phong truyện.",
                                    "sino_vietnamese": "hách mẫn",
                                    "missing_readings": [{"char": "囧", "sino_vietnamese": "quẫn"}],
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
            ensure_ascii=False,
        )

        with (
            patch(
                "app.core.source_lookup.load_runtime_config",
                return_value={
                    "workflow": {
                        "bootstrap": {"enabled": True},
                        "repair": {"enabled": False},
                        "translate": {"enabled": True},
                    }
                },
            ),
            patch(
                "app.core.source_lookup.resolve_llm_credential_pool",
                return_value=("openai", ["k-1"], "https://api.openai.com/v1", "gpt-4o-mini", 0.2),
            ),
            patch("app.core.source_lookup._post_json", return_value=openai_json),
            patch("app.core.source_lookup.find_missing_hanzi", return_value=["囧"]),
            patch("app.core.source_lookup.convert_to_sino_vietnamese", return_value="hách 囧"),
        ):
            res = await suggest_term_entry(
                source_term="赫囧",
                raw_context="赫敏看着手中的魔杖。",
                selected_translation="Hermione",
                style_prompt="Giữ tên tiếng Anh.",
                glossary_hints=[("哈利", "Harry", "character")],
            )

        self.assertEqual(res["target_term"], "Hermione")
        self.assertEqual(res["category"], "character")
        self.assertEqual(res["aliases"], "赫敏·格兰杰")
        self.assertEqual(res["sino_vietnamese"], "hách mẫn")
        self.assertTrue(res["has_missing_hanviet"])
        self.assertEqual(res["missing_chars"], [{"char": "囧", "sino_vietnamese": "quẫn"}])

    async def test_dictionary_workflow_step_takes_priority_and_forwards_temperature(self) -> None:
        openai_json = json.dumps(
            {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "target_term": "Hogwarts",
                                    "category": "location",
                                    "aliases": "",
                                    "note": "",
                                    "sino_vietnamese": "hoắc cách ốc tì",
                                    "missing_readings": [],
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
            ensure_ascii=False,
        )

        captured_payloads: list[dict[str, object]] = []
        resolved_tasks: list[str] = []

        def _fake_resolve(task: str) -> tuple[str, list[str], str, str, float]:
            resolved_tasks.append(task)
            return ("openai", ["k-dict"], "https://api.openai.com/v1", "dict-custom-model", 0.42)

        def _fake_post(
            url: str,
            headers: dict[str, str],
            payload: dict[str, object],
            timeout: float = 20.0,
        ) -> str:
            del url, headers, timeout
            captured_payloads.append(payload)
            return openai_json

        with (
            patch(
                "app.core.source_lookup.load_runtime_config",
                return_value={
                    "workflow": {
                        "dictionary": {"enabled": True},
                        "bootstrap": {"enabled": True},
                        "repair": {"enabled": True},
                        "translate": {"enabled": True},
                    }
                },
            ),
            patch(
                "app.core.source_lookup.resolve_llm_credential_pool",
                side_effect=_fake_resolve,
            ),
            patch("app.core.source_lookup._post_json", side_effect=_fake_post),
        ):
            res = await suggest_term_entry(
                source_term="霍格沃茨",
                raw_context="霍格沃茨魔法学校。",
            )

        self.assertEqual(resolved_tasks, ["dictionary"])
        self.assertEqual(captured_payloads[0]["model"], "dict-custom-model")
        self.assertEqual(captured_payloads[0]["temperature"], 0.42)
        self.assertEqual(res["target_term"], "Hogwarts")
