import re
from typing import Any

HANZI_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]+")


def normalize_output_text(text: str) -> str:
    """Normalize translated Vietnamese punctuation and line spacing."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    # Collapse excessive blank lines to at most one blank line between paragraphs
    cleaned: list[str] = []
    for line in lines:
        if not line:
            if cleaned and cleaned[-1] != "":
                cleaned.append("")
        else:
            cleaned.append(line)
    return "\n".join(cleaned).strip()


def run_qa_checks(
    raw_text: str,
    translated_text: str,
    matched_glossary: list[dict[str, Any]],
) -> list[str]:
    """Detect untranslated Hanzi sequences and missing verified glossary targets."""
    warnings: list[str] = []

    leftover_hanzi = HANZI_RE.findall(translated_text)
    if leftover_hanzi:
        sample = ", ".join(leftover_hanzi[:5])
        warnings.append(f"Còn sót {len(leftover_hanzi)} cụm chữ Hán chưa dịch: {sample}")

    for term in matched_glossary:
        if not term.get("is_verified", True):
            continue
        src = term["source_term"]
        tgt = term["target_term"]
        if src in raw_text and tgt.lower() not in translated_text.lower():
            warnings.append(f"Thuật ngữ '{src}' có thể chưa dùng đúng tên đã khóa '{tgt}'")

    return warnings
