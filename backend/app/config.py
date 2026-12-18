import json
from pathlib import Path
from typing import Literal, TypedDict, TypeGuard

from pydantic import TypeAdapter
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


class RuntimeApiProfile(TypedDict):
    id: str
    name: str
    provider: Literal["gemini", "openai"]
    base_url: str
    api_key: str
    is_default: bool


class WorkflowStep(TypedDict):
    enabled: bool
    provider: Literal["", "gemini", "openai"]
    base_url: str
    profile_id: str
    model_name: str
    temperature: float


class RuntimeConfig(TypedDict):
    gemini_api_key: str
    openai_api_key: str
    openai_base_url: str
    default_provider: str
    default_gemini_model: str
    default_openai_model: str
    max_concurrency: int
    api_profiles: list[RuntimeApiProfile]
    workflow: dict[str, WorkflowStep]


_CONFIG_DICT_ADAPTER: TypeAdapter[dict[str, object]] = TypeAdapter(dict[str, object])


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


def is_local_openai_url(url: str) -> bool:
    lowered = url.lower()
    return "localhost" in lowered or "127.0.0.1" in lowered


def collect_keys_for_endpoint(
    profiles: list[RuntimeApiProfile],
    provider: Literal["gemini", "openai"],
    base_url: str,
) -> tuple[str, list[str]]:
    """Return (resolved_base_url, deduplicated_api_keys) for a provider/endpoint."""
    if provider == "gemini":
        target_url = ""
        matching = [p for p in profiles if p["provider"] == "gemini"]
    else:
        target_url = base_url.strip() or "https://api.openai.com/v1"
        norm_target = _normalize_url(target_url)
        matching = [
            p
            for p in profiles
            if p["provider"] == "openai"
            and _normalize_url(p["base_url"] or "https://api.openai.com/v1") == norm_target
        ]

    ordered = sorted(matching, key=lambda p: not p["is_default"])
    keys: list[str] = []
    seen: set[str] = set()
    for p in ordered:
        k = p["api_key"].strip()
        if k and k not in seen:
            seen.add(k)
            keys.append(k)
    return target_url, keys


def _is_object_list(value: object) -> TypeGuard[list[object]]:
    return isinstance(value, list)


def _normalize_profile(raw: dict[str, object], index: int) -> RuntimeApiProfile:
    provider: Literal["gemini", "openai"] = (
        "openai" if raw.get("provider") == "openai" else "gemini"
    )
    base_url = str(raw.get("base_url") or "").strip()
    if provider == "openai" and not base_url:
        base_url = "https://api.openai.com/v1"
    elif provider == "gemini":
        base_url = ""

    api_key = str(raw.get("api_key") or "").strip()
    raw_keys = raw.get("api_keys")
    if not api_key and _is_object_list(raw_keys) and raw_keys:
        api_key = str(raw_keys[0] or "").strip()

    default_name = "Google Gemini" if provider == "gemini" else _infer_openai_profile_name(base_url)
    return {
        "id": str(raw.get("id") or f"profile-{index + 1}").strip(),
        "name": str(raw.get("name") or default_name).strip(),
        "provider": provider,
        "base_url": base_url,
        "api_key": api_key,
        "is_default": bool(raw.get("is_default", False)),
    }


def _expand_multi_key_profiles(raw_profiles: object) -> list[RuntimeApiProfile]:
    """Expand any legacy multi-key profile entries into 1 row per API key."""
    expanded: list[RuntimeApiProfile] = []
    if not _is_object_list(raw_profiles):
        return expanded

    for idx, item in enumerate(raw_profiles):
        if not isinstance(item, dict):
            continue
        raw = _CONFIG_DICT_ADAPTER.validate_python(item)
        raw_keys = raw.get("api_keys")
        if _is_object_list(raw_keys):
            if len(raw_keys) > 1:
                clean_keys = [str(key).strip() for key in raw_keys if str(key).strip()]
                if clean_keys:
                    base_id = str(raw.get("id") or f"profile-{idx + 1}").strip()
                    is_def = bool(raw.get("is_default", False))
                    for k_idx, key in enumerate(clean_keys):
                        row_id = base_id if k_idx == 0 else f"{base_id}-k{k_idx + 1}"
                        expanded.append(
                            _normalize_profile(
                                {
                                    **raw,
                                    "id": row_id,
                                    "api_key": key,
                                    "is_default": is_def and k_idx == 0,
                                },
                                len(expanded),
                            )
                        )
                    continue
        expanded.append(_normalize_profile(raw, len(expanded)))
    return expanded


def _build_legacy_profiles(base: RuntimeConfig) -> list[RuntimeApiProfile]:
    default_provider = "openai" if base["default_provider"] == "openai" else "gemini"
    openai_url = str(base["openai_base_url"] or "https://api.openai.com/v1").strip()
    return [
        {
            "id": "gemini-default",
            "name": "Google Gemini",
            "provider": "gemini",
            "base_url": "",
            "api_key": base["gemini_api_key"].strip(),
            "is_default": default_provider == "gemini",
        },
        {
            "id": "openai-default",
            "name": _infer_openai_profile_name(openai_url),
            "provider": "openai",
            "base_url": openai_url,
            "api_key": base["openai_api_key"].strip(),
            "is_default": default_provider == "openai",
        },
    ]


def _ensure_single_default(
    profiles: list[RuntimeApiProfile],
) -> list[RuntimeApiProfile]:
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


def _get_active_profile(cfg: RuntimeConfig) -> RuntimeApiProfile | None:
    profiles = cfg["api_profiles"]
    return next((p for p in profiles if p["is_default"]), profiles[0] if profiles else None)


DEFAULT_WORKFLOW: dict[str, WorkflowStep] = {
    "bootstrap": {
        "enabled": True,
        "provider": "",
        "base_url": "",
        "profile_id": "",
        "model_name": "",
        "temperature": 0.2,
    },
    "translate": {
        "enabled": True,
        "provider": "",
        "base_url": "",
        "profile_id": "",
        "model_name": "",
        "temperature": 0.3,
    },
    "repair": {
        "enabled": True,
        "provider": "",
        "base_url": "",
        "profile_id": "",
        "model_name": "",
        "temperature": 0.1,
    },
    "polish": {
        "enabled": False,
        "provider": "",
        "base_url": "",
        "profile_id": "",
        "model_name": "",
        "temperature": 0.3,
    },
    "dictionary": {
        "enabled": False,
        "provider": "",
        "base_url": "",
        "profile_id": "",
        "model_name": "",
        "temperature": 0.1,
    },
}


def _normalize_workflow(
    raw: object,
    profiles: list[RuntimeApiProfile] | None = None,
) -> dict[str, WorkflowStep]:
    result: dict[str, WorkflowStep] = {}
    src = _CONFIG_DICT_ADAPTER.validate_python(raw) if isinstance(raw, dict) else {}
    for task_key, defaults in DEFAULT_WORKFLOW.items():
        step = src.get(task_key)
        if not isinstance(step, dict):
            step = {}
        else:
            step = _CONFIG_DICT_ADAPTER.validate_python(step)

        profile_id = str(step.get("profile_id") or "").strip()
        raw_provider = str(step.get("provider") or "").strip()
        provider: Literal["", "gemini", "openai"]
        if raw_provider == "gemini":
            provider = "gemini"
        elif raw_provider == "openai":
            provider = "openai"
        else:
            provider = ""

        base_url = str(step.get("base_url") or "").strip()
        if not provider and profile_id and profiles:
            matched = next((p for p in profiles if p["id"] == profile_id), None)
            if matched is not None:
                provider = matched["provider"]
                base_url = matched["base_url"]

        if provider == "gemini":
            base_url = ""
        elif provider == "openai" and not base_url:
            base_url = "https://api.openai.com/v1"

        raw_temperature = step.get("temperature", defaults["temperature"])
        try:
            if not isinstance(raw_temperature, (str, int, float)):
                raise TypeError("Workflow temperature must be numeric.")
            temp = float(raw_temperature)
        except (TypeError, ValueError):
            temp = float(defaults["temperature"])
        temp = max(0.0, min(1.5, round(temp, 2)))
        result[task_key] = {
            "enabled": bool(step.get("enabled", defaults["enabled"])),
            "provider": provider,
            "base_url": base_url,
            "profile_id": profile_id,
            "model_name": str(step.get("model_name") or "").strip(),
            "temperature": temp,
        }
    return result


def _sync_legacy_fields(cfg: RuntimeConfig) -> None:
    profiles = cfg["api_profiles"]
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


def _apply_runtime_fields(
    config: RuntimeConfig,
    fields: dict[str, object],
    *,
    ignore_empty: bool,
) -> None:
    for key in (
        "gemini_api_key",
        "openai_api_key",
        "openai_base_url",
        "default_provider",
        "default_gemini_model",
        "default_openai_model",
    ):
        value = fields.get(key)
        if isinstance(value, str) and (value or not ignore_empty):
            match key:
                case "gemini_api_key":
                    config["gemini_api_key"] = value
                case "openai_api_key":
                    config["openai_api_key"] = value
                case "openai_base_url":
                    config["openai_base_url"] = value
                case "default_provider":
                    config["default_provider"] = value
                case "default_gemini_model":
                    config["default_gemini_model"] = value
                case "default_openai_model":
                    config["default_openai_model"] = value
    max_concurrency = fields.get("max_concurrency")
    if type(max_concurrency) is int:
        config["max_concurrency"] = max_concurrency


def load_runtime_config() -> RuntimeConfig:
    """Load config combining .env defaults with local settings.json overrides."""
    ensure_data_dirs()
    base: RuntimeConfig = {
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
    saved: dict[str, object] = {}
    if SETTINGS_FILE.exists():
        try:
            loaded: object = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                saved = _CONFIG_DICT_ADAPTER.validate_python(loaded)
            _apply_runtime_fields(base, saved, ignore_empty=True)
        except (json.JSONDecodeError, OSError):
            saved = {}

    if base["default_gemini_model"] == "gemini-2.5-flash" and not base["gemini_api_key"]:
        base["default_gemini_model"] = "gemini-3.5-flash-lite"

    raw_profiles = saved.get("api_profiles")
    if _is_object_list(raw_profiles):
        profiles = (
            _expand_multi_key_profiles(raw_profiles)
            if raw_profiles
            else _build_legacy_profiles(base)
        )
    else:
        profiles = _build_legacy_profiles(base)

    base["api_profiles"] = _ensure_single_default(profiles)
    base["workflow"] = _normalize_workflow(saved.get("workflow"), base["api_profiles"])
    _sync_legacy_fields(base)
    return base


def save_runtime_config(updates: dict[str, object]) -> RuntimeConfig:
    """Persist configuration updates and API key rows to local data/settings.json."""
    current = load_runtime_config()
    existing_profiles = current["api_profiles"]
    existing_by_id = {profile["id"]: profile for profile in existing_profiles}

    incoming_profiles = updates.get("api_profiles")
    if _is_object_list(incoming_profiles):
        if incoming_profiles:
            merged_profiles: list[RuntimeApiProfile] = []
            for idx, item in enumerate(incoming_profiles):
                if not isinstance(item, dict):
                    continue
                raw = _CONFIG_DICT_ADAPTER.validate_python(item)
                pid = str(raw.get("id") or f"profile-{idx + 1}").strip()
                prev = existing_by_id.get(pid)
                clear_key = bool(raw.get("clear_key", False))
                incoming_key = str(raw.get("api_key") or "").strip()
                if clear_key:
                    final_key = ""
                elif incoming_key:
                    final_key = incoming_key
                else:
                    final_key = prev["api_key"].strip() if prev else ""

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

    _apply_runtime_fields(current, updates, ignore_empty=False)

    workflow_update = updates.get("workflow")
    if isinstance(workflow_update, dict):
        current["workflow"] = _normalize_workflow(
            _CONFIG_DICT_ADAPTER.validate_python(workflow_update),
            current["api_profiles"],
        )

    if not _is_object_list(incoming_profiles):
        profiles = current["api_profiles"]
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


def _endpoint_display_name(provider: Literal["gemini", "openai"], base_url: str) -> str:
    if provider == "gemini":
        return "Google Gemini"
    return _infer_openai_profile_name(base_url or "https://api.openai.com/v1")


def check_duplicate_api_key(
    provider: Literal["gemini", "openai"],
    base_url: str,
    api_key: str,
) -> str | None:
    """Return an error message if the same (provider, endpoint, api_key) already exists."""
    current = load_runtime_config()
    target_url = "" if provider == "gemini" else (base_url.strip() or "https://api.openai.com/v1")
    norm_target = _normalize_url(target_url)
    clean_key = api_key.strip()
    is_local = provider == "openai" and is_local_openai_url(target_url)

    for p in current["api_profiles"]:
        if p["provider"] != provider:
            continue
        if provider == "openai":
            cand_url = _normalize_url(p["base_url"] or "https://api.openai.com/v1")
            if cand_url != norm_target:
                continue
        existing_key = p["api_key"].strip()
        if clean_key and existing_key == clean_key:
            return "API Key này đã có trong pool của provider này."
        if is_local and not clean_key and not existing_key:
            return "Endpoint local này đã có trong danh sách."
    return None


def add_api_key_to_pool(
    *,
    provider: Literal["gemini", "openai"],
    base_url: str,
    api_key: str,
    name: str = "",
    is_default: bool = False,
) -> RuntimeConfig:
    """Add a verified API key to the provider's pool, filling any empty placeholder row first."""
    current = load_runtime_config()
    profiles = list(current["api_profiles"])
    target_url = "" if provider == "gemini" else (base_url.strip() or "https://api.openai.com/v1")
    norm_target = _normalize_url(target_url)
    clean_key = api_key.strip()
    display_name = name.strip() or _endpoint_display_name(provider, target_url)

    placeholder_idx: int | None = None
    for idx, p in enumerate(profiles):
        if p["provider"] != provider:
            continue
        if provider == "openai":
            cand_url = _normalize_url(p["base_url"] or "https://api.openai.com/v1")
            if cand_url != norm_target:
                continue
        if not p["api_key"].strip() and not (provider == "openai" and is_local_openai_url(target_url)):
            placeholder_idx = idx
            break

    has_ready = any(
        bool(p["api_key"].strip()) or (p["provider"] == "openai" and is_local_openai_url(p["base_url"]))
        for p in profiles
    )
    make_default = is_default or not has_ready

    if make_default:
        for p in profiles:
            p["is_default"] = False

    if placeholder_idx is not None:
        profiles[placeholder_idx]["name"] = display_name
        profiles[placeholder_idx]["base_url"] = target_url
        profiles[placeholder_idx]["api_key"] = clean_key
        profiles[placeholder_idx]["is_default"] = make_default or profiles[placeholder_idx]["is_default"]
    else:
        existing_ids = {p["id"] for p in profiles}
        base_slug = "gemini" if provider == "gemini" else display_name.lower().replace(" ", "-")
        slug = "".join(ch if ch.isalnum() or ch == "-" else "-" for ch in base_slug).strip("-") or "key"
        suffix = len(profiles) + 1
        pid = f"{slug}-{suffix}"
        while pid in existing_ids:
            suffix += 1
            pid = f"{slug}-{suffix}"
        profiles.append(
            _normalize_profile(
                {
                    "id": pid,
                    "name": display_name,
                    "provider": provider,
                    "base_url": target_url,
                    "api_key": clean_key,
                    "is_default": make_default,
                },
                len(profiles),
            )
        )

    current["api_profiles"] = _ensure_single_default(profiles)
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
    "dictionary": "Tra cứu & Bổ sung từ điển (AI)",
}


def resolve_llm_credential_pool(task: str = "") -> tuple[str, list[str], str, str, float]:
    """Resolve provider pool credentials, model, and temperature from Workflow step config."""
    cfg = load_runtime_config()
    profiles = cfg["api_profiles"]
    workflow = cfg["workflow"]
    step = workflow.get(task) if task else None
    if step is None:
        raise ValueError(f"Bước Workflow '{task}' không hợp lệ.")

    task_label = _TASK_LABELS.get(task, task)
    target_provider = step["provider"]
    raw_url = step["base_url"]

    if not target_provider and step["profile_id"]:
        matched = next((p for p in profiles if p["id"] == step["profile_id"]), None)
        if matched is not None:
            target_provider = matched["provider"]
            raw_url = matched["base_url"]

    if not target_provider:
        raise ValueError(
            f"Chưa chọn Provider cho bước '{task_label}' trong Cài đặt hệ thống -> Workflow & Dịch thuật."
        )

    target_url, keys = collect_keys_for_endpoint(profiles, target_provider, raw_url)
    resolved_model = step["model_name"]
    if not resolved_model:
        raise ValueError(
            f"Chưa chọn Model cho bước '{task_label}' trong Cài đặt hệ thống -> Workflow & Dịch thuật."
        )

    if not keys and not (target_provider == "openai" and is_local_openai_url(target_url)):
        provider_label = _endpoint_display_name(target_provider, target_url)
        raise ValueError(
            f"Chưa có API Key hợp lệ cho provider '{provider_label}' trong Cài đặt hệ thống -> API Key."
        )

    try:
        temperature = float(step["temperature"])
    except (TypeError, ValueError):
        temperature = 0.3

    return target_provider, keys, target_url, resolved_model, temperature
