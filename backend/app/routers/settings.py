from pathlib import Path
from fastapi import APIRouter, File, HTTPException, UploadFile

from app.config import DICTS_DIR, ensure_data_dirs, load_runtime_config, save_runtime_config
from app.core.cleaner import decode_text_bytes
from app.core.dictionary import reload_sino_vietnamese_trie
from app.core.llm_client import list_available_models, test_llm_connection
from app.database import get_db
from app.schemas import ApiModelsRequest, ApiTestRequest, SettingsUpdate

router = APIRouter(prefix="/settings", tags=["settings"])


def _mask_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "*" * len(key)
    return f"{key[:4]}...{key[-4:]}"


def _format_profile(profile: dict) -> dict:
    key = str(profile.get("api_key") or "").strip()
    return {
        "id": profile["id"],
        "name": profile["name"],
        "provider": profile["provider"],
        "base_url": profile.get("base_url", ""),
        "has_key": bool(key),
        "key_masked": _mask_key(key),
        "is_default": bool(profile.get("is_default", False)),
    }


def _format_settings(cfg: dict) -> dict:
    dict_files = (
        sorted(
            p.name
            for p in DICTS_DIR.iterdir()
            if p.is_file() and p.suffix.lower() in (".txt", ".csv")
        )
        if DICTS_DIR.exists()
        else []
    )
    profiles = [_format_profile(p) for p in (cfg.get("api_profiles") or [])]
    return {
        "max_concurrency": cfg["max_concurrency"],
        "loaded_dict_files": dict_files,
        "api_profiles": profiles,
        "workflow": cfg["workflow"],
    }


async def _invalidate_sino_vietnamese_cache() -> None:
    async with get_db() as db:
        await db.execute(
            "UPDATE chapters SET content_sino_vietnamese = '' WHERE content_sino_vietnamese != ''"
        )
        await db.commit()


@router.get("")
async def get_settings() -> dict:
    return _format_settings(load_runtime_config())


@router.put("")
async def update_settings(payload: SettingsUpdate) -> dict:
    updates = payload.model_dump(exclude_none=True)
    updated = save_runtime_config(updates)
    return _format_settings(updated)


@router.post("/reload-dicts")
async def reload_dictionaries() -> dict:
    reload_sino_vietnamese_trie()
    await _invalidate_sino_vietnamese_cache()
    return _format_settings(load_runtime_config())


@router.post("/dicts/upload")
async def upload_dictionary(file: UploadFile = File(...)) -> dict:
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
async def delete_dictionary(filename: str) -> dict:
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


def _resolve_target_endpoint(payload: ApiModelsRequest) -> tuple[str, str, str]:
    cfg = load_runtime_config()
    profiles = cfg.get("api_profiles") or []

    matched = None
    if payload.profile_id:
        matched = next((p for p in profiles if p["id"] == payload.profile_id), None)
    elif not payload.provider:
        matched = next((p for p in profiles if p["is_default"]), profiles[0] if profiles else None)

    provider = payload.provider or (matched["provider"] if matched else "gemini")
    base_url = payload.base_url.strip() or (matched.get("base_url", "") if matched else "")
    api_key = payload.api_key.strip() or (str(matched.get("api_key") or "").strip() if matched else "")
    return provider, base_url, api_key


@router.post("/models")
async def fetch_models(payload: ApiModelsRequest) -> dict:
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
async def test_api_connection(payload: ApiTestRequest) -> dict:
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
