from __future__ import annotations

import asyncio
import json
import re
import urllib.error
import urllib.request
from collections.abc import Sequence
from typing import Literal

from pydantic import BaseModel, Field

from app.config import load_runtime_config, resolve_llm_credential_pool
from app.core.dictionary import convert_to_sino_vietnamese, find_missing_hanzi
from app.schemas import (
    ChapterSourceLookupResponse,
    ChapterTermSuggestResponse,
    MissingHanziSuggestion,
)

_FENCE_JSON_RE = re.compile(r"```(?:json)?\s*(\{.*\})\s*```", re.DOTALL)
_BRACE_JSON_RE = re.compile(r"\{.*\}", re.DOTALL)
_WorkflowTask = Literal["bootstrap", "translate", "repair", "polish", "dictionary"]
_VALID_CATEGORIES = frozenset({"character", "location", "skill", "realm", "item"})


class _LookupPayload(BaseModel):
    source_phrase: str = ""
    source_sentence: str = ""
    note: str = ""


class _MissingReadingItem(BaseModel):
    char: str = ""
    sino_vietnamese: str = ""


def _empty_missing_readings() -> list[_MissingReadingItem]:
    return []


class _TermSuggestPayload(BaseModel):
    target_term: str = ""
    category: str = "character"
    aliases: str = ""
    note: str = ""
    sino_vietnamese: str = ""
    missing_readings: list[_MissingReadingItem] = Field(
        default_factory=_empty_missing_readings
    )


class _OpenAIChoiceMessage(BaseModel):
    content: str | None = ""


class _OpenAIChoice(BaseModel):
    message: _OpenAIChoiceMessage


class _OpenAIChatResponse(BaseModel):
    choices: list[_OpenAIChoice]


class _GeminiPart(BaseModel):
    text: str = ""


class _GeminiContent(BaseModel):
    parts: list[_GeminiPart]


class _GeminiCandidate(BaseModel):
    content: _GeminiContent


class _GeminiResponse(BaseModel):
    candidates: list[_GeminiCandidate]


def _extract_json_block(raw_output: str) -> str:
    cleaned = raw_output.strip()
    fence_match = _FENCE_JSON_RE.search(cleaned)
    if fence_match:
        return fence_match.group(1)
    brace_match = _BRACE_JSON_RE.search(cleaned)
    if brace_match:
        return brace_match.group(0)
    return cleaned


def _post_json(
    url: str,
    headers: dict[str, str],
    payload: dict[str, object],
    timeout: float = 20.0,
) -> str:
    if not url.startswith(("http://", "https://")):
        raise ValueError(f"URL endpoint không hợp lệ: {url}")
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json", **headers},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw_bytes: bytes = resp.read()
    return raw_bytes.decode("utf-8", errors="replace")


def _effective_openai_key(api_key: str, base_url: str) -> str:
    if api_key:
        return api_key
    lowered = base_url.lower()
    if "localhost" in lowered or "127.0.0.1" in lowered:
        return "ollama"
    return ""


async def _call_gemini_lookup(
    *,
    api_key: str,
    model_name: str,
    system_prompt: str,
    user_prompt: str,
    temperature: float = 0.1,
) -> str:
    if not api_key:
        raise ValueError("Chưa cấu hình Gemini API Key.")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
    payload: dict[str, object] = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {
            "temperature": temperature,
            "responseMimeType": "application/json",
        },
    }
    raw = await asyncio.to_thread(
        _post_json,
        url,
        {"x-goog-api-key": api_key},
        payload,
    )
    parsed = _GeminiResponse.model_validate_json(raw)
    if not parsed.candidates:
        return ""
    return "".join(part.text for part in parsed.candidates[0].content.parts).strip()


async def _call_openai_lookup(
    *,
    api_key: str,
    base_url: str,
    model_name: str,
    system_prompt: str,
    user_prompt: str,
    temperature: float = 0.1,
) -> str:
    effective_key = _effective_openai_key(api_key, base_url)
    if not effective_key:
        raise ValueError("Chưa cấu hình OpenAI-compatible API Key.")
    url = f"{base_url.rstrip('/')}/chat/completions"
    base_payload: dict[str, object] = {
        "model": model_name,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": temperature,
    }
    headers = {"Authorization": f"Bearer {effective_key}"}
    try:
        raw = await asyncio.to_thread(
            _post_json,
            url,
            headers,
            {**base_payload, "response_format": {"type": "json_object"}},
        )
    except urllib.error.HTTPError as exc:
        if exc.code not in (400, 422):
            raise
        raw = await asyncio.to_thread(_post_json, url, headers, base_payload)
    parsed = _OpenAIChatResponse.model_validate_json(raw)
    if not parsed.choices:
        return ""
    return (parsed.choices[0].message.content or "").strip()


def _resolve_task_pool(
    preferred_tasks: tuple[_WorkflowTask, ...],
) -> tuple[str, list[str], str, str, float]:
    cfg = load_runtime_config()
    last_err: ValueError | None = None
    for task in preferred_tasks:
        step = cfg["workflow"].get(task)
        if step is None:
            continue
        if task != "translate" and not step["enabled"]:
            continue
        try:
            return resolve_llm_credential_pool(task)
        except ValueError as exc:
            last_err = exc
    if "translate" not in preferred_tasks:
        return resolve_llm_credential_pool("translate")
    if last_err is not None:
        raise last_err
    return resolve_llm_credential_pool("translate")


async def _invoke_json_llm(
    *,
    system_prompt: str,
    user_prompt: str,
    preferred_tasks: tuple[_WorkflowTask, ...],
    missing_key_message: str,
    failure_prefix: str,
) -> str:
    provider, api_keys, base_url, model_name, temperature = _resolve_task_pool(
        preferred_tasks
    )
    keys_to_try = (
        api_keys
        or ([_effective_openai_key("", base_url)] if provider == "openai" else [])
    )
    keys_to_try = [k for k in keys_to_try if k]
    if not keys_to_try:
        raise ValueError(missing_key_message)

    last_err: Exception | None = None
    raw_output: str | None = None
    for attempt in range(2):
        for key in keys_to_try:
            try:
                if provider == "gemini":
                    raw_output = await _call_gemini_lookup(
                        api_key=key,
                        model_name=model_name,
                        system_prompt=system_prompt,
                        user_prompt=user_prompt,
                        temperature=temperature,
                    )
                else:
                    raw_output = await _call_openai_lookup(
                        api_key=key,
                        base_url=base_url,
                        model_name=model_name,
                        system_prompt=system_prompt,
                        user_prompt=user_prompt,
                        temperature=temperature,
                    )
                break
            except ValueError:
                raise
            except Exception as exc:
                last_err = exc
        if raw_output is not None:
            break
        if attempt == 0:
            await asyncio.sleep(0.5)

    if raw_output is None:
        raise RuntimeError(f"{failure_prefix}: {last_err}")
    return _extract_json_block(raw_output)


async def lookup_source_segment(
    *,
    selected_text: str,
    trans_paragraph: str,
    raw_context: str,
) -> ChapterSourceLookupResponse:
    """Locate the exact original Chinese word, phrase, or sentence matching a translated selection."""
    clean_selected = selected_text.strip()
    clean_raw = raw_context.strip()
    if not clean_selected:
        raise ValueError("Vui lòng chọn từ, cụm từ hoặc câu tiếng Việt cần tra gốc.")
    if not clean_raw:
        raise ValueError("Chương chưa có nội dung tiếng Trung gốc.")

    system_prompt = (
        "Bạn là trợ lý đối chiếu bản dịch tiểu thuyết Trung - Việt.\n"
        "Dựa vào đoạn tiếng Trung gốc và đoạn bản dịch tiếng Việt, hãy xác định ĐÚNG từ, cụm từ hoặc câu tiếng Trung gốc tương ứng với phần tiếng Việt được người dùng chọn.\n"
        "Quy tắc:\n"
        "1. 'source_phrase' phải trích nguyên văn chính xác từ đoạn tiếng Trung gốc (không sửa chữ, không tự bịa).\n"
        "2. 'source_sentence' là câu tiếng Trung đầy đủ trong đoạn gốc chứa 'source_phrase'.\n"
        "3. 'note' giải thích ngắn 1 câu tiếng Việt về nghĩa gốc hoặc sắc thái nếu hữu ích (nếu không cần thì để chuỗi rỗng).\n"
        "Chỉ trả về một JSON object hợp lệ gồm đúng 3 khóa: source_phrase, source_sentence, note."
    )
    user_parts = [f"### Đoạn tiếng Trung gốc:\n{clean_raw[:4500]}"]
    if trans_paragraph.strip():
        user_parts.append(
            f"### Đoạn bản dịch tiếng Việt chứa phần đang chọn:\n{trans_paragraph.strip()[:3000]}"
        )
    user_parts.append(f"### Từ / cụm từ / câu tiếng Việt được chọn:\n{clean_selected}")
    user_prompt = "\n\n".join(user_parts)

    json_block = await _invoke_json_llm(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        preferred_tasks=("dictionary", "repair", "translate"),
        missing_key_message="Chưa có API Key hợp lệ trong Workflow để tra từ gốc.",
        failure_prefix="Không thể tra nguồn từ AI",
    )

    parsed = _LookupPayload.model_validate_json(json_block)
    source_phrase = parsed.source_phrase.strip()
    source_sentence = parsed.source_sentence.strip() or source_phrase
    note = parsed.note.strip()

    return {
        "source_phrase": source_phrase,
        "source_phrase_hv": convert_to_sino_vietnamese(source_phrase) if source_phrase else "",
        "source_sentence": source_sentence,
        "source_sentence_hv": convert_to_sino_vietnamese(source_sentence) if source_sentence else "",
        "note": note,
    }


async def suggest_term_entry(
    *,
    source_term: str,
    raw_context: str,
    selected_translation: str = "",
    style_prompt: str = "",
    glossary_hints: Sequence[tuple[str, str, str]] = (),
) -> ChapterTermSuggestResponse:
    """Suggest Vietnamese Glossary translation, metadata, and Sino-Vietnamese readings for a term."""
    clean_source = source_term.strip()
    if not clean_source:
        raise ValueError("Vui lòng chọn từ hoặc cụm từ tiếng Trung cần bổ sung.")

    current_hv = convert_to_sino_vietnamese(clean_source).strip()
    missing_hanzi = find_missing_hanzi(clean_source)
    has_missing_hanviet = len(missing_hanzi) > 0 or not current_hv

    system_prompt = (
        "Bạn là chuyên gia biên tập từ điển tiểu thuyết Trung - Việt (Glossary & Hán-Việt).\n"
        "Nhiệm vụ: Dựa trên ngữ cảnh truyện, hãy đề xuất mục từ điển tiếng Việt và phiên âm Hán-Việt chuẩn cho từ tiếng Trung được chọn.\n"
        "Quy tắc:\n"
        "1. 'target_term': Tên riêng hoặc nghĩa tiếng Việt chuẩn, nhất quán với văn phong và glossary hiện có.\n"
        "2. 'category': CHỈ chọn một trong các giá trị: character, location, skill, realm, item.\n"
        "3. 'aliases': Các biến thể/tên gọi khác bằng chữ Hán xuất hiện trong ngữ cảnh (phân tách bằng dấu phẩy), nếu không có thì để chuỗi rỗng.\n"
        "4. 'note': Giải thích ngắn 1 câu tiếng Việt về ngữ cảnh hoặc lý do dịch.\n"
        "5. 'sino_vietnamese': Phiên âm Hán-Việt chuẩn (chữ thường, các âm tiết cách nhau bởi 1 khoảng trắng, ví dụ 'trước' hoặc 'hách mẫn').\n"
        "6. 'missing_readings': Mảng JSON các phần tử {\"char\": \"...\", \"sino_vietnamese\": \"...\"} cung cấp phiên âm Hán-Việt 1 âm tiết cho từng chữ Hán còn thiếu được liệt kê.\n"
        "Chỉ trả về một JSON object hợp lệ gồm 6 khóa: target_term, category, aliases, note, sino_vietnamese, missing_readings."
    )

    user_parts = [f"### Từ / cụm tiếng Trung cần bổ sung:\n{clean_source}"]
    if selected_translation.strip():
        user_parts.append(
            f"### Nghĩa / bản dịch đang tham khảo:\n{selected_translation.strip()}"
        )
    if current_hv:
        user_parts.append(f"### Phiên âm Hán-Việt hiện tại trong từ điển:\n{current_hv}")
    if missing_hanzi:
        user_parts.append(
            f"### Chữ Hán chưa có phiên âm Hán-Việt (cần tra trong missing_readings):\n{', '.join(missing_hanzi)}"
        )
    if style_prompt.strip():
        user_parts.append(f"### Văn phong bộ truyện:\n{style_prompt.strip()[:1200]}")
    if glossary_hints:
        hints_text = "\n".join(
            f"- {src} -> {dst} ({cat})" for src, dst, cat in list(glossary_hints)[:40]
        )
        user_parts.append(f"### Một số thuật ngữ / nhân vật liên quan đã có:\n{hints_text}")
    if raw_context.strip():
        user_parts.append(f"### Ngữ cảnh đoạn gốc:\n{raw_context.strip()[:3500]}")

    json_block = await _invoke_json_llm(
        system_prompt=system_prompt,
        user_prompt="\n\n".join(user_parts),
        preferred_tasks=("dictionary", "bootstrap", "repair", "translate"),
        missing_key_message="Chưa có API Key hợp lệ trong Workflow để bổ sung từ điển bằng AI.",
        failure_prefix="Không thể gợi ý từ điển từ AI",
    )

    parsed = _TermSuggestPayload.model_validate_json(json_block)
    category = parsed.category.strip().lower()
    if category not in _VALID_CATEGORIES:
        category = "character"

    sino_vietnamese = parsed.sino_vietnamese.strip()
    ai_missing_map: dict[str, str] = {}
    for item in parsed.missing_readings:
        ch = item.char.strip()
        hv = item.sino_vietnamese.strip()
        if ch and hv:
            ai_missing_map[ch] = hv

    resolved_missing: list[MissingHanziSuggestion] = []
    for ch in missing_hanzi:
        hv = ai_missing_map.get(ch, "")
        if not hv and len(clean_source) == 1 and clean_source == ch:
            hv = sino_vietnamese
        if hv:
            resolved_missing.append({"char": ch, "sino_vietnamese": hv})

    target_term = parsed.target_term.strip() or sino_vietnamese

    return {
        "source_term": clean_source,
        "target_term": target_term,
        "category": category,
        "aliases": parsed.aliases.strip(),
        "note": parsed.note.strip(),
        "sino_vietnamese": sino_vietnamese,
        "current_hanviet": current_hv,
        "has_missing_hanviet": has_missing_hanviet,
        "missing_chars": resolved_missing,
    }
