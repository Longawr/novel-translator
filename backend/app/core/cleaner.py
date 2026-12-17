import hashlib
import io
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Optional, Protocol, cast

from bs4 import BeautifulSoup
from ebooklib import ITEM_DOCUMENT, epub

from app.core.opencc_converter import t2s_converter as _t2s


class EpubItem(Protocol):
    def get_name(self) -> str:
        ...

    def get_type(self) -> int:
        ...

    def get_content(self) -> bytes:
        ...

    def get_id(self) -> str:
        ...


class EpubBook(Protocol):
    spine: list[tuple[str, ...] | str] | None

    def get_item_with_id(self, uid: str) -> Optional[EpubItem]:
        ...

    def get_items_of_type(self, item_type: int) -> Iterable[EpubItem]:
        ...


_CN_DIGITS = {
    "零": 0,
    "〇": 0,
    "一": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}
_CN_UNITS = {
    "十": 10,
    "百": 100,
    "千": 1000,
    "万": 10000,
    "亿": 100000000,
}

VOLUME_LINE_RE = re.compile(
    r"^\s*(?:"
    r"第[零一二三四五六七八九十百千万两〇0-9]+[卷部篇]"
    r"|卷[零一二三四五六七八九十百千万两〇0-9]+"
    r")(?:\s*[:：.\-]?\s*[^\n]{0,60})?$"
)

VOLUME_PREFIX_RE = re.compile(
    r"^\s*(第[零一二三四五六七八九十百千万两〇0-9]+[卷部篇](?:\s+[^\s第]{1,30})?)\s+"
    r"(第[零一二三四五六七八九十百千万两〇0-9]+[章回节话集幕].*)$"
)

CHAPTER_HEADER_RE = re.compile(
    r"^\s*(?:"
    r"第[零一二三四五六七八九十百千万两〇0-9]+[章回节话集幕][^\n]*"
    r"|(?:楔子|序章|序幕|序言|引子|前传|前言|内容简介|作品相关)(?:\s*[:：\-\s][^\n]{0,40})?"
    r"|(?:番外|外传|特别篇)[^\n]{0,50}"
    r"|(?:尾声|终章|后记|完本感言|上架感言|完结感言|感言|总结|新书[^\n]{0,20}|请假条)[^\n]{0,40}"
    r")\s*$"
)

_NUMBERED_CN_RE = re.compile(r"第([零一二三四五六七八九十百千万两〇0-9]+)[章回节话集幕]")
_PROLOGUE_RE = re.compile(r"^(?:楔子|序章|序幕|序言|引子|前传|前言|内容简介|作品相关)")
_EXTRA_RE = re.compile(r"^(?:番外|外传|特别篇)")
_NOTE_RE = re.compile(
    r"^(?:尾声|终章|后记|完本感言|上架感言|完结感言|感言|总结|新书|请假条)"
)

# Common raw site watermark / ad lines
AD_LINE_PATTERNS = [
    re.compile(r"^.*(?:最新章节|笔趣阁|biquge|顶点小说|飘天文学|起点中文网|请收藏本站).*$", re.IGNORECASE),
    re.compile(r"^\s*ps[:：].*求(?:月票|推荐票|订阅|打赏).*$", re.IGNORECASE),
]


@dataclass
class ParsedChapter:
    title_raw: str
    content_raw: str
    volume_title: str = ""
    chapter_type: str = "main"  # prologue | main | extra | note
    display_label: str = ""
    content_hash: str = ""


def compute_content_hash(text: str) -> str:
    normalized = re.sub(r"\s+", "", text.strip())
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def normalize_title_key(title: str) -> str:
    return re.sub(r"\s+", " ", title.strip().lower())


def natural_sort_key(filename: str) -> list[int | str]:
    parts = re.split(r"(\d+)", Path(filename).name.lower())
    return [int(p) if p.isdigit() else p for p in parts]


def smart_chapter_sort_key(ch: ParsedChapter, filename: str = "") -> tuple[int, int, int, list[int | str]]:
    """Order chapters semantically: prologue -> numbered main -> extra -> note."""
    type_rank = {"prologue": 0, "main": 1, "extra": 2, "note": 3}.get(ch.chapter_type, 1)
    if ch.display_label.isdigit():
        num_flag = 0
        num_val = int(ch.display_label)
    else:
        num_flag = 1
        num_val = 0
    return (type_rank, num_flag, num_val, natural_sort_key(filename or ch.title_raw))


def _cn_number_to_int(token: str) -> Optional[int]:
    token = token.strip()
    if not token:
        return None
    if token.isdigit():
        return int(token)
    if all(ch in _CN_DIGITS for ch in token):
        value = 0
        for ch in token:
            value = value * 10 + _CN_DIGITS[ch]
        return value
    if any(ch not in _CN_DIGITS and ch not in _CN_UNITS for ch in token):
        return None

    def parse_small_units(value: str) -> Optional[int]:
        if not value:
            return None
        if all(ch in _CN_DIGITS for ch in value):
            digits = 0
            for ch in value:
                digits = digits * 10 + _CN_DIGITS[ch]
            return digits

        total = 0
        number = 0
        previous_unit = 10000
        for ch in value:
            if ch in _CN_DIGITS:
                number = _CN_DIGITS[ch]
            elif ch in ("十", "百", "千"):
                current_unit = _CN_UNITS[ch]
                if current_unit >= previous_unit:
                    return None
                if number == 0:
                    number = 1
                total += number * current_unit
                number = 0
                previous_unit = current_unit
            else:
                return None
        return total + number

    def parse_below_yi(value: str) -> Optional[int]:
        if value.count("万") > 1:
            return None
        if "万" not in value:
            return parse_small_units(value)
        left, right = value.split("万", 1)
        left_value = parse_small_units(left or "一")
        if left_value is None:
            return None
        right_value = parse_small_units(right) if right else 0
        if right_value is None:
            return None
        return left_value * 10000 + right_value

    if token.count("亿") > 1:
        return None
    if "亿" in token:
        left, right = token.split("亿", 1)
        left_value = parse_below_yi(left or "一")
        if left_value is None:
            return None
        right_value = parse_below_yi(right) if right else 0
        if right_value is None:
            return None
        return left_value * 100000000 + right_value
    return parse_below_yi(token)


def classify_chapter_title(title: str) -> tuple[str, str]:
    """Infer (chapter_type, display_label) from a chapter title."""
    t = title.strip()
    if not t:
        return "main", ""

    if _EXTRA_RE.search(t):
        return "extra", "Ngoại truyện"

    if _NOTE_RE.search(t):
        if t.startswith(("尾声", "终章")):
            return "note", "Vĩ thanh"
        if "后记" in t:
            return "note", "Hậu ký"
        return "note", "Tổng kết"

    if t == "Mở đầu" or _PROLOGUE_RE.search(t):
        return "prologue", "Mở đầu"

    m_cn = _NUMBERED_CN_RE.search(t)
    if m_cn:
        num = _cn_number_to_int(m_cn.group(1))
        if num == 0:
            return "prologue", "0"
        if num is not None:
            return "main", str(num)

    return "main", ""


def decode_text_bytes(raw_bytes: bytes) -> str:
    """Decode raw novel bytes supporting UTF-8, GB18030, and Big5."""
    for encoding in ("utf-8-sig", "utf-8", "gb18030", "big5"):
        try:
            return raw_bytes.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def normalize_chinese(text: str, convert_t2s: bool = True) -> str:
    """Normalize line endings, full-width spaces, strip ad lines, and optionally convert Traditional to Simplified."""
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\u3000", "  ")
    if convert_t2s:
        text = _t2s.convert(text)

    cleaned_lines: list[str] = []
    for line in text.split("\n"):
        stripped = line.strip()
        if not stripped:
            if cleaned_lines and cleaned_lines[-1] != "":
                cleaned_lines.append("")
            continue
        if any(pat.match(stripped) for pat in AD_LINE_PATTERNS):
            continue
        cleaned_lines.append(stripped)

    return "\n".join(cleaned_lines).strip()


def _make_chapter(
    title_raw: str,
    content_raw: str,
    volume_title: str = "",
    fallback_label: str = "",
) -> ParsedChapter:
    ctype, dlabel = classify_chapter_title(title_raw)
    if not dlabel and fallback_label:
        dlabel = fallback_label
    return ParsedChapter(
        title_raw=title_raw.strip(),
        content_raw=content_raw.strip(),
        volume_title=volume_title.strip(),
        chapter_type=ctype,
        display_label=dlabel,
        content_hash=compute_content_hash(content_raw),
    )


_SOFT_HEADER_RE = re.compile(
    r"^\s*(?:"
    r"(?:楔子|序章|序幕|序言|引子|前传|前言|内容简介|作品相关)(?:\s*[:：\-\s][^\n]{0,40})?"
    r"|(?:尾声|终章|后记|完本感言|上架感言|完结感言|感言|总结|新书[^\n]{0,20}|请假条)[^\n]{0,40}"
    r")\s*$",
    re.IGNORECASE,
)
_SENTENCE_END_CHARS = ("。", "！", "？", "”", "’", "…", ".", "!", "?")


def is_chapter_header(line: str, custom_re: Optional[re.Pattern[str]] = None) -> bool:
    """Match chapter heading while rejecting prose sentences ending with punctuation."""
    stripped = line.strip()
    if not stripped:
        return False
    if custom_re is not None:
        return bool(custom_re.match(stripped))
    if not CHAPTER_HEADER_RE.match(stripped):
        return False
    if _SOFT_HEADER_RE.match(stripped):
        if stripped.endswith(_SENTENCE_END_CHARS) or "，" in stripped:
            return False
    elif len(stripped) > 55 and stripped.endswith(_SENTENCE_END_CHARS):
        return False
    return True


def split_chapters(
    raw_text: str,
    custom_pattern: str = "",
    fallback_title: str = "",
) -> list[ParsedChapter]:
    """Split a multi-chapter text into structured ParsedChapter entries, tracking volume headers."""
    custom_re = re.compile(custom_pattern) if custom_pattern.strip() else None
    lines = raw_text.splitlines()
    chapters: list[ParsedChapter] = []

    current_volume = ""
    current_title: Optional[str] = None
    current_volume_for_chapter = ""
    buffer: list[str] = []

    def _flush(allow_prologue: bool = False) -> None:
        nonlocal buffer
        body = "\n".join(buffer).strip()
        buffer = []
        if not body:
            return
        if current_title is not None:
            chapters.append(
                _make_chapter(
                    title_raw=current_title,
                    content_raw=body,
                    volume_title=current_volume_for_chapter,
                )
            )
        elif allow_prologue and len(body) > 30:
            chapters.append(
                ParsedChapter(
                    title_raw="Mở đầu",
                    content_raw=body,
                    volume_title=current_volume,
                    chapter_type="prologue",
                    display_label="Mở đầu",
                    content_hash=compute_content_hash(body),
                )
            )

    for line in lines:
        stripped = line.strip()
        if not stripped:
            if buffer:
                buffer.append("")
            continue

        # Combined line: "第一卷 ... 第一章 ..."
        m_combo = VOLUME_PREFIX_RE.match(stripped)
        if m_combo:
            _flush(allow_prologue=not chapters)
            current_volume = m_combo.group(1).strip()
            current_title = m_combo.group(2).strip()
            current_volume_for_chapter = current_volume
            continue

        if is_chapter_header(stripped, custom_re):
            _flush(allow_prologue=not chapters)
            current_title = stripped
            current_volume_for_chapter = current_volume
            continue

        if VOLUME_LINE_RE.match(stripped):
            if current_title is not None:
                _flush()
            current_volume = stripped
            current_title = None
            continue

        buffer.append(stripped)

    _flush()

    if not chapters and raw_text.strip():
        first_idx = next((idx for idx, ln in enumerate(lines) if ln.strip()), None)
        if first_idx is not None:
            first_line = lines[first_idx].strip()
            if first_line and len(first_line) <= 80 and not first_line.endswith(_SENTENCE_END_CHARS):
                title_raw = first_line
                body = "\n".join(lines[first_idx + 1 :]).strip() or raw_text.strip()
            else:
                title_raw = fallback_title.strip() or (first_line[:80] if first_line else "Chương 1")
                body = raw_text.strip()
            chapters.append(_make_chapter(title_raw, body, current_volume, "1"))

    return chapters


def parse_epub_bytes(raw_bytes: bytes, convert_t2s: bool = True) -> list[ParsedChapter]:
    """Extract ordered chapters from an EPUB binary following book spine order."""
    book = cast(
        EpubBook,
        epub.read_epub(io.BytesIO(raw_bytes)),  # pyright: ignore[reportUnknownMemberType]
    )
    chapters: list[ParsedChapter] = []

    ordered_items: list[EpubItem] = []
    seen_ids: set[str] = set()
    for spine_entry in book.spine or []:
        item_id = spine_entry[0] if isinstance(spine_entry, tuple) else spine_entry
        item = book.get_item_with_id(item_id)
        if item is not None and item.get_type() == ITEM_DOCUMENT:
            ordered_items.append(item)
            seen_ids.add(item_id)

    for item in book.get_items_of_type(ITEM_DOCUMENT):
        if item.get_id() not in seen_ids:
            ordered_items.append(item)

    current_volume = ""
    for item in ordered_items:
        item_name = (item.get_name() or "").lower()
        if any(skip in item_name for skip in ("nav.xhtml", "toc.xhtml", "cover.xhtml")):
            continue

        soup = BeautifulSoup(item.get_content(), "html.parser")
        heading: Optional[str] = None
        for tag_name in ("h1", "h2", "h3", "title"):
            tag = soup.find(tag_name)
            if tag and tag.get_text(strip=True):
                heading = tag.get_text(strip=True)
                break

        block_tags = soup.find_all(["p", "div"])
        paragraphs = [
            tag.get_text(" ", strip=True)
            for tag in block_tags
            if not tag.find(["p", "div"])
        ]
        text = "\n".join(p for p in paragraphs if p)
        if not text:
            text = soup.get_text("\n", strip=True)

        normalized = normalize_chinese(text, convert_t2s=convert_t2s)
        title = heading or (normalized.splitlines()[0][:80] if normalized else f"Chương {len(chapters) + 1}")
        if convert_t2s:
            title = _t2s.convert(title)

        # Standalone volume divider page in EPUB
        if VOLUME_LINE_RE.match(title.strip()) and len(normalized) < 120:
            current_volume = title.strip()
            continue

        if len(normalized) < 30:
            continue

        if title.strip() in ("目录", "目次", "Table of Contents", "Mục lục") and len(normalized) < 500:
            continue

        lines = normalized.splitlines()
        if lines and lines[0].strip() == title.strip():
            normalized = "\n".join(lines[1:]).strip()

        if normalized:
            chapters.append(
                _make_chapter(
                    title_raw=title,
                    content_raw=normalized,
                    volume_title=current_volume,
                )
            )

    return chapters


def chunk_text(text: str, max_chars: int = 2400) -> list[str]:
    """Split on paragraph boundaries, hard-splitting any paragraph over max_chars."""
    if max_chars <= 0:
        raise ValueError("max_chars must be greater than zero")
    if len(text) <= max_chars:
        return [text]

    chunks: list[str] = []
    current: list[str] = []
    current_len = 0

    for para in text.split("\n"):
        para_len = len(para) + 1
        if para_len > max_chars:
            if current:
                chunks.append("\n".join(current))
                current = []
                current_len = 0

            remaining = para
            while len(remaining) > max_chars:
                chunks.append(remaining[:max_chars])
                remaining = remaining[max_chars:]
            if remaining:
                current = [remaining]
                current_len = len(remaining) + 1
            continue

        if current and current_len + para_len > max_chars:
            chunks.append("\n".join(current))
            current = [para]
            current_len = para_len
        else:
            current.append(para)
            current_len += para_len

    if current:
        chunks.append("\n".join(current))

    return chunks
