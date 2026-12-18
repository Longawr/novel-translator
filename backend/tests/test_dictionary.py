import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import app.core.dictionary as dict_mod
from app.core.dictionary import (
    LongestMatchTrie,
    convert_to_sino_vietnamese,
    convert_to_sino_vietnamese_tokens,
    find_missing_hanzi,
    load_csv_dict,
    parse_hanviet_cell,
    reload_sino_vietnamese_trie,
    suggest_sino_vietnamese_name,
    upsert_hanviet_entries,
)


class HanVietDictionaryTests(unittest.TestCase):
    def test_parses_list_and_plain_cells(self) -> None:
        self.assertEqual(parse_hanviet_cell("['thướng']"), "thướng")
        self.assertEqual(parse_hanviet_cell("['phật', 'phất']"), "phật")
        self.assertEqual(parse_hanviet_cell("[]"), "")
        self.assertEqual(parse_hanviet_cell("trung/trúng"), "trung")

    def test_loads_csv_without_brackets_and_converts_cleanly(self) -> None:
        csv_body = "\n".join(
            [
                "char,hanviet,pinyin",
                "韩,['hàn'],han2",
                "立,['lập'],li4",
                "說,['thuyết'],shuo1",
                "道,\"['đạo', 'đáo']\",dao4",
                "乀,[],pie3",
            ]
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            csv_path = Path(tmpdir) / "hanviet.csv"
            csv_path.write_text(csv_body, encoding="utf-8")
            trie = LongestMatchTrie()
            loaded = load_csv_dict(csv_path, trie)

        self.assertEqual(loaded, 4)
        out = trie.convert_text("韩立说道：“你好！”\n第二行。")
        lines = out.split("\n")
        self.assertEqual(len(lines), 2)
        self.assertNotIn("['", out)
        self.assertNotIn("[]", out)
        self.assertEqual(lines[0], 'hàn lập thuyết đạo: "你好!"')

    def test_real_dictionary_converts_cleanly_and_suggests_title_case(self) -> None:
        reading = convert_to_sino_vietnamese("韩立，青云门！\n第二章")
        self.assertEqual(len(reading.split("\n")), 2)
        self.assertNotIn("['", reading)
        self.assertNotIn("[]", reading)
        self.assertIn(",", reading)
        self.assertIn("!", reading)

        suggested = suggest_sino_vietnamese_name("韩立")
        self.assertTrue(suggested)
        self.assertTrue(all(word[0].isupper() for word in suggested.split()))

    def test_real_dictionary_maps_simplified_variants_like_zhe_and_bi(self) -> None:
        self.assertEqual(convert_to_sino_vietnamese("看着"), "khán trước")
        self.assertEqual(convert_to_sino_vietnamese("看著"), "khán trước")
        self.assertEqual(convert_to_sino_vietnamese("麻痹"), "ma tý")
        self.assertEqual(convert_to_sino_vietnamese("锺"), "chung")

    def test_token_conversion_pairs_hanzi_and_punctuation_per_line(self) -> None:
        lines = convert_to_sino_vietnamese_tokens("看着，！\n\n麻痹。")
        self.assertEqual(len(lines), 2)
        self.assertEqual(
            lines[0],
            [
                {"raw": "看", "hv": "khán"},
                {"raw": "着", "hv": "trước"},
                {"raw": "，！", "hv": ""},
            ],
        )
        self.assertEqual(
            lines[1],
            [
                {"raw": "麻", "hv": "ma"},
                {"raw": "痹", "hv": "tý"},
                {"raw": "。", "hv": ""},
            ],
        )

    def test_find_missing_hanzi_and_upsert_custom_entries(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_dicts = Path(tmpdir)
            (tmp_dicts / "hanviet.csv").write_text(
                "char,hanviet,pinyin\n韩,['hàn'],han2\n",
                encoding="utf-8",
            )
            with patch.object(dict_mod, "DICTS_DIR", tmp_dicts):
                reload_sino_vietnamese_trie()
                missing = find_missing_hanzi("韩立立")
                self.assertEqual(missing, ["立"])

                saved = upsert_hanviet_entries([("立", "lập"), ("韩", "hàn custom")])
                self.assertEqual(saved, 2)
                self.assertEqual(convert_to_sino_vietnamese("韩立"), "hàn custom lập")
                self.assertEqual(find_missing_hanzi("韩立"), [])
                saved_file = (tmp_dicts / "hanviet_ai.txt").read_text(encoding="utf-8")
                self.assertIn("立=lập", saved_file)

        reload_sino_vietnamese_trie()
