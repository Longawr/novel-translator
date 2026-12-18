import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from app import config
from app.routers.settings import verify_and_add_api_key
from app.schemas import ApiKeyVerifyAddRequest


class ProviderPoolConfigTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        tmp_path = Path(self._tmpdir.name)
        self._settings_file = tmp_path / "settings.json"
        self._dicts_dir = tmp_path / "dicts"
        self._dicts_dir.mkdir(parents=True, exist_ok=True)
        self._patch_settings = patch.object(config, "SETTINGS_FILE", self._settings_file)
        self._patch_data = patch.object(config, "DATA_DIR", tmp_path)
        self._patch_dicts = patch.object(config, "DICTS_DIR", self._dicts_dir)
        self._patch_router_dicts = patch(
            "app.routers.settings.DICTS_DIR", self._dicts_dir
        )
        self._patch_settings.start()
        self._patch_data.start()
        self._patch_dicts.start()
        self._patch_router_dicts.start()

    def tearDown(self) -> None:
        self._patch_router_dicts.stop()
        self._patch_dicts.stop()
        self._patch_data.stop()
        self._patch_settings.stop()
        self._tmpdir.cleanup()

    def test_resolves_pool_by_provider_and_base_url_without_profile_id(self) -> None:
        payload = {
            "api_profiles": [
                {
                    "id": "ds-1",
                    "name": "DeepSeek",
                    "provider": "openai",
                    "base_url": "https://api.deepseek.com/v1",
                    "api_key": "sk-ds-1",
                    "is_default": False,
                },
                {
                    "id": "ds-2",
                    "name": "DeepSeek",
                    "provider": "openai",
                    "base_url": "https://api.deepseek.com/v1/",
                    "api_key": "sk-ds-2",
                    "is_default": True,
                },
                {
                    "id": "oa-1",
                    "name": "OpenAI",
                    "provider": "openai",
                    "base_url": "https://api.openai.com/v1",
                    "api_key": "sk-oa-1",
                    "is_default": False,
                },
            ],
            "workflow": {
                "translate": {
                    "enabled": True,
                    "provider": "openai",
                    "base_url": "https://api.deepseek.com/v1",
                    "profile_id": "",
                    "model_name": "deepseek-chat",
                    "temperature": 0.3,
                }
            },
        }
        self._settings_file.write_text(json.dumps(payload), encoding="utf-8")

        provider, keys, base_url, model, temp = config.resolve_llm_credential_pool(
            "translate"
        )

        self.assertEqual(provider, "openai")
        self.assertEqual(keys, ["sk-ds-2", "sk-ds-1"])
        self.assertEqual(base_url, "https://api.deepseek.com/v1")
        self.assertEqual(model, "deepseek-chat")
        self.assertEqual(temp, 0.3)

    def test_backfills_legacy_profile_id_into_provider_and_base_url(self) -> None:
        payload = {
            "api_profiles": [
                {
                    "id": "gem-1",
                    "name": "Google Gemini",
                    "provider": "gemini",
                    "base_url": "",
                    "api_key": "AIza-1",
                    "is_default": True,
                },
                {
                    "id": "gem-2",
                    "name": "Google Gemini",
                    "provider": "gemini",
                    "base_url": "",
                    "api_key": "AIza-2",
                    "is_default": False,
                },
            ],
            "workflow": {
                "translate": {
                    "enabled": True,
                    "profile_id": "gem-1",
                    "model_name": "gemini-2.5-flash",
                    "temperature": 0.3,
                }
            },
        }
        self._settings_file.write_text(json.dumps(payload), encoding="utf-8")

        loaded = config.load_runtime_config()
        self.assertEqual(loaded["workflow"]["translate"]["provider"], "gemini")
        provider, keys, _url, model, _temp = config.resolve_llm_credential_pool(
            "translate"
        )
        self.assertEqual(provider, "gemini")
        self.assertEqual(keys, ["AIza-1", "AIza-2"])
        self.assertEqual(model, "gemini-2.5-flash")

    async def test_verify_and_add_api_key_rejects_invalid_and_adds_valid(self) -> None:
        self._settings_file.write_text(
            json.dumps(
                {
                    "api_profiles": [
                        {
                            "id": "gemini-default",
                            "name": "Google Gemini",
                            "provider": "gemini",
                            "base_url": "",
                            "api_key": "",
                            "is_default": True,
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )

        with patch(
            "app.routers.settings.list_available_models",
            AsyncMock(side_effect=RuntimeError("API key not valid")),
        ):
            bad = await verify_and_add_api_key(
                ApiKeyVerifyAddRequest(
                    provider="gemini",
                    base_url="",
                    api_key="bad-key",
                )
            )

        self.assertFalse(bad["ok"])
        self.assertIsNone(bad["settings"])
        self.assertEqual(config.load_runtime_config()["api_profiles"][0]["api_key"], "")

        with patch(
            "app.routers.settings.list_available_models",
            AsyncMock(return_value=["gemini-2.5-flash", "gemini-2.5-pro"]),
        ):
            first_ok = await verify_and_add_api_key(
                ApiKeyVerifyAddRequest(
                    provider="gemini",
                    base_url="",
                    api_key="AIza-valid-1",
                )
            )
            dup_res = await verify_and_add_api_key(
                ApiKeyVerifyAddRequest(
                    provider="gemini",
                    base_url="",
                    api_key="AIza-valid-1",
                )
            )
            second_ok = await verify_and_add_api_key(
                ApiKeyVerifyAddRequest(
                    provider="gemini",
                    base_url="",
                    api_key="AIza-valid-2",
                )
            )

        self.assertTrue(first_ok["ok"])
        self.assertEqual(first_ok["models"], ["gemini-2.5-flash", "gemini-2.5-pro"])
        self.assertFalse(dup_res["ok"])
        self.assertTrue(second_ok["ok"])

        profiles = config.load_runtime_config()["api_profiles"]
        self.assertEqual([p["api_key"] for p in profiles], ["AIza-valid-1", "AIza-valid-2"])
