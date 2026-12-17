from pathlib import Path
from typing import Literal, TypedDict
from fastapi import APIRouter, File, HTTPException, UploadFile

from app.config import (
    DICTS_DIR,
    RuntimeApiProfile,
    RuntimeConfig,
    ensure_data_dirs,
    load_runtime_config,
    save_runtime_config,
)
from app.core.cleaner import decode_text_bytes
from app.core.dictionary import reload_sino_vietnamese_trie
from app.core.llm_client import list_available_models, test_llm_connection
from app.database import get_db
from app.schemas import (
    ApiModelsRequest,
    ApiTestRequest,
    SettingsUpdate,
    WorkflowConfig,
)

router = APIRouter(prefix="/settings", tags=["settings"])


class FormattedProfile(TypedDict):
    id: str
    name: str
    provider: Literal["gemini", "openai"]
    base_url: str
    has_key: bool
    key_masked: str
    is_default: bool


class FormattedSettings(TypedDict):
    max_concurrency: int
    loaded_dict_files: list[str]
    api_profiles: list[FormattedProfile]
    workflow: WorkflowConfig


def _mask_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "*" * len(key)
    return f"{key[:4]}...{key[-4:]}"


def _format_profile(profile: RuntimeApiProfile) -> FormattedProfile:
    key = profile["api_key"].strip()
    return {
        "id": profile["id"],
        "name": profile["name"],
        "provider": profile["provider"],
        "base_url": profile["base_url"],
        "has_key": bool(key),
        "key_masked": _mask_key(key),
        "is_default": profile["is_default"],
    }


def _format_settings(cfg: RuntimeConfig) -> FormattedSettings:
    dict_files = (
        sorted(
            p.name
            for p in DICTS_DIR.iterdir()
            if p.is_file() and p.suffix.lower() in (".txt", ".csv")
        )
        if DICTS_DIR.exists()
        else []
    )
    profiles = [_format_profile(profile) for profile in cfg["api_profiles"]]
    return {
        "max_concurrency": int(cfg["max_concurrency"]),
        "loaded_dict_files": dict_files,
        "api_profiles": profiles,
        "workflow": WorkflowConfig.model_validate(cfg["workflow"]),
    }


async def _invalidate_sino_vietnamese_cache() -> None:
    async with get_db() as db:
        await db.execute(
            "UPDATE chapters SET content_sino_vietnamese = '' WHERE content_sino_vietnamese != ''"
        )
        await db.commit()


@router.get("")
async def get_settings() -> FormattedSettings:
    return _format_settings(load_runtime_config())


@router.put("")
async def update_settings(payload: SettingsUpdate) -> FormattedSettings:
    updates: dict[str, object] = payload.model_dump(exclude_none=True)
    updated = save_runtime_config(updates)
    return _format_settings(updated)


@router.post("/reload-dicts")
async def reload_dictionaries() -> FormattedSettings:
    reload_sino_vietnamese_trie()
    await _invalidate_sino_vietnamese_cache()
    return _format_settings(load_runtime_config())


@router.post("/dicts/upload")
async def upload_dictionary(file: UploadFile = File(...)) -> FormattedSettings:
    safe_name = Path(file.filename or "").name.strip()
    if not safe_name or Path(safe_name).suffix.lower() not in (".txt", ".csv"):
        raise HTTPException(status_code=400, detail="Chỉ hỗ trợ file từ điển định dạng .txt hoặc .csv.")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="File từ điển rỗng.")

    text = decode_text_bytes(raw_bytes)
    ensure_data_dirs()
    (DICTS_DIR / safe_name).write_text(text, encoding="utf-8")
    reload_sino_vietnamese_trie()
    await _invalidate_sino_vietnamese_cache()
    return _format_settings(load_runtime_config())


@router.delete("/dicts/{filename}")
async def delete_dictionary(filename: str) -> FormattedSettings:
    safe_name = Path(filename).name
    if safe_name != filename or Path(safe_name).suffix.lower() not in (".txt", ".csv"):
        raise HTTPException(status_code=400, detail="Tên file không hợp lệ.")
    target = DICTS_DIR / safe_name
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy file từ điển.")
    target.unlink()
    reload_sino_vietnamese_trie()
    await _invalidate_sino_vietnamese_cache()
    return _format_settings(load_runtime_config())


def _resolve_target_endpoint(
    payload: ApiModelsRequest,
) -> tuple[Literal["gemini", "openai"], str, str]:
    cfg = load_runtime_config()
    profiles = cfg["api_profiles"]

    matched: RuntimeApiProfile | None = None
    if payload.profile_id:
        matched = next(
            (profile for profile in profiles if profile["id"] == payload.profile_id),
            None,
        )
    elif not payload.provider:
        matched = next(
            (profile for profile in profiles if profile["is_default"]),
            profiles[0] if profiles else None,
        )

    provider = payload.provider or (matched["provider"] if matched else "gemini")
    base_url = payload.base_url.strip() or (matched["base_url"] if matched else "")
    api_key = payload.api_key.strip() or (matched["api_key"].strip() if matched else "")
    return provider, base_url, api_key


@router.post("/models")
async def fetch_models(payload: ApiModelsRequest) -> dict[str, list[str]]:
    provider, base_url, api_key = _resolve_target_endpoint(payload)
    try:
        models = await list_available_models(
            provider=provider,
            api_key=api_key,
            base_url=base_url,
        )
        return {"models": models}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Không thể tải danh sách model: {exc}") from exc


@router.post("/test")
async def test_api_connection(payload: ApiTestRequest) -> dict[str, str | bool]:
    provider, base_url, api_key = _resolve_target_endpoint(payload)
    model_name = (payload.model_name or "").strip()
    try:
        if model_name:
            await test_llm_connection(
                provider=provider,
                api_key=api_key,
                base_url=base_url,
                model_name=model_name,
            )
            return {"ok": True, "message": f"Kết nối thành công ({model_name})."}

        models = await list_available_models(
            provider=provider,
            api_key=api_key,
            base_url=base_url,
        )
        return {"ok": True, "message": f"Key hợp lệ (tìm thấy {len(models)} model)."}
    except Exception as exc:
        return {"ok": False, "message": f"Kết nối thất bại: {exc}"}
