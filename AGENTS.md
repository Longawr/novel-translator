# Project Rules

## Repository Scope

- **Backend (`backend/`):** Strict Python, FastAPI, Pydantic, SQLite, and parser rules live in `backend/AGENTS.md`. Read and follow `backend/AGENTS.md` before modifying any file under `backend/`.
- **Frontend (`frontend/`):** React, Vite, Tailwind CSS, and TypeScript UI (`frontend/package.json`); no separate `AGENTS.md` rules yet.

## Python Change Audit

After creating or modifying Python files under `backend/`, verify changes before finishing:

- **Run Audit Script:** Execute `.\audit-changes.ps1` from the repo root (use `-StrictWarnings` to fail on workaround warnings as well).
- **Pre-commit Hook:** Tracked in `.githooks/pre-commit` (runs `.\audit-changes.ps1 -Staged` when `backend/*.py` files are staged). On a fresh clone, enable it with `git config core.hooksPath .githooks`.
- **Virtual Environment:** Always invoke Python tools via `backend\.venv\Scripts\` rather than global `python` or `pyright`.
