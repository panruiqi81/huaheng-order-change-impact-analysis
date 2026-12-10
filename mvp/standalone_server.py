"""零第三方依赖备用启动器（纯 Python 标准库 HTTP + API 服务）。

当运行环境尚未安装 fastapi/uvicorn 时，可直接运行：
    python standalone_server.py --port 8000
提供与 FastAPI 完全一致的工作台静态资源与 /api/* 业务接口。
"""

from __future__ import annotations

import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from app import MVP_ROOT, MVP_VERSION, PROMPT_VERSION  # noqa: E402
from app.gateway import GatewayError, ModelGateway, detect_kind  # noqa: E402
from app.workspace_service import (  # noqa: E402
    WorkspaceValidationError,
    analyze_workspace_order,
    ask_workspace_assistant,
    list_recent_calls,
    list_workspace_confirmations,
    save_workspace_confirmation,
)
from oc_checker.constants import RULES_VERSION  # noqa: E402

STATIC_DIR = MVP_ROOT / "static"
_GW: ModelGateway | None = None
_GW_ERR: str | None = None
_GW_INIT = False


def _get_gw() -> ModelGateway | None:
    global _GW, _GW_ERR, _GW_INIT
    if not _GW_INIT:
        _GW_INIT = True
        try:
            _GW = ModelGateway()
        except GatewayError as exc:
            _GW_ERR = str(exc)
    return _GW


class WorkspaceHTTPHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def _send_json(self, status: int, payload: object) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            gw = _get_gw()
            self._send_json(200, {
                "status": "ok",
                "mvp_version": MVP_VERSION,
                "prompt_version": PROMPT_VERSION,
                "rules_version": RULES_VERSION,
                "gateway": gw.kind if gw else None,
                "model": gw.model if gw else None,
                "gateway_error": _GW_ERR,
                "detected_kind": detect_kind(),
            })
            return
        if parsed.path == "/api/workspace/calls":
            self._send_json(200, list_recent_calls())
            return
        if parsed.path == "/api/workspace/confirmations":
            self._send_json(200, list_workspace_confirmations())
            return
        super().do_GET()

    def do_POST(self):  # noqa: N802
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(422, {"detail": "请求 JSON 格式不正确"})
            return

        try:
            if parsed.path == "/api/workspace/analyze":
                self._send_json(200, analyze_workspace_order(body, _get_gw()))
                return
            if parsed.path == "/api/workspace/ask":
                self._send_json(200, ask_workspace_assistant(body, _get_gw()))
                return
            if parsed.path == "/api/workspace/confirm":
                self._send_json(200, save_workspace_confirmation(body))
                return
        except WorkspaceValidationError as exc:
            self._send_json(422, {"detail": str(exc)})
            return

        self._send_json(404, {"detail": "接口不存在"})


def main() -> None:
    parser = argparse.ArgumentParser(description="订单变更协同系统独立启动器")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    gw = _get_gw()
    print(f"订单变更协同系统已启动: http://{args.host}:{args.port}/")
    print(f"智能服务通道: {gw.kind + ' (' + gw.model + ')' if gw else '未配置（规则模式运行）'}")
    server = ThreadingHTTPServer((args.host, args.port), WorkspaceHTTPHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
