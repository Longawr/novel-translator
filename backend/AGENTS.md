# Backend Rules (Python / FastAPI)

## Strict Python

All Python code under `backend/` must pass `pyright` in strict mode (`typeCheckingMode = "strict"` in `backend/pyproject.toml`) and `ruff` on changed lines:

- **Full Type Annotations:** Annotate all function and method parameters, return types (including `-> None`), class attributes, and non-trivial variables.
- **Strict Type Safety:**
  - Avoid `Any` unless isolating an untyped third-party library at the boundary; prefer `dataclass`, `TypedDict`, or Pydantic `BaseModel` whenever data shape is known (including FastAPI endpoint response schemas in `app/schemas.py`).
  - Narrow `Optional[T]` / `T | None` values explicitly before attribute access or indexing.
  - Use explicit, accurate generic collections (`list[str]`, `dict[str, str]`, `Sequence[...]`, `Mapping[...]`) rather than bare `list`, `dict`, or `tuple`.
- **Shared Boundaries & Schemas:** Place shared `TypedDict`s, response schemas, and untyped third-party `Protocol` wrappers (such as `app/core/opencc_converter.py`) in one module instead of duplicating definitions across files.
- **Pydantic & SQLite Conventions:**
  - Use `Model.model_validate(...)` instead of `Model(**dict(row))`.
  - Annotate SQLite connections as `aiosqlite.Connection` and materialize `fetchall()` with `list(...)` before `reversed()`.
  - Explicitly narrow `fetchone()` and `cur.lastrowid`; raise `HTTPException(status_code=500, ...)` consistently on unexpected `None` results rather than mixing silent defaults and errors.
- **Raw Input Narrowing:** Use `TypeGuard` helpers and module-level `TypeAdapter[dict[str, object]]` only at raw JSON/untrusted boundaries; never instantiate `TypeAdapter` inside loops.
- **Explicit Errors & Invariants:** Never use bare `except:` or silently swallow exceptions. Validate inputs and enforce edge-case invariants explicitly.

## Refactor & Parser Safety

- When refactoring parsers or text utilities (such as Chinese numeral parsing, EPUB extraction, or chunking), preserve existing input variants (for example, digit-sequence numerals like `"二三"` / `"一〇五"`), keep docstrings aligned with edge-case behavior, and add regression unit tests under `backend/tests/`.

## Verification & Workaround Policy

- **Targeted Audit Scope:** Run the repo-root audit script (see root `AGENTS.md`) or `.\.venv\Scripts\python.exe scripts/audit_changes.py` inside `backend/` so `pyright` strict checks target changed files rather than failing on untouched legacy `app/core/llm_client.py` (which has pre-existing `reportUnknown*` diagnostics).
- **No Unjustified Workarounds:** Do not introduce `# type: ignore`, `# pyright: ignore`, `# noqa`, `Any`, `cast(...)`, `TypeAdapter(dict/list...)`, or `lambda: []`/`{}` unless isolating an untyped third-party library at the boundary.
- **Test Coverage:** Add or update unit tests under `backend/tests/` whenever modifying core parsing, cleaning, dictionary, or audit logic.
