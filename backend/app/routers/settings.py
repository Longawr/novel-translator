from pathlib import Path
from typing import Literal, TypedDict
from fastapi import APIRouter, File, HTTPException, UploadFile

from app.config import (
    DICTS_DIR,
    RuntimeApiProfile,
    RuntimeConfig,
    add_api_key_to_pool,
    check_duplicate_api_key,
    collect_keys_for_endpoint,
    ensure_data_dirs,
    is_local_openai_url,
    load_runtime_config,
    save_runtime_config,
)
from app.core.cleaner import decode_text_bytes
from app.core.dictionary import (
    convert_to_sino_vietnamese,
    convert_to_sino_vietnamese_tokens,
    reload_sino_vietnamese_trie,
    suggest_sino_vietnamese_name,
    upsert_hanviet_entries,
)
from app.core.llm_client import list_available_models, test_llm_connection
from app.database import get_db
from app.schemas import (
    ApiKeyVerifyAddRequest,
    ApiModelsRequest,
    ApiTestRequest,
    HanVietConvertRequest,
    HanVietSupplementRequest,
    SettingsUpdate,
    SinoTokenOut,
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


class VerifyAndAddApiKeyResponse(TypedDict):
    ok: bool
    message: str
    models: list[str]
    settings: FormattedSettings | None


class HanVietSupplementResponse(TypedDict):
    saved_count: int
    filename: str
    content_sino_vietnamese: str
    sino_lines: list[list[SinoTokenOut]]
    settings: FormattedSettings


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


@router.post("/hanviet")
async def convert_hanviet_phrase(payload: HanVietConvertRequest) -> dict[str, str]:
    return {"sino_vietnamese": suggest_sino_vietnamese_name(payload.text)}


@router.post("/hanviet/supplement")
async def supplement_hanviet_dictionary(
    payload: HanVietSupplementRequest,
) -> HanVietSupplementResponse:
    ensure_data_dirs()
    pairs = [(entry.source, entry.reading) for entry in payload.entries]
    saved_count = upsert_hanviet_entries(pairs, filename="hanviet_ai.txt")
    if saved_count <= 0:
        raise HTTPException(
            status_code=400,
            detail="Không có mục Hán-Việt hợp lệ để bổ sung.",
        )

    await _invalidate_sino_vietnamese_cache()

    refreshed_sino = ""
    refreshed_lines: list[list[SinoTokenOut]] = []
    source_for_preview = payload.raw_text
    if source_for_preview is None and payload.chapter_id is not None:
        async with get_db() as db:
            cur = await db.execute(
                "SELECT content_raw FROM chapters WHERE id = ?",
                (payload.chapter_id,),
            )
            row = await cur.fetchone()
        if row is not None and row["content_raw"]:
            source_for_preview = str(row["content_raw"])

    if source_for_preview:
        refreshed_sino = convert_to_sino_vietnamese(source_for_preview)
        refreshed_lines = convert_to_sino_vietnamese_tokens(source_for_preview)

    return {
        "saved_count": saved_count,
        "filename": "hanviet_ai.txt",
        "content_sino_vietnamese": refreshed_sino,
        "sino_lines": refreshed_lines,
        "settings": _format_settings(load_runtime_config()),
    }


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


def _resolve_target_keys(
    payload: ApiModelsRequest,
) -> tuple[Literal["gemini", "openai"], str, list[str]]:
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

    provider: Literal["gemini", "openai"] = payload.provider or (
        matched["provider"] if matched else "gemini"
    )
    raw_url = payload.base_url.strip() or (matched["base_url"] if matched else "")
    explicit_key = payload.api_key.strip()
    if explicit_key:
        resolved_url = "" if provider == "gemini" else (raw_url or "https://api.openai.com/v1")
        return provider, resolved_url, [explicit_key]

    if matched is not None and payload.profile_id:
        key = matched["api_key"].strip()
        resolved_url = "" if provider == "gemini" else (raw_url or "https://api.openai.com/v1")
        return provider, resolved_url, [key] if key else []

    resolved_url, pool_keys = collect_keys_for_endpoint(profiles, provider, raw_url)
    return provider, resolved_url, pool_keys


@router.post("/models")
async def fetch_models(payload: ApiModelsRequest) -> dict[str, list[str]]:
    provider, base_url, candidate_keys = _resolve_target_keys(payload)
    keys_to_try = candidate_keys or [""]
    last_exc: Exception | None = None
    for api_key in keys_to_try:
        try:
            models = await list_available_models(
                provider=provider,
                api_key=api_key,
                base_url=base_url,
            )
            return {"models": models}
        except Exception as exc:
            last_exc = exc
    raise HTTPException(status_code=400, detail=f"Không thể tải danh sách model: {last_exc}") from last_exc


@router.post("/test")
async def test_api_connection(payload: ApiTestRequest) -> dict[str, str | bool]:
    provider, base_url, candidate_keys = _resolve_target_keys(payload)
    model_name = (payload.model_name or "").strip()
    keys_to_try = candidate_keys or [""]
    last_exc: Exception | None = None
    for api_key in keys_to_try:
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
            last_exc = exc
    return {"ok": False, "message": f"Kết nối thất bại: {last_exc}"}


@router.post("/api-keys/verify-and-add")
async def verify_and_add_api_key(payload: ApiKeyVerifyAddRequest) -> VerifyAndAddApiKeyResponse:
    provider = payload.provider
    effective_url = "" if provider == "gemini" else payload.base_url.strip()
    if provider == "openai" and not effective_url:
        return {
            "ok": False,
            "message": "Vui lòng nhập Base URL cho provider OpenAI-compatible.",
            "models": [],
            "settings": None,
        }

    clean_key = payload.api_key.strip()
    is_local = provider == "openai" and is_local_openai_url(effective_url)
    if not is_local and not clean_key:
        return {
            "ok": False,
            "message": "Vui lòng nhập API Key.",
            "models": [],
            "settings": None,
        }

    dup_err = check_duplicate_api_key(provider, effective_url, clean_key)
    if dup_err:
        return {
            "ok": False,
            "message": dup_err,
            "models": [],
            "settings": None,
        }

    try:
        models = await list_available_models(
            provider=provider,
            api_key=clean_key,
            base_url=effective_url,
        )
    except Exception as exc:
        return {
            "ok": False,
            "message": f"Key không phù hợp hoặc không kết nối được với provider: {exc}",
            "models": [],
            "settings": None,
        }

    updated = add_api_key_to_pool(
        provider=provider,
        base_url=effective_url,
        api_key=clean_key,
        name=payload.name,
        is_default=payload.is_default,
    )
    return {
        "ok": True,
        "message": f"Key hợp lệ (tìm thấy {len(models)} model). Đã tự động thêm vào pool.",
        "models": models,
        "settings": _format_settings(updated),
    }
