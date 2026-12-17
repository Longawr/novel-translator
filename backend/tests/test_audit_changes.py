from __future__ import annotations

import unittest

from scripts.audit_changes import parse_diff_added_lines, scan_python_source


class ParseDiffAddedLinesTests(unittest.TestCase):
    def test_parses_added_single_and_zero_count_hunks(self) -> None:
        diff = "\n".join(
            [
                "diff --git a/backend/app/a.py b/backend/app/a.py",
                "--- a/backend/app/a.py",
                "+++ b/backend/app/a.py",
                "@@ -10,2 +10 @@",
                "@@ -20 +21,3 @@",
                "@@ -30,2 +33,0 @@",
                "diff --git a/backend/app/deleted.py b/backend/app/deleted.py",
                "--- a/backend/app/deleted.py",
                "+++ /dev/null",
                "@@ -1,3 +0,0 @@",
            ]
        )

        parsed = parse_diff_added_lines(diff)

        self.assertEqual(parsed, {"backend/app/a.py": {10, 21, 22, 23}})


class ScanPythonSourceTests(unittest.TestCase):
    def test_flags_bare_except_swallowed_error_and_missing_annotations(self) -> None:
        source = "\n".join(
            [
                "def legacy_untyped(x):",
                "    return x",
                "",
                "class Demo:",
                "    def ok(self, value: int) -> int:",
                "        return value",
                "",
                "def changed_fn(a, b: int):",
                "    try:",
                "        return a + b",
                "    except:",
                "        return 0",
                "",
                "def swallow() -> None:",
                "    try:",
                "        pass",
                "    except ValueError:",
                "        pass",
            ]
        )

        findings = scan_python_source(source, "app/sample.py", {5, 8, 11, 17})
        codes = {(f.line, f.code) for f in findings}

        self.assertIn((8, "ANN001"), codes)
        self.assertIn((8, "ANN201"), codes)
        self.assertIn((11, "ERR001"), codes)
        self.assertIn((17, "ERR002"), codes)
        self.assertNotIn((1, "ANN001"), codes)
        self.assertNotIn((5, "ANN001"), codes)
        self.assertNotIn((5, "ANN201"), codes)

    def test_flags_workarounds_only_on_real_code_and_comments(self) -> None:
        source = "\n".join(
            [
                "from typing import Any, cast",
                "from pydantic import TypeAdapter",
                "x = 'lambda: [] # pyright: ignore[reportUnknown]'",
                "fn = lambda: []  # type: ignore",
                "adapter = TypeAdapter(dict[str, Any])",
                "val = cast(int, 1)",
            ]
        )

        findings = scan_python_source(source, "app/workarounds.py", {3, 4, 5, 6})
        codes = {(f.line, f.code) for f in findings}

        self.assertNotIn((3, "WRK001"), codes)
        self.assertNotIn((3, "WRK005"), codes)
        self.assertIn((4, "WRK001"), codes)
        self.assertIn((4, "WRK005"), codes)
        self.assertIn((5, "WRK003"), codes)
        self.assertIn((5, "WRK004"), codes)
        self.assertIn((6, "WRK002"), codes)


if __name__ == "__main__":
    unittest.main()
