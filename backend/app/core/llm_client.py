import asyncio
import itertools
import json
import re
from dataclasses import dataclass, field
from typing import Any

from google import genai
from google.genai import types
from openai import AsyncOpenAI

from app.config import resolve_llm_credential_pool

_KEY_RR_COUNTER = itertools.count()


@dataclass
class TranslatedChunkResult:
    translated_title: str = ""
    translated_text: str = ""
    summary: str = ""
    new_entities: list[dict[str, str]] = field(default_factory=list)


@dataclass
class StoryBibleResult:
    style_prompt: str = ""
    entities: list[dict[str, str]] = field(default_factory=list)


def _build_system_prompt(style_prompt: str) -> str:
    style_block = (
        f"\n### Hướng dẫn văn phong bộ truyện:\n{style_prompt.strip()}\n"
        if style_prompt.strip()
        else ""
    )
    return (
        "Bạn là biên dịch viên tiểu thuyết Trung - Việt.\n"
        "Quy tắc bắt buộc:\n"
        "1. Dịch đầy đủ, sát nghĩa nguyên văn bằng tiếng Việt, tuyệt đối không bỏ sót câu hay để sót chữ Hán.\n"
        "2. Tuân thủ nghiêm ngặt Bảng thuật ngữ (Glossary) được cung cấp. Không tự ý đổi tên riêng đã khóa.\n"
        "3. Giữ văn phong và thuật ngữ tự nhiên, nhất quán theo Hướng dẫn văn phong, Ghi chú thực thể và Đoạn văn liền trước.\n"
        "4. Giữ nguyên cấu trúc đoạn văn (xuống dòng) như bản gốc.\n"
        "5. Chỉ trả về một JSON object hợp lệ gồm các khóa:\n"
        '- "translated_title" (string)\n'
        '- "translated_text" (string)\n'
        '- "summary" (string: tóm tắt diễn biến trong 2-3 câu)\n'
        '- "new_entities" (mảng {"source": "...", "target": "...", "category": "character|location|skill|realm|item", "aliases": "<tên gọi khác/viết tắt tiếng Trung cách nhau dấu phẩy nếu có>", "note": "<vai trò/giới tính/mô tả ngắn nếu có>"}).'
        f"{style_block}"
    )


def _build_user_prompt(
    raw_chunk: str,
    title_raw: str,
    previous_summary: str,
    previous_tail: str,
    matched_glossary: list[dict[str, Any]],
) -> str:
    parts: list[str] = []
    if previous_summary.strip():
        parts.append(f"### Tóm tắt ngữ cảnh các đoạn/chương trước:\n{previous_summary.strip()}")

    if matched_glossary:
        lines = []
        for item in matched_glossary:
            meta_parts = [item["category"]]
            if item.get("note"):
                meta_parts.append(item["note"])
            alias_text = f" | tên khác/tắt: {item['aliases']}" if item.get("aliases") else ""
            lines.append(
                f"- {item['source_term']} -> {item['target_term']} [{', '.join(meta_parts)}]{alias_text}"
            )
        parts.append("### Bảng thuật ngữ & nhân vật (Glossary):\n" + "\n".join(lines))

    if previous_tail.strip():
        parts.append(
            "### Đoạn văn liền trước (tham khảo mạch văn và giọng điệu, KHÔNG dịch lại phần này):\n"
            + previous_tail.strip()
        )

    if title_raw.strip():
        parts.append(f"### Tiêu đề cần dịch:\n{title_raw.strip()}")

    parts.append(f"### Nội dung tiếng Trung cần dịch:\n{raw_chunk}")
    return "\n\n".join(parts)


def _extract_json_dict(raw_output: str) -> dict[str, Any]:
    cleaned = raw_output.strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*\})\s*```", cleaned, re.DOTALL)
    if fence_match:
        cleaned = fence_match.group(1)
    else:
        brace_match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if brace_match:
            cleaned = brace_match.group(0)
    return json.loads(cleaned)


def _parse_translation_response(raw_output: str) -> TranslatedChunkResult:
    """Parse structured JSON translation response."""
    data = _extract_json_dict(raw_output)
    entities = data.get("new_entities") or []
    valid_entities = [
        {
            "source": str(e["source"]).strip(),
            "target": str(e["target"]).strip(),
            "category": str(e.get("category", "character")).strip(),
            "aliases": str(e.get("aliases", "")).strip(),
            "note": str(e.get("note", "")).strip(),
        }
        for e in entities
        if isinstance(e, dict) and e.get("source") and e.get("target")
    ]
    return TranslatedChunkResult(
        translated_title=str(data.get("translated_title", "")).strip(),
        translated_text=str(data.get("translated_text", "")).strip(),
        summary=str(data.get("summary", "")).strip(),
        new_entities=valid_entities,
    )


def _translation_gemini_schema() -> types.Schema:
    return types.Schema(
        type=types.Type.OBJECT,
        properties={
            "translated_title": types.Schema(type=types.Type.STRING),
            "translated_text": types.Schema(type=types.Type.STRING),
            "summary": types.Schema(type=types.Type.STRING),
            "new_entities": types.Schema(
                type=types.Type.ARRAY,
                items=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "source": types.Schema(type=types.Type.STRING),
                        "target": types.Schema(type=types.Type.STRING),
                        "category": types.Schema(type=types.Type.STRING),
                        "aliases": types.Schema(type=types.Type.STRING),
                        "note": types.Schema(type=types.Type.STRING),
                    },
                    required=["source", "target", "category"],
                ),
            ),
        },
        required=["translated_text", "summary", "new_entities"],
    )


async def _call_gemini_raw(
    api_key: str,
    model_name: str,
    system_prompt: str,
    user_prompt: str,
    response_schema: types.Schema | None = None,
    temperature: float = 0.3,
) -> str:
    if not api_key:
        raise ValueError("Chưa cấu hình GEMINI_API_KEY trong Settings hoặc file .env.")

    client = genai.Client(api_key=api_key)

    def _sync_call() -> str:
        resp = client.models.generate_content(
            model=model_name,
            contents=user_prompt,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                response_mime_type="application/json",
                response_schema=response_schema,
                temperature=temperature,
            ),
        )
        return resp.text or ""

    return await asyncio.to_thread(_sync_call)


def _effective_openai_key(api_key: str, base_url: str) -> str:
    # Local servers like Ollama accept any non-empty placeholder key
    lowered = base_url.lower()
    if api_key:
        return api_key
    if "localhost" in lowered or "127.0.0.1" in lowered:
        return "ollama"
    return ""


async def _call_openai_raw(
    api_key: str,
    base_url: str,
    model_name: str,
    system_prompt: str,
    user_prompt: str,
    temperature: float = 0.3,
) -> str:
    effective_key = _effective_openai_key(api_key, base_url)
    if not effective_key:
        raise ValueError("Chưa cấu hình OPENAI_API_KEY trong Settings hoặc file .env.")

    client = AsyncOpenAI(api_key=effective_key, base_url=base_url)
    kwargs: dict[str, Any] = {
        "model": model_name,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": temperature,
    }
    try:
        resp = await client.chat.completions.create(
            **kwargs,
            response_format={"type": "json_object"},
        )
    except Exception:
        resp = await client.chat.completions.create(**kwargs)

    return resp.choices[0].message.content or ""


async def _invoke_json_with_retry(
    *,
    task: str,
    system_prompt: str,
    user_prompt: str,
    gemini_schema: types.Schema | None = None,
    max_retries: int = 3,
) -> str:
    """Dispatch JSON request across all configured API keys with failover and backoff."""
    resolved_provider, api_keys, base_url, resolved_model, temperature = resolve_llm_credential_pool(
        task=task
    )

    if resolved_provider == "gemini" and not api_keys:
        raise ValueError("Chưa cấu hình GEMINI_API_KEY trong Settings hoặc file .env.")
    if resolved_provider == "openai" and not api_keys:
        local_placeholder = _effective_openai_key("", base_url)
        if not local_placeholder:
            raise ValueError("Chưa cấu hình OPENAI_API_KEY trong Settings hoặc file .env.")
        api_keys = [local_placeholder]

    start = next(_KEY_RR_COUNTER) % len(api_keys)
    ordered_keys = api_keys[start:] + api_keys[:start]

    last_err: Exception | None = None
    for attempt in range(max_retries):
        for key in ordered_keys:
            try:
                if resolved_provider == "gemini":
                    return await _call_gemini_raw(
                        api_key=key,
                        model_name=resolved_model,
                        system_prompt=system_prompt,
                        user_prompt=user_prompt,
                        response_schema=gemini_schema,
                        temperature=temperature,
                    )
                return await _call_openai_raw(
                    api_key=key,
                    base_url=base_url,
                    model_name=resolved_model,
                    system_prompt=system_prompt,
                    user_prompt=user_prompt,
                    temperature=temperature,
                )
            except ValueError:
                raise
            except Exception as exc:
                last_err = exc
        if attempt < max_retries - 1:
            await asyncio.sleep(2 ** attempt)

    raise RuntimeError(f"Gọi LLM thất bại sau {max_retries} lần thử: {last_err}")


async def analyze_story_bible(
    *,
    sample_text: str,
) -> StoryBibleResult:
    """Analyze opening chapters to extract style_prompt and seed glossary entities."""
    system_prompt = (
        "Bạn là chuyên gia phân tích văn học mạng Trung Quốc để lập hồ sơ dịch thuật sang tiếng Việt.\n"
        "Hãy đọc các chương mẫu và trả về một JSON object gồm:\n"
        '1. "style_prompt" (string): tóm tắt ngắn gọn (4-6 dòng) về bối cảnh truyện, sắc thái văn phong và mức độ giữ Hán-Việt cho thuật ngữ.\n'
        '2. "entities" (mảng {"source": "<chữ Hán>", "target": "<tên tiếng Việt>", "category": "character|location|skill|realm|item", "aliases": "<tên gọi khác/viết tắt tiếng Trung cách nhau dấu phẩy nếu có>", "note": "<vai trò, giới tính hoặc mô tả ngắn nếu có>"}): '
        "danh sách tên riêng/thuật ngữ quan trọng xuất hiện trong mẫu."
    )
    schema = types.Schema(
        type=types.Type.OBJECT,
        properties={
            "style_prompt": types.Schema(type=types.Type.STRING),
            "entities": types.Schema(
                type=types.Type.ARRAY,
                items=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "source": types.Schema(type=types.Type.STRING),
                        "target": types.Schema(type=types.Type.STRING),
                        "category": types.Schema(type=types.Type.STRING),
                        "aliases": types.Schema(type=types.Type.STRING),
                        "note": types.Schema(type=types.Type.STRING),
                    },
                    required=["source", "target", "category"],
                ),
            ),
        },
        required=["style_prompt", "entities"],
    )
    raw = await _invoke_json_with_retry(
        task="bootstrap",
        system_prompt=system_prompt,
        user_prompt=f"### Nội dung các chương mẫu:\n{sample_text[:9000]}",
        gemini_schema=schema,
        max_retries=2,
    )
    data = _extract_json_dict(raw)
    entities = [
        {
            "source": str(e["source"]).strip(),
            "target": str(e["target"]).strip(),
            "category": str(e.get("category", "character")).strip(),
            "aliases": str(e.get("aliases", "")).strip(),
            "note": str(e.get("note", "")).strip(),
        }
        for e in (data.get("entities") or [])
        if isinstance(e, dict) and e.get("source") and e.get("target")
    ]
    return StoryBibleResult(
        style_prompt=str(data.get("style_prompt", "")).strip(),
        entities=entities,
    )


async def translate_chunk_with_retry(
    *,
    style_prompt: str,
    raw_chunk: str,
    title_raw: str,
    previous_summary: str,
    previous_tail: str,
    matched_glossary: list[dict[str, Any]],
    max_retries: int = 3,
) -> TranslatedChunkResult:
    """Translate a single text chunk with Two-Tier memory and exponential backoff retry."""
    system_prompt = _build_system_prompt(style_prompt)
    user_prompt = _build_user_prompt(
        raw_chunk=raw_chunk,
        title_raw=title_raw,
        previous_summary=previous_summary,
        previous_tail=previous_tail,
        matched_glossary=matched_glossary,
    )
    raw = await _invoke_json_with_retry(
        task="translate",
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        gemini_schema=_translation_gemini_schema(),
        max_retries=max_retries,
    )
    return _parse_translation_response(raw)


async def repair_hanzi_segments(
    *,
    segments_block: str,
    matched_glossary: list[dict[str, Any]],
) -> str:
    """Pass 2: repair leftover Chinese characters inside translated lines."""
    glossary_lines = "\n".join(
        f"- {item['source_term']} -> {item['target_term']}" for item in matched_glossary
    )
    system_prompt = (
        "Bạn là biên tập viên hiệu đính bản dịch tiểu thuyết Trung - Việt.\n"
        "Nhiệm vụ: Các đoạn văn dưới đây đã dịch sang tiếng Việt nhưng vẫn còn sót chữ Hán. "
        "Hãy dịch nốt toàn bộ chữ Hán còn sót sang tiếng Việt tự nhiên, tuân thủ Glossary, "
        "giữ nguyên phần tiếng Việt đã đúng và giữ nguyên dấu phân cách '---' giữa các đoạn.\n"
        'Chỉ trả về JSON: {"translated_title": "", "translated_text": "<văn bản đã sửa sạch chữ Hán>", "summary": "", "new_entities": []}.'
    )
    user_prompt = (
        (f"### Bảng thuật ngữ (Glossary):\n{glossary_lines}\n\n" if glossary_lines else "")
        + f"### Các đoạn cần dịch nốt chữ Hán:\n{segments_block}"
    )
    raw = await _invoke_json_with_retry(
        task="repair",
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        gemini_schema=_translation_gemini_schema(),
        max_retries=2,
    )
    return _parse_translation_response(raw).translated_text


async def polish_chapter_consistency(
    *,
    style_prompt: str,
    translated_text: str,
    matched_glossary: list[dict[str, Any]],
) -> str:
    """Pass 3 (optional): smooth cross-chunk tone and term consistency across a full chapter."""
    glossary_lines = "\n".join(
        f"- {item['source_term']} -> {item['target_term']}"
        for item in matched_glossary
        if item.get("is_verified", True)
    )
    system_prompt = (
        "Bạn là biên tập viên hoàn thiện bản dịch tiểu thuyết Trung - Việt.\n"
        + (f"Hướng dẫn văn phong:\n{style_prompt.strip()}\n" if style_prompt.strip() else "")
        + "Nhiệm vụ: Rà soát toàn bộ chương đã ghép dưới đây để đồng nhất văn phong và tên gọi giữa đầu và cuối chương, "
        "đảm bảo dùng đúng tên đã khóa trong Glossary, KHÔNG lược bỏ nội dung và giữ nguyên cấu trúc xuống dòng.\n"
        'Chỉ trả về JSON: {"translated_title": "", "translated_text": "<bản dịch đã rà soát>", "summary": "", "new_entities": []}.'
    )
    user_prompt = (
        (f"### Tên riêng đã khóa:\n{glossary_lines}\n\n" if glossary_lines else "")
        + f"### Toàn văn chương cần rà soát:\n{translated_text}"
    )
    raw = await _invoke_json_with_retry(
        task="polish",
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        gemini_schema=_translation_gemini_schema(),
        max_retries=2,
    )
    polished = _parse_translation_response(raw).translated_text
    return polished or translated_text


_GEMINI_EXCLUDE_PARTS = (
    "image",
    "tts",
    "audio",
    "live",
    "robotics",
    "computer-use",
    "embedding",
    "veo",
    "imagen",
    "-exp",
    "customtools",
)
_OPENAI_EXCLUDE_PARTS = (
    "whisper",
    "tts",
    "dall-e",
    "embedding",
    "moderation",
    "sora",
    "realtime",
    "audio",
    "transcribe",
    "image",
    "babbage",
    "davinci",
    "instruct",
    "search",
)


def _filter_gemini_models(raw_names: list[str]) -> list[str]:
    candidates: list[str] = []
    for name in set(raw_names):
        lower = name.lower()
        if not lower.startswith("gemini-"):
            continue
        if lower.startswith(("gemini-1.", "gemini-2.0-")):
            continue
        if any(part in lower for part in _GEMINI_EXCLUDE_PARTS):
            continue
        candidates.append(name)

    has_v3 = any(n.lower().startswith(("gemini-3.", "gemini-3-")) for n in candidates)
    if has_v3:
        candidates = [n for n in candidates if not n.lower().startswith("gemini-2.5-")]

    return sorted(candidates, reverse=True)


def _filter_openai_models(raw_names: list[str], base_url: str) -> list[str]:
    lower_url = base_url.lower()
    is_local = "localhost" in lower_url or "127.0.0.1" in lower_url
    is_official_openai = "openai.com" in lower_url

    filtered: list[str] = []
    for name in set(raw_names):
        lower = name.lower()
        if is_local:
            if "embed" in lower:
                continue
            filtered.append(name)
            continue
        if is_official_openai and any(part in lower for part in _OPENAI_EXCLUDE_PARTS):
            continue
        filtered.append(name)
    return sorted(filtered)


async def list_available_models(
    *,
    provider: str,
    api_key: str,
    base_url: str,
) -> list[str]:
    """Fetch active text/chat model IDs from Gemini or an OpenAI-compatible endpoint."""
    if provider == "gemini":
        if not api_key:
            raise ValueError("Vui lòng nhập Gemini API Key.")
        client = genai.Client(api_key=api_key)

        def _sync_list() -> list[str]:
            names: list[str] = []
            for m in client.models.list():
                actions = m.supported_actions or []
                if actions and "generateContent" not in actions:
                    continue
                raw_name = (m.name or "").strip()
                if raw_name.startswith("models/"):
                    raw_name = raw_name[len("models/") :]
                if raw_name:
                    names.append(raw_name)
            return _filter_gemini_models(names)

        return await asyncio.to_thread(_sync_list)

    effective_url = (base_url or "https://api.openai.com/v1").strip()
    effective_key = _effective_openai_key(api_key, effective_url)
    if not effective_key:
        raise ValueError("Vui lòng nhập API Key.")

    client = AsyncOpenAI(api_key=effective_key, base_url=effective_url, timeout=15.0)
    page = await client.models.list()
    data = getattr(page, "data", None) or []
    raw_ids = [m.id for m in data if getattr(m, "id", None)]
    return _filter_openai_models(raw_ids, effective_url)


async def test_llm_connection(
    *,
    provider: str,
    api_key: str,
    base_url: str,
    model_name: str,
) -> str:
    """Send a minimal completion request to verify API credentials and model."""
    target_model = model_name.strip()
    if not target_model:
        raise ValueError("Vui lòng nhập hoặc chọn tên Model.")

    if provider == "gemini":
        if not api_key:
            raise ValueError("Vui lòng nhập Gemini API Key.")
        client = genai.Client(api_key=api_key)

        def _sync_ping() -> str:
            resp = client.models.generate_content(
                model=target_model,
                contents="Reply with OK",
                config=types.GenerateContentConfig(max_output_tokens=16, temperature=0),
            )
            return (resp.text or "OK").strip()

        return await asyncio.to_thread(_sync_ping)

    effective_url = (base_url or "https://api.openai.com/v1").strip()
    effective_key = _effective_openai_key(api_key, effective_url)
    if not effective_key:
        raise ValueError("Vui lòng nhập API Key.")

    client = AsyncOpenAI(api_key=effective_key, base_url=effective_url, timeout=15.0)
    resp = await client.chat.completions.create(
        model=target_model,
        messages=[{"role": "user", "content": "Reply with OK"}],
        max_tokens=16,
        temperature=0,
    )
    return (resp.choices[0].message.content or "OK").strip()
