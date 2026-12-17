import csv
import io
import re
from pathlib import Path
from typing import Any

from app.config import DICTS_DIR
from app.core.opencc_converter import t2s_converter as _t2s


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

    def convert_text(self, text: str) -> str:
        """Convert text using longest-match replacement (used for Han-Viet reading)."""
        out: list[str] = []
        i = 0
        n = len(text)
        while i < n:
            node = self.root
            j = i
            last_match_end = -1
            last_match_val = None
            while j < n and text[j] in node.children:
                node = node.children[text[j]]
                j += 1
                if node.value is not None:
                    last_match_end = j
                    last_match_val = node.value

            if last_match_val is not None:
                if out and not out[-1].endswith((" ", "\n", "“", "(", "[")):
                    out.append(" ")
                out.append(str(last_match_val))
                i = last_match_end
            else:
                ch = text[i]
                if ch == "\n":
                    out.append("\n")
                else:
                    out.append(ch)
                i += 1
        return "".join(out)


_sino_vietnamese_trie: LongestMatchTrie | None = None


def _load_key_value_dict(file_path: Path, trie: LongestMatchTrie) -> int:
    count = 0
    if not file_path.exists():
        return count
    for line in file_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith(("#", "//")):
            continue
        if "=" in stripped:
            src, dst = stripped.split("=", 1)
        elif "\t" in stripped:
            src, dst = stripped.split("\t", 1)
        else:
            continue
        src = src.strip()
        # VietPhrase / PhienAm often stores multiple meanings separated by '/'
        dst = dst.split("/", 1)[0].strip()
        if src and dst:
            trie.insert(src, dst)
            count += 1
    return count


def _load_csv_dict(file_path: Path, trie: LongestMatchTrie) -> int:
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
        dst = row[1].split("/", 1)[0].split(",", 1)[0].strip()
        if not src or not dst or src.lower() in ("char", "source", "hanzi"):
            continue
        marker = row[2].strip() if len(row) > 2 else ""
        if src not in entries or marker == "*":
            entries[src] = dst

    for src, dst in entries.items():
        trie.insert(src, dst)
        count += 1
        simp = _t2s.convert(src)
        if simp and simp != src and simp not in entries:
            trie.insert(simp, dst)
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
                _load_csv_dict(path, trie)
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
