#!/usr/bin/env bash
# 启动华衡订单变更 Agent 工作台（Linux / macOS）
# 用法：./run.sh [端口] [harness|deepseek|ollama|fake]
set -euo pipefail
cd "$(dirname "$0")"
PORT="${1:-8000}"
if [ -n "${2:-}" ]; then export OC_MODEL_GATEWAY="$2"; fi
echo "工作台：http://127.0.0.1:${PORT}/  接口文档：http://127.0.0.1:${PORT}/docs"
exec python3 -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT}"