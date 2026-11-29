#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "============================================================"
echo "  FlowChip Studio - Local Agent 一键启动 (macOS / Linux)"
echo "============================================================"

VENV_PY="$ROOT_DIR/.venv/bin/python"
if [ ! -x "$VENV_PY" ]; then
    echo "[1/3] 首次运行，正在创建 Python 虚拟环境..."
    python3 -m venv "$ROOT_DIR/.venv"
fi

if ! "$VENV_PY" -c "import fastapi, uvicorn, shapely, ezdxf" >/dev/null 2>&1; then
    echo "[2/3] 正在安装后端依赖 (requirements.txt)..."
    "$VENV_PY" -m pip install --disable-pip-version-check -r requirements.txt
fi

echo "[3/3] 正在启动 FlowChip Local Agent (http://127.0.0.1:18765)..."
exec "$VENV_PY" -m backend.local_launcher "$@"
