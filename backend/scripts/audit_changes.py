from __future__ import annotations

import argparse
import ast
import io
import json
import re
import subprocess
import sys
import tokenize
from dataclasses import dataclass
from pathlib import Path
from typing import TypeGuard

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent

_IGNORE_COMMENT_RE = re.compile(r"#\s*(?:type:\s*ignore|pyright:\s*ignore|noqa)\b")
_HUNK_HEADER_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


@dataclass(frozen=True)
class AuditFinding:
    severity: str  # "FAIL" | "WARN"
    source: str
    path: str
    line: int
    code: str
    message: str


@dataclass(frozen=True)
class RuffResult:
    on_changed: list[AuditFinding]
    pre_existing_count: int


def parse_diff_added_lines(diff_text: str) -> dict[str, set[int]]:
    """Map repo-relative file paths to 1-based added/modified line numbers from `git diff -U0`."""
    added_by_file: dict[str, set[int]] = {}
    current_path: str | None = None

    for raw_line in diff_text.splitlines():
        if raw_line.startswith("+++ "):
            target = raw_line[4:].strip()
            if target == "/dev/null":
                current_path = None
            elif target.startswith("b/"):
                current_path = target[2:]
                added_by_file.setdefault(current_path, set())
            else:
                current_path = target
                added_by_file.setdefault(current_path, set())
            continue

        if current_path is None:
            continue

        match = _HUNK_HEADER_RE.match(raw_line)
        if not match:
            continue
        start_line = int(match.group(1))
        count = int(match.group(2)) if match.group(2) is not None else 1
        if count > 0:
            lines = added_by_file.setdefault(current_path, set())
            lines.update(range(start_line, start_line + count))

    return added_by_file


def _run_command(args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        args,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )


def _has_git_head() -> bool:
    res = _run_command(["git", "rev-parse", "--verify", "HEAD"], REPO_ROOT)
    return res.returncode == 0


def collect_changed_python_files(staged_only: bool) -> dict[str, set[int]]:
    """Collect changed backend Python files (relative to backend/) and their changed line numbers."""
    diff_cmd = ["git", "diff", "--unified=0", "--diff-filter=ACMR"]
    if staged_only:
        diff_cmd.append("--cached")
    elif _has_git_head():
        diff_cmd.append("HEAD")
    diff_cmd.extend(["--", "backend/*.py"])

    diff_res = _run_command(diff_cmd, REPO_ROOT)
    if diff_res.returncode != 0:
        raise RuntimeError(f"git diff failed: {diff_res.stderr.strip()}")

    repo_added = parse_diff_added_lines(diff_res.stdout)
    backend_changes: dict[str, set[int]] = {}

    for repo_path, lines in repo_added.items():
        if not repo_path.startswith("backend/") or not repo_path.endswith(".py"):
            continue
        rel_backend = repo_path.removeprefix("backend/")
        if (BACKEND_DIR / rel_backend).is_file():
            backend_changes[rel_backend] = lines

    if not staged_only:
        untracked_res = _run_command(
            ["git", "ls-files", "--others", "--exclude-standard", "--", "backend/*.py"],
            REPO_ROOT,
        )
        if untracked_res.returncode != 0:
            raise RuntimeError(f"git ls-files failed: {untracked_res.stderr.strip()}")
        for raw_path in untracked_res.stdout.splitlines():
            repo_path = raw_path.strip()
            if not repo_path.startswith("backend/") or not repo_path.endswith(".py"):
                continue
            rel_backend = repo_path.removeprefix("backend/")
            full_path = BACKEND_DIR / rel_backend
            if full_path.is_file():
                line_count = len(full_path.read_text(encoding="utf-8").splitlines())
                backend_changes[rel_backend] = set(range(1, line_count + 1))

    return dict(sorted(backend_changes.items()))


def _is_empty_handler_body(body: list[ast.stmt]) -> bool:
    for stmt in body:
        if isinstance(stmt, ast.Pass):
            continue
        if (
            isinstance(stmt, ast.Expr)
            and isinstance(stmt.value, ast.Constant)
            and (stmt.value.value is Ellipsis or isinstance(stmt.value.value, str))
        ):
            continue
        return False
    return True


def _is_empty_collection_lambda(node: ast.Lambda) -> bool:
    if isinstance(node.body, ast.List) and not node.body.elts:
        return True
    return isinstance(node.body, ast.Dict) and not node.body.keys


def _is_untyped_type_adapter_call(node: ast.Call) -> bool:
    is_type_adapter = (
        isinstance(node.func, ast.Name) and node.func.id == "TypeAdapter"
    ) or (
        isinstance(node.func, ast.Attribute) and node.func.attr == "TypeAdapter"
    )
    if not is_type_adapter or not node.args:
        return False
    arg = node.args[0]
    if isinstance(arg, ast.Subscript) and isinstance(arg.value, ast.Name):
        return arg.value.id in ("dict", "list")
    if isinstance(arg, ast.Name):
        return arg.id in ("dict", "list")
    return False


def _signature_lines(node: ast.FunctionDef | ast.AsyncFunctionDef) -> range:
    end_line = max(node.lineno, node.body[0].lineno - 1) if node.body else node.end_lineno or node.lineno
    return range(node.lineno, end_line + 1)


def _check_function_annotations(
    node: ast.FunctionDef | ast.AsyncFunctionDef,
    rel_path: str,
    in_class: bool,
) -> list[AuditFinding]:
    findings: list[AuditFinding] = []
    positional = [*node.args.posonlyargs, *node.args.args]
    missing_params: list[str] = []

    for index, arg in enumerate(positional):
        if in_class and index == 0 and arg.arg in ("self", "cls"):
            continue
        if arg.annotation is None:
            missing_params.append(arg.arg)

    for arg in node.args.kwonlyargs:
        if arg.annotation is None:
            missing_params.append(arg.arg)

    if node.args.vararg is not None and node.args.vararg.annotation is None:
        missing_params.append(f"*{node.args.vararg.arg}")
    if node.args.kwarg is not None and node.args.kwarg.annotation is None:
        missing_params.append(f"**{node.args.kwarg.arg}")

    if missing_params:
        findings.append(
            AuditFinding(
                severity="FAIL",
                source="audit-ast",
                path=rel_path,
                line=node.lineno,
                code="ANN001",
                message=f"Function '{node.name}' missing parameter annotation(s): {', '.join(missing_params)}",
            )
        )

    if node.returns is None:
        findings.append(
            AuditFinding(
                severity="FAIL",
                source="audit-ast",
                path=rel_path,
                line=node.lineno,
                code="ANN201",
                message=f"Function '{node.name}' missing return type annotation",
            )
        )

    return findings


def _walk_ast_findings(
    node: ast.AST,
    rel_path: str,
    changed_lines: set[int],
    in_class: bool,
    findings: list[AuditFinding],
) -> None:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        if any(line in changed_lines for line in _signature_lines(node)):
            findings.extend(_check_function_annotations(node, rel_path, in_class))
        for child in node.body:
            _walk_ast_findings(child, rel_path, changed_lines, False, findings)
        return

    if isinstance(node, ast.ClassDef):
        for child in node.body:
            _walk_ast_findings(child, rel_path, changed_lines, True, findings)
        return

    if isinstance(node, ast.ExceptHandler) and node.lineno in changed_lines:
        if node.type is None:
            findings.append(
                AuditFinding(
                    severity="FAIL",
                    source="audit-ast",
                    path=rel_path,
                    line=node.lineno,
                    code="ERR001",
                    message="Bare 'except:' is prohibited",
                )
            )
        elif _is_empty_handler_body(node.body):
            findings.append(
                AuditFinding(
                    severity="FAIL",
                    source="audit-ast",
                    path=rel_path,
                    line=node.lineno,
                    code="ERR002",
                    message="Silent exception swallowing (empty except block)",
                )
            )

    if isinstance(node, ast.Lambda) and node.lineno in changed_lines and _is_empty_collection_lambda(node):
        findings.append(
            AuditFinding(
                severity="WARN",
                source="audit-ast",
                path=rel_path,
                line=node.lineno,
                code="WRK001",
                message="Empty collection lambda (lambda: [] / {}); prefer named factory or type param",
            )
        )

    if isinstance(node, ast.Call) and node.lineno in changed_lines:
        if isinstance(node.func, ast.Name) and node.func.id == "cast":
            findings.append(
                AuditFinding(
                    severity="WARN",
                    source="audit-ast",
                    path=rel_path,
                    line=node.lineno,
                    code="WRK002",
                    message="cast(...) used; verify it only isolates an untyped 3rd-party boundary",
                )
            )
        elif _is_untyped_type_adapter_call(node):
            findings.append(
                AuditFinding(
                    severity="WARN",
                    source="audit-ast",
                    path=rel_path,
                    line=node.lineno,
                    code="WRK003",
                    message="TypeAdapter(dict/list...) used; verify it is only at raw boundary, not masking known schema",
                )
            )

    if isinstance(node, ast.Name) and node.id == "Any" and node.lineno in changed_lines:
        findings.append(
            AuditFinding(
                severity="WARN",
                source="audit-ast",
                path=rel_path,
                line=node.lineno,
                code="WRK004",
                message="'Any' referenced; prefer concrete TypedDict/BaseModel/object where shape is known",
            )
        )

    for child in ast.iter_child_nodes(node):
        _walk_ast_findings(child, rel_path, changed_lines, in_class, findings)


def scan_python_source(
    source: str,
    rel_path: str,
    changed_lines: set[int],
) -> list[AuditFinding]:
    """Scan added/modified Python lines for strict-Python violations and workaround markers."""
    if not changed_lines:
        return []

    findings: list[AuditFinding] = []
    tree = ast.parse(source, filename=rel_path)
    _walk_ast_findings(tree, rel_path, changed_lines, False, findings)

    for tok in tokenize.generate_tokens(io.StringIO(source).readline):
        if tok.type != tokenize.COMMENT:
            continue
        line_no = tok.start[0]
        if line_no in changed_lines and _IGNORE_COMMENT_RE.search(tok.string):
            findings.append(
                AuditFinding(
                    severity="WARN",
                    source="audit-comment",
                    path=rel_path,
                    line=line_no,
                    code="WRK005",
                    message=f"Suppression comment ({tok.string.strip()}); verify boundary justification",
                )
            )

    return sorted(findings, key=lambda f: (f.path, f.line, f.code))


def _resolve_venv_tool(name: str) -> Path:
    candidates = [
        BACKEND_DIR / ".venv" / "Scripts" / f"{name}.exe",
        BACKEND_DIR / ".venv" / "bin" / name,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"Missing '{name}' in backend/.venv")


def run_pyright_check(files: list[str]) -> tuple[bool, str]:
    pyright_exe = _resolve_venv_tool("pyright")
    res = _run_command([str(pyright_exe), *files], BACKEND_DIR)
    output = (res.stdout or res.stderr).strip()
    return res.returncode == 0, output


def _normalize_to_backend_rel(raw_filename: str) -> str:
    path = Path(raw_filename)
    try:
        return path.resolve().relative_to(BACKEND_DIR.resolve()).as_posix()
    except ValueError:
        return raw_filename.replace("\\", "/")


def _is_object_list(value: object) -> TypeGuard[list[object]]:
    return isinstance(value, list)


def _is_object_dict(value: object) -> TypeGuard[dict[object, object]]:
    return isinstance(value, dict)


def run_ruff_check(
    changes: dict[str, set[int]],
    all_lines: bool,
) -> RuffResult:
    ruff_exe = _resolve_venv_tool("ruff")
    files = list(changes.keys())
    res = _run_command([str(ruff_exe), "check", "--output-format", "json", *files], BACKEND_DIR)
    raw_output = res.stdout.strip()
    if not raw_output:
        if res.returncode not in (0, 1):
            raise RuntimeError(f"ruff failed: {res.stderr.strip()}")
        return RuffResult(on_changed=[], pre_existing_count=0)

    decoded: object = json.loads(raw_output)
    if not _is_object_list(decoded):
        raise RuntimeError("Unexpected ruff JSON output format")

    on_changed: list[AuditFinding] = []
    pre_existing_count = 0

    for item in decoded:
        if not _is_object_dict(item):
            continue
        filename_obj = item.get("filename")
        code_obj = item.get("code")
        message_obj = item.get("message")
        location_obj = item.get("location")
        if not isinstance(filename_obj, str) or not _is_object_dict(location_obj):
            continue
        row_obj = location_obj.get("row")
        if type(row_obj) is not int:
            continue

        rel_path = _normalize_to_backend_rel(filename_obj)
        code = code_obj if isinstance(code_obj, str) else "RUFF"
        message = message_obj if isinstance(message_obj, str) else ""
        changed_lines = changes.get(rel_path, set())

        if all_lines or row_obj in changed_lines:
            on_changed.append(
                AuditFinding(
                    severity="FAIL",
                    source="ruff",
                    path=rel_path,
                    line=row_obj,
                    code=code,
                    message=message,
                )
            )
        else:
            pre_existing_count += 1

    return RuffResult(on_changed=on_changed, pre_existing_count=pre_existing_count)


def run_unit_tests() -> tuple[bool, str]:
    python_exe = _resolve_venv_tool("python")
    res = _run_command(
        [str(python_exe), "-m", "unittest", "discover", "-s", "tests", "-v"],
        BACKEND_DIR,
    )
    output = "\n".join(part for part in (res.stdout.strip(), res.stderr.strip()) if part)
    return res.returncode == 0, output


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Audit changed backend Python files.")
    parser.add_argument("--staged", action="store_true", help="Audit staged changes only.")
    parser.add_argument("--skip-tests", action="store_true", help="Skip unit tests.")
    parser.add_argument(
        "--strict-warnings",
        action="store_true",
        help="Return non-zero exit code when workaround warnings are found.",
    )
    parser.add_argument(
        "--all-lines",
        action="store_true",
        help="Fail on ruff diagnostics across entire modified files instead of changed lines only.",
    )
    args = parser.parse_args(argv)

    changes = collect_changed_python_files(staged_only=bool(args.staged))
    if not changes:
        scope = "staged " if args.staged else ""
        print(f"No {scope}backend Python changes to audit.")
        return 0

    print(f"Auditing {len(changes)} Python file(s):")
    for rel_path, lines in changes.items():
        print(f"  - {rel_path} ({len(lines)} added/modified line(s))")

    has_fail = False
    warnings: list[AuditFinding] = []
    failures: list[AuditFinding] = []

    print("\n[1/4] Running pyright (strict)...")
    pyright_ok, pyright_out = run_pyright_check(list(changes.keys()))
    print(pyright_out or "OK")
    if not pyright_ok:
        has_fail = True

    print("\n[2/4] Running ruff...")
    ruff_res = run_ruff_check(changes, all_lines=bool(args.all_lines))
    failures.extend(ruff_res.on_changed)
    if ruff_res.on_changed:
        has_fail = True
    print(
        f"ruff: {len(ruff_res.on_changed)} issue(s) on target lines"
        + (f", {ruff_res.pre_existing_count} pre-existing on untouched lines" if ruff_res.pre_existing_count else "")
    )

    print("\n[3/4] Scanning diff for workarounds & strict-Python smells...")
    for rel_path, changed_lines in changes.items():
        source = (BACKEND_DIR / rel_path).read_text(encoding="utf-8")
        for finding in scan_python_source(source, rel_path, changed_lines):
            if finding.severity == "FAIL":
                failures.append(finding)
                has_fail = True
            else:
                warnings.append(finding)

    for finding in failures:
        print(f"  [FAIL] {finding.path}:{finding.line} [{finding.source}/{finding.code}] {finding.message}")
    for finding in warnings:
        print(f"  [WARN] {finding.path}:{finding.line} [{finding.source}/{finding.code}] {finding.message}")
    if not failures and not warnings:
        print("  Clean (0 AST/workaround findings).")

    if not args.skip_tests:
        print("\n[4/4] Running unit tests...")
        tests_ok, tests_out = run_unit_tests()
        print(tests_out)
        if not tests_ok:
            has_fail = True
    else:
        print("\n[4/4] Unit tests skipped.")

    if has_fail or (args.strict_warnings and warnings):
        print("\nAUDIT RESULT: FAILED")
        return 1

    print(f"\nAUDIT RESULT: PASSED ({len(warnings)} warning(s) to review)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
