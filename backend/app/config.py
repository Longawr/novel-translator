import json
from pathlib import Path
from typing import Any
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DICTS_DIR = DATA_DIR / "dicts"
DB_PATH = DATA_DIR / "app.db"
SETTINGS_FILE = DATA_DIR / "settings.json"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BASE_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    host: str = "127.0.0.1"
    port: int = 8000
    gemini_api_key: str = ""
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    default_provider: str = "gemini"
    default_gemini_model: str = "gemini-3.5-flash-lite"
    default_openai_model: str = "deepseek-chat"
    max_concurrency: int = 3


settings = Settings()


def ensure_data_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    DICTS_DIR.mkdir(parents=True, exist_ok=True)


def _infer_openai_profile_name(base_url: str) -> str:
    url = base_url.lower()
    if "deepseek" in url:
        return "DeepSeek"
    if "11434" in url:
        return "Ollama (Local)"
    if "1234" in url:
        return "LM Studio (Local)"
    if "openai.com" in url:
        return "OpenAI"
    return "OpenAI-Compatible"


def _normalize_url(url: str) -> str:
    return url.strip().rstrip("/").lower()


def _normalize_profile(raw: dict[str, Any], index: int) -> dict[str, Any]:
    provider = "openai" if raw.get("provider") == "openai" else "gemini"
    base_url = str(raw.get("base_url") or "").strip()
    if provider == "openai" and not base_url:
        base_url = "https://api.openai.com/v1"
    elif provider == "gemini":
        base_url = ""

    api_key = str(raw.get("api_key") or "").strip()
    if not api_key and isinstance(raw.get("api_keys"), list) and raw["api_keys"]:
        api_key = str(raw["api_keys"][0] or "").strip()

    default_name = "Google Gemini" if provider == "gemini" else _infer_openai_profile_name(base_url)
    return {
        "id": str(raw.get("id") or f"profile-{index + 1}").strip(),
        "name": str(raw.get("name") or default_name).strip(),
        "provider": provider,
        "base_url": base_url,
        "api_key": api_key,
        "is_default": bool(raw.get("is_default", False)),
    }


def _expand_multi_key_profiles(raw_profiles: list[Any]) -> list[dict[str, Any]]:
    """Expand any legacy multi-key profile entries into 1 row per API key."""
    expanded: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_profiles):
        if not isinstance(item, dict):
            continue
        raw_keys = item.get("api_keys")
        if isinstance(raw_keys, list) and len(raw_keys) > 1:
            clean_keys = [str(k).strip() for k in raw_keys if str(k).strip()]
            if clean_keys:
                base_id = str(item.get("id") or f"profile-{idx + 1}").strip()
                is_def = bool(item.get("is_default", False))
                for k_idx, key in enumerate(clean_keys):
                    row_id = base_id if k_idx == 0 else f"{base_id}-k{k_idx + 1}"
                    expanded.append(
                        _normalize_profile(
                            {
                                **item,
                                "id": row_id,
                                "api_key": key,
                                "is_default": is_def and k_idx == 0,
                            },
                            len(expanded),
                        )
                    )
                continue
        expanded.append(_normalize_profile(item, len(expanded)))
    return expanded


def _build_legacy_profiles(base: dict[str, Any]) -> list[dict[str, Any]]:
    default_provider = "openai" if base.get("default_provider") == "openai" else "gemini"
    openai_url = str(base.get("openai_base_url") or "https://api.openai.com/v1").strip()
    return [
        {
            "id": "gemini-default",
            "name": "Google Gemini",
            "provider": "gemini",
            "base_url": "",
            "api_key": str(base.get("gemini_api_key") or "").strip(),
            "is_default": default_provider == "gemini",
        },
        {
            "id": "openai-default",
            "name": _infer_openai_profile_name(openai_url),
            "provider": "openai",
            "base_url": openai_url,
            "api_key": str(base.get("openai_api_key") or "").strip(),
            "is_default": default_provider == "openai",
        },
    ]


def _ensure_single_default(profiles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not profiles:
        return profiles
    found_default = False
    for p in profiles:
        if p["is_default"] and not found_default:
            found_default = True
        else:
            p["is_default"] = False
    if not found_default:
        profiles[0]["is_default"] = True
    return profiles


def _get_active_profile(cfg: dict[str, Any]) -> dict[str, Any] | None:
    profiles: list[dict[str, Any]] = cfg.get("api_profiles") or []
    return next((p for p in profiles if p["is_default"]), profiles[0] if profiles else None)


DEFAULT_WORKFLOW: dict[str, dict[str, Any]] = {
    "bootstrap": {
        "enabled": True,
        "profile_id": "",
        "model_name": "",
        "temperature": 0.2,
    },
    "translate": {
        "enabled": True,
        "profile_id": "",
        "model_name": "",
        "temperature": 0.3,
    },
    "repair": {
        "enabled": True,
        "profile_id": "",
        "model_name": "",
        "temperature": 0.1,
    },
    "polish": {
        "enabled": False,
        "profile_id": "",
        "model_name": "",
        "temperature": 0.3,
    },
}


def _normalize_workflow(raw: Any) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    src = raw if isinstance(raw, dict) else {}
    for task_key, defaults in DEFAULT_WORKFLOW.items():
        step = src.get(task_key)
        if not isinstance(step, dict):
            step = {}
        try:
            temp = float(step.get("temperature", defaults["temperature"]))
        except (TypeError, ValueError):
            temp = float(defaults["temperature"])
        temp = max(0.0, min(1.5, round(temp, 2)))
        result[task_key] = {
            "enabled": bool(step.get("enabled", defaults["enabled"])),
            "profile_id": str(step.get("profile_id") or "").strip(),
            "model_name": str(step.get("model_name") or "").strip(),
            "temperature": temp,
        }
    return result


def _sync_legacy_fields(cfg: dict[str, Any]) -> None:
    profiles: list[dict[str, Any]] = cfg.get("api_profiles") or []
    if not profiles:
        return
    default_p = _get_active_profile(cfg) or profiles[0]
    gemini_p = (
        next((p for p in profiles if p["provider"] == "gemini" and p["is_default"]), None)
        or next((p for p in profiles if p["provider"] == "gemini" and p["api_key"]), None)
        or next((p for p in profiles if p["provider"] == "gemini"), None)
    )
    openai_p = (
        next((p for p in profiles if p["provider"] == "openai" and p["is_default"]), None)
        or next((p for p in profiles if p["provider"] == "openai" and p["api_key"]), None)
        or next((p for p in profiles if p["provider"] == "openai"), None)
    )

    cfg["default_provider"] = default_p["provider"]
    if gemini_p:
        cfg["gemini_api_key"] = gemini_p["api_key"]
    if openai_p:
        cfg["openai_api_key"] = openai_p["api_key"]
        cfg["openai_base_url"] = openai_p["base_url"] or "https://api.openai.com/v1"


def load_runtime_config() -> dict[str, Any]:
    """Load config combining .env defaults with local settings.json overrides."""
    ensure_data_dirs()
    base: dict[str, Any] = {
        "gemini_api_key": settings.gemini_api_key,
        "openai_api_key": settings.openai_api_key,
        "openai_base_url": settings.openai_base_url,
        "default_provider": settings.default_provider,
        "default_gemini_model": settings.default_gemini_model,
        "default_openai_model": settings.default_openai_model,
        "max_concurrency": settings.max_concurrency,
        "api_profiles": [],
        "workflow": _normalize_workflow(None),
    }
    saved: dict[str, Any] = {}
    if SETTINGS_FILE.exists():
        try:
            saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            for k, v in saved.items():
                if k not in ("api_profiles", "workflow") and k in base and v is not None and v != "":
                    base[k] = v
        except (json.JSONDecodeError, OSError):
            saved = {}

    if base["default_gemini_model"] == "gemini-2.5-flash" and not base["gemini_api_key"]:
        base["default_gemini_model"] = "gemini-3.5-flash-lite"

    raw_profiles = saved.get("api_profiles") if isinstance(saved, dict) else None
    if isinstance(raw_profiles, list) and len(raw_profiles) > 0:
        profiles = _expand_multi_key_profiles(raw_profiles)
    else:
        profiles = _build_legacy_profiles(base)

    base["api_profiles"] = _ensure_single_default(profiles)
    base["workflow"] = _normalize_workflow(saved.get("workflow") if isinstance(saved, dict) else None)
    _sync_legacy_fields(base)
    return base


def save_runtime_config(updates: dict[str, Any]) -> dict[str, Any]:
    """Persist configuration updates and API key rows to local data/settings.json."""
    current = load_runtime_config()
    existing_by_id = {p["id"]: p for p in current.get("api_profiles", [])}

    incoming_profiles = updates.get("api_profiles")
    if isinstance(incoming_profiles, list) and len(incoming_profiles) > 0:
        merged_profiles: list[dict[str, Any]] = []
        for idx, raw in enumerate(incoming_profiles):
            if not isinstance(raw, dict):
                continue
            pid = str(raw.get("id") or f"profile-{idx + 1}").strip()
            prev = existing_by_id.get(pid, {})
            clear_key = bool(raw.get("clear_key", False))
            incoming_key = str(raw.get("api_key") or "").strip()
            if clear_key:
                final_key = ""
            elif incoming_key:
                final_key = incoming_key
            else:
                final_key = str(prev.get("api_key") or "").strip()

            merged_profiles.append(
                _normalize_profile(
                    {
                        "id": pid,
                        "name": raw.get("name"),
                        "provider": raw.get("provider"),
                        "base_url": raw.get("base_url"),
                        "api_key": final_key,
                        "is_default": raw.get("is_default", False),
                    },
                    idx,
                )
            )
        if merged_profiles:
            current["api_profiles"] = _ensure_single_default(merged_profiles)

    for k, v in updates.items():
        if k not in ("api_profiles", "workflow") and k in current and v is not None:
            current[k] = v

    if "workflow" in updates and isinstance(updates["workflow"], dict):
        current["workflow"] = _normalize_workflow(updates["workflow"])

    if not isinstance(incoming_profiles, list):
        profiles = current.get("api_profiles", [])
        if "gemini_api_key" in updates:
            for p in profiles:
                if p["provider"] == "gemini":
                    p["api_key"] = str(updates["gemini_api_key"]).strip()
                    break
        if "openai_api_key" in updates:
            for p in profiles:
                if p["provider"] == "openai":
                    p["api_key"] = str(updates["openai_api_key"]).strip()
                    break
        if "openai_base_url" in updates:
            for p in profiles:
                if p["provider"] == "openai":
                    p["base_url"] = str(updates["openai_base_url"]).strip()
                    break
        if "default_provider" in updates:
            target_prov = updates["default_provider"]
            switched = False
            for p in profiles:
                if p["provider"] == target_prov and not switched:
                    p["is_default"] = True
                    switched = True
                else:
                    p["is_default"] = False
            _ensure_single_default(profiles)

    _sync_legacy_fields(current)
    ensure_data_dirs()
    SETTINGS_FILE.write_text(
        json.dumps(current, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return current


_TASK_LABELS = {
    "bootstrap": "Phân tích văn phong & Thuật ngữ",
    "translate": "Dịch nội dung chính",
    "repair": "Sửa sót chữ Hán (Pass 2)",
    "polish": "Chuốt văn phong toàn chương (Pass 3)",
}


def resolve_llm_credential_pool(task: str = "") -> tuple[str, list[str], str, str, float]:
    """Resolve task-specific API profile credentials, fallback keys, model, and temperature strictly from Workflow."""
    cfg = load_runtime_config()
    profiles: list[dict[str, Any]] = cfg.get("api_profiles") or []
    workflow = cfg.get("workflow") or {}
    step = workflow.get(task) if task else None
    if not isinstance(step, dict):
        raise ValueError(f"Bước Workflow '{task}' không hợp lệ.")

    task_label = _TASK_LABELS.get(task, task)
    step_profile_id = str(step.get("profile_id") or "").strip()
    if not step_profile_id:
        raise ValueError(
            f"Chưa chọn API Key cho bước '{task_label}' trong Cài đặt hệ thống -> Workflow & Dịch thuật."
        )

    target = next((p for p in profiles if p["id"] == step_profile_id), None)
    if not target:
        raise ValueError(
            f"API Key đã gán cho bước '{task_label}' không còn tồn tại. Vui lòng chọn lại trong Workflow."
        )

    resolved_model = str(step.get("model_name") or "").strip()
    if not resolved_model:
        raise ValueError(
            f"Chưa chọn Model cho bước '{task_label}' trong Cài đặt hệ thống -> Workflow & Dịch thuật."
        )

    try:
        temperature = float(step.get("temperature", 0.3))
    except (TypeError, ValueError):
        temperature = 0.3

    target_provider = target["provider"]
    target_url = target["base_url"] or "https://api.openai.com/v1"
    norm_target_url = _normalize_url(target_url)

    keys: list[str] = []
    seen: set[str] = set()
    for candidate in [target, *profiles]:
        if candidate["provider"] != target_provider:
            continue
        if target_provider == "openai":
            cand_url = _normalize_url(candidate["base_url"] or "https://api.openai.com/v1")
            if cand_url != norm_target_url:
                continue
        k = str(candidate.get("api_key") or "").strip()
        if k and k not in seen:
            seen.add(k)
            keys.append(k)

    return target_provider, keys, target_url, resolved_model, temperature
