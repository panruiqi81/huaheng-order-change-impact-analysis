#!/usr/bin/env bash
# 启动订单变更协同系统（Linux / macOS）
# 用法：./run.sh [端口] [modelscope|deepseek|harness|ollama|fake]
set -euo pipefail
cd "$(dirname "$0")"
PORT="${1:-8000}"
if [ -n "${2:-}" ]; then export OC_MODEL_GATEWAY="$2"; fi
echo "正在启动订单变更协同系统 -> http://127.0.0.1:${PORT}/"
if python3 -c "import uvicorn, fastapi" >/dev/null 2>&1; then
  exec python3 -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT}"
else
  echo "未检测到 uvicorn，已自动切换至标准库内置服务模式启动..."
  exec python3 standalone_server.py --host 127.0.0.1 --port "${PORT}"
fi
