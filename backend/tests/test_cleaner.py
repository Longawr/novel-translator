import unittest
from unittest.mock import patch

from app.core.cleaner import (
    ITEM_DOCUMENT,
    _cn_number_to_int,  # pyright: ignore[reportPrivateUsage]
    chunk_text,
    parse_epub_bytes,
)


class ChineseNumberParserTests(unittest.TestCase):
    def test_digit_sequences_and_large_units(self) -> None:
        cases = {
            "二三": 23,
            "一〇五": 105,
            "一百二十三": 123,
            "一亿零三万": 100_030_000,
            "十万亿": 10_000_000_000_000,
        }
        for token, expected in cases.items():
            with self.subTest(token=token):
                self.assertEqual(_cn_number_to_int(token), expected)

    def test_rejects_units_in_increasing_order(self) -> None:
        self.assertIsNone(_cn_number_to_int("十百"))


class EpubParsingTests(unittest.TestCase):
    def test_extracts_nested_paragraphs_once(self) -> None:
        first = "This paragraph is long enough to form part of a chapter."
        second = "A second paragraph checks that separate blocks remain."
        item = _FakeEpubItem(
            b"<html><body><h1>Chapter One</h1><div><p>"
            + first.encode()
            + b"</p></div><p>"
            + second.encode()
            + b"</p></body></html>"
        )
        book = _FakeEpubBook(item)

        with patch("app.core.cleaner.epub.read_epub", return_value=book):
            chapters = parse_epub_bytes(b"mock epub", convert_t2s=False)

        self.assertEqual(len(chapters), 1)
        self.assertEqual(chapters[0].content_raw, f"{first}\n{second}")


class ChunkTextTests(unittest.TestCase):
    def test_hard_splits_oversized_paragraphs_within_limit(self) -> None:
        text = "abcdefghijkl"

        chunks = chunk_text(text, max_chars=5)

        self.assertEqual("".join(chunks), text)
        self.assertTrue(all(len(chunk) <= 5 for chunk in chunks))


class _FakeEpubItem:
    def __init__(self, content: bytes) -> None:
        self.content = content

    def get_name(self) -> str:
        return "chapter.xhtml"

    def get_type(self) -> int:
        return ITEM_DOCUMENT

    def get_content(self) -> bytes:
        return self.content

    def get_id(self) -> str:
        return "chapter"


class _FakeEpubBook:
    def __init__(self, item: _FakeEpubItem) -> None:
        self.item = item
        self.spine: list[tuple[str, ...] | str] | None = [("chapter", "yes")]

    def get_item_with_id(self, uid: str) -> _FakeEpubItem | None:
        return self.item if uid == "chapter" else None

    def get_items_of_type(self, item_type: int) -> list[_FakeEpubItem]:
        return [self.item] if item_type == ITEM_DOCUMENT else []


if __name__ == "__main__":
    unittest.main()
