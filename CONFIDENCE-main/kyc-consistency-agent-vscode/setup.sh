#!/usr/bin/env bash
# One-time setup on macOS / Linux: creates .venv and installs packages.
set -e
cd "$(dirname "$0")"
PY=""
for v in python3.12 python3.13 python3.11 python3; do
  if command -v "$v" >/dev/null 2>&1; then PY="$v"; break; fi
done
echo "Using: $PY ($($PY --version))"
[ -d .venv ] || "$PY" -m venv .venv
./.venv/bin/python -m pip install --upgrade pip
./.venv/bin/python -m pip install -r requirements.txt
[ -f .env ] || cp .env.example .env
echo "Setup complete. Start with: ./.venv/bin/python run.py  (or press F5 in VS Code)"
