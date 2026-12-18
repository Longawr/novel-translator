import ast
import csv
import io
import re
from pathlib import Path
from typing import Any, TypeGuard

from app.config import DICTS_DIR
from app.core.opencc_converter import t2s_converter as _t2s
from app.core.opencc_converter import tw2s_converter as _tw2s
from app.schemas import SinoTokenOut

_CN_PUNCT_MAP: dict[str, str] = {
    "，": ",",
    "。": ".",
    "、": ",",
    "：": ":",
    "；": ";",
    "！": "!",
    "？": "?",
    "（": "(",
    "）": ")",
    "【": "[",
    "】": "]",
    "「": '"',
    "」": '"',
    "『": '"',
    "』": '"',
    "“": '"',
    "”": '"',
    "‘": "'",
    "’": "'",
    "《": "«",
    "》": "»",
    "〈": "«",
    "〉": "»",
    "\u3000": " ",
}
_CLOSING_PUNCT = frozenset({",", ".", ":", ";", "!", "?", ")", "]", "»"})
_OPENING_PUNCT = frozenset({"(", "[", "«"})
_POST_PUNCT_SPACE_RE = re.compile(r"([,;:!?]|\.(?!\.))([^\s\"'”’)\]».,;:!?])")
_HANZI_CHAR_RE = re.compile(r"[\u4e00-\u9fff]")


def _is_object_list(value: object) -> TypeGuard[list[object]]:
    return isinstance(value, list)


def parse_hanviet_cell(raw_value: str) -> str:
    """Parse plain or Python-list-encoded Han-Viet cell values such as \"['thướng']\"."""
    cleaned = raw_value.strip()
    if not cleaned:
        return ""
    if cleaned.startswith("[") and cleaned.endswith("]"):
        try:
            parsed: object = ast.literal_eval(cleaned)
        except (ValueError, SyntaxError):
            parsed = None
        if _is_object_list(parsed):
            for item in parsed:
                text = str(item).strip()
                if text:
                    return text
            return ""
    return cleaned.split("/", 1)[0].split(",", 1)[0].strip().strip("'\"")


class TrieNode:
    __slots__ = ("children", "value")

    def __init__(self) -> None:
        self.children: dict[str, TrieNode] = {}
        self.value: Any = None


class LongestMatchTrie:
    """Pure-Python Trie for O(N) longest-match Chinese term lookup without C dependencies."""

    def __init__(self) -> None:
        self.root = TrieNode()

    def insert(self, key: str, value: Any) -> None:
        node = self.root
        for ch in key:
            node = node.children.setdefault(ch, TrieNode())
        node.value = value

    def find_all_present(self, text: str) -> list[Any]:
        """Return unique values of all dictionary keys occurring in text."""
        seen_keys: set[str] = set()
        results: list[Any] = []
        n = len(text)
        for i in range(n):
            node = self.root
            j = i
            while j < n and text[j] in node.children:
                node = node.children[text[j]]
                j += 1
                if node.value is not None:
                    matched_key = text[i:j]
                    if matched_key not in seen_keys:
                        seen_keys.add(matched_key)
                        results.append(node.value)
        return results

    def _match_longest_at(self, text: str, start: int) -> tuple[int, object] | None:
        node = self.root
        j = start
        n = len(text)
        last_match_end = -1
        last_match_val: object = None
        while j < n and text[j] in node.children:
            node = node.children[text[j]]
            j += 1
            if node.value is not None:
                last_match_end = j
                last_match_val = node.value
        if last_match_val is None:
            return None
        return last_match_end, last_match_val

    def convert_line_tokens(self, text: str) -> list[list[SinoTokenOut]]:
        """Convert text into per-paragraph (raw, hv) token pairs for interlinear display."""
        if not text:
            return []
        lines_out: list[list[SinoTokenOut]] = []
        for raw_line in text.replace("\r\n", "\n").split("\n"):
            stripped_line = raw_line.strip()
            if not stripped_line:
                continue
            tokens: list[SinoTokenOut] = []
            plain_buf: list[str] = []
            i = 0
            n = len(stripped_line)
            while i < n:
                matched = self._match_longest_at(stripped_line, i)
                if matched is not None:
                    if plain_buf:
                        tokens.append({"raw": "".join(plain_buf), "hv": ""})
                        plain_buf.clear()
                    end_idx, val = matched
                    tokens.append({"raw": stripped_line[i:end_idx], "hv": str(val)})
                    i = end_idx
                else:
                    plain_buf.append(stripped_line[i])
                    i += 1
            if plain_buf:
                tokens.append({"raw": "".join(plain_buf), "hv": ""})
            lines_out.append(tokens)
        return lines_out

    def convert_text(self, text: str) -> str:
        """Convert text using longest-match replacement while preserving line boundaries."""
        if not text:
            return ""
        converted_lines: list[str] = []
        for raw_line in text.split("\n"):
            line = raw_line.replace("……", "...").replace("——", " — ").replace("…", "...")
            out: list[str] = []
            quote_open = True
            i = 0
            n = len(line)
            while i < n:
                matched = self._match_longest_at(line, i)
                if matched is not None:
                    last_match_end, last_match_val = matched
                    if out and not out[-1].endswith((" ", "\t", "(", "[", "«", '"', "'")):
                        out.append(" ")
                    out.append(str(last_match_val))
                    i = last_match_end
                    continue

                ch = _CN_PUNCT_MAP.get(line[i], line[i])
                if ch in (" ", "\t"):
                    if out and not out[-1].endswith((" ", "\t")):
                        out.append(" ")
                elif ch == '"':
                    if quote_open:
                        if out and not out[-1].endswith((" ", "\t", "(", "[", "«")):
                            out.append(" ")
                        out.append('"')
                    else:
                        while out and out[-1] == " ":
                            out.pop()
                        out.append('"')
                    quote_open = not quote_open
                elif ch in _CLOSING_PUNCT:
                    while out and out[-1] == " ":
                        out.pop()
                    out.append(ch)
                elif ch in _OPENING_PUNCT:
                    if out and not out[-1].endswith((" ", "\t", "(", "[", "«", '"')):
                        out.append(" ")
                    out.append(ch)
                else:
                    if ch not in ("'", "-", "—") and out and out[-1] in (",", ".", ":", ";", "!", "?", "»", ")", "]"):
                        out.append(" ")
                    out.append(ch)
                i += 1

            joined = "".join(out).strip()
            joined = _POST_PUNCT_SPACE_RE.sub(r"\1 \2", joined)
            converted_lines.append(joined)
        return "\n".join(converted_lines)


_sino_vietnamese_trie: LongestMatchTrie | None = None


def _parse_key_value_line(line: str) -> tuple[str, str] | None:
    stripped = line.strip()
    if not stripped or stripped.startswith(("#", "//")):
        return None
    if "=" in stripped:
        src, dst = stripped.split("=", 1)
    elif "\t" in stripped:
        src, dst = stripped.split("\t", 1)
    else:
        return None
    src_clean = src.strip()
    # VietPhrase / PhienAm often stores multiple meanings separated by '/'
    dst_clean = dst.split("/", 1)[0].strip()
    if not src_clean or not dst_clean:
        return None
    return src_clean, dst_clean


def _load_key_value_dict(file_path: Path, trie: LongestMatchTrie) -> int:
    count = 0
    if not file_path.exists():
        return count
    for line in file_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        parsed = _parse_key_value_line(line)
        if parsed is None:
            continue
        src, dst = parsed
        trie.insert(src, dst)
        count += 1
    return count


_SECONDARY_SIMP_VARIANTS: dict[str, tuple[str, ...]] = {
    "諮": ("谘",),
    "鉅": ("钜",),
    "鍾": ("锺",),
    "鏇": ("镟",),
    "餘": ("馀",),
    "麴": ("麹",),
}


def load_csv_dict(file_path: Path, trie: LongestMatchTrie) -> int:
    count = 0
    if not file_path.exists():
        return count
    raw_text = file_path.read_text(encoding="utf-8-sig", errors="ignore")
    entries: dict[str, str] = {}
    reader = csv.reader(io.StringIO(raw_text))
    for row in reader:
        if len(row) < 2:
            continue
        src = row[0].strip()
        dst = parse_hanviet_cell(row[1])
        if not src or not dst or src.lower() in ("char", "source", "hanzi"):
            continue
        marker = row[2].strip() if len(row) > 2 else ""
        if src not in entries or marker == "*":
            entries[src] = dst

    for src, dst in entries.items():
        trie.insert(src, dst)
        count += 1
        for converter in (_t2s, _tw2s):
            simp = converter.convert(src)
            if simp and simp != src and simp not in entries:
                trie.insert(simp, dst)
        for variant in _SECONDARY_SIMP_VARIANTS.get(src, ()):
            if variant not in entries:
                trie.insert(variant, dst)
    return count


def get_sino_vietnamese_trie() -> LongestMatchTrie:
    """Lazily load dictionary .txt / .csv files from backend/data/dicts/ if available."""
    global _sino_vietnamese_trie
    if _sino_vietnamese_trie is not None:
        return _sino_vietnamese_trie

    trie = LongestMatchTrie()
    if DICTS_DIR.exists():
        loaded_names: set[str] = set()
        for candidate in ("ChinesePhienAmWords.txt", "PhienAm.txt"):
            path = DICTS_DIR / candidate
            if path.exists():
                _load_key_value_dict(path, trie)
                loaded_names.add(candidate)

        for path in sorted(DICTS_DIR.iterdir()):
            if not path.is_file() or path.name in loaded_names or path.name == "Names.txt":
                continue
            ext = path.suffix.lower()
            if ext == ".txt":
                _load_key_value_dict(path, trie)
                loaded_names.add(path.name)
            elif ext == ".csv":
                load_csv_dict(path, trie)
                loaded_names.add(path.name)

        names_path = DICTS_DIR / "Names.txt"
        if names_path.exists():
            _load_key_value_dict(names_path, trie)

    _sino_vietnamese_trie = trie
    return _sino_vietnamese_trie


def reload_sino_vietnamese_trie() -> None:
    global _sino_vietnamese_trie
    _sino_vietnamese_trie = None
    get_sino_vietnamese_trie()


def convert_to_sino_vietnamese(text: str) -> str:
    """Convert raw Chinese text into Sino-Vietnamese reference reading if dictionary file is loaded."""
    trie = get_sino_vietnamese_trie()
    if not trie.root.children:
        return ""
    return trie.convert_text(text)


def convert_to_sino_vietnamese_tokens(text: str) -> list[list[SinoTokenOut]]:
    """Convert raw Chinese text into per-paragraph interlinear (raw, hv) token pairs."""
    trie = get_sino_vietnamese_trie()
    if not trie.root.children:
        return []
    return trie.convert_line_tokens(text)


def suggest_sino_vietnamese_name(text: str) -> str:
    """Convert a highlighted Chinese phrase into title-cased Sino-Vietnamese for Glossary input."""
    raw = convert_to_sino_vietnamese(text).strip()
    if not raw:
        return ""
    return " ".join(word[0].upper() + word[1:] if word else "" for word in raw.split())


def find_missing_hanzi(text: str) -> list[str]:
    """Return unique Hanzi characters in text that still lack Sino-Vietnamese coverage."""
    if not text:
        return []
    trie = get_sino_vietnamese_trie()
    target = trie.convert_text(text) if trie.root.children else text
    seen: set[str] = set()
    missing: list[str] = []
    for ch in _HANZI_CHAR_RE.findall(target):
        if ch not in seen:
            seen.add(ch)
            missing.append(ch)
    return missing


def upsert_hanviet_entries(
    entries: list[tuple[str, str]],
    filename: str = "hanviet_ai.txt",
) -> int:
    """Persist supplemental source=reading entries into a custom dictionary file and reload the trie."""
    DICTS_DIR.mkdir(parents=True, exist_ok=True)
    target_path = DICTS_DIR / filename

    existing: dict[str, str] = {}
    if target_path.exists():
        for line in target_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            parsed = _parse_key_value_line(line)
            if parsed is not None:
                existing[parsed[0]] = parsed[1]

    saved = 0
    for raw_src, raw_dst in entries:
        src = raw_src.replace("=", "").replace("\t", "").replace("\r", "").replace("\n", "").strip()
        first_line = raw_dst.strip().splitlines()[0] if raw_dst.strip() else ""
        dst = first_line.split("/", 1)[0].strip()
        if not src or not dst:
            continue
        existing[src] = dst
        saved += 1

    if saved > 0:
        rendered = "\n".join(f"{src}={dst}" for src, dst in existing.items()) + "\n"
        target_path.write_text(rendered, encoding="utf-8")
        reload_sino_vietnamese_trie()
    return saved


ALIAS_SPLIT_RE = re.compile(r"[,，;；]+")


def filter_relevant_glossary(text: str, glossary_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return unique glossary entries whose source_term or any alias appears in text."""
    if not glossary_rows or not text:
        return []
    trie = LongestMatchTrie()
    for row in glossary_rows:
        src = row.get("source_term", "").strip()
        if src:
            trie.insert(src, row)
        raw_aliases = row.get("aliases", "") or ""
        for alias in ALIAS_SPLIT_RE.split(raw_aliases):
            alias_clean = alias.strip()
            if alias_clean:
                trie.insert(alias_clean, row)

    matched = trie.find_all_present(text)
    seen_sources: set[str] = set()
    unique_rows: list[dict[str, Any]] = []
    for row in matched:
        src = row["source_term"]
        if src not in seen_sources:
            seen_sources.add(src)
            unique_rows.append(row)
    return unique_rows
