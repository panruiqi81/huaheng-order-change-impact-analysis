"""REST API 与企业订单变更协同系统入口。

运行（mvp/ 目录下）：
    python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
容器公网环境（如魔搭创空间）：
    由根目录 app.py 挂载 Gradio 6 容器网关兼容层并监听 0.0.0.0:7860
"""

from __future__ import annotations

import os
import json
from fastapi.responses import StreamingResponse
import threading
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from oc_checker.constants import LEVEL_LABEL, RULES_VERSION  # noqa: E402
from oc_checker.rules import evaluate  # noqa: E402
from eval.cases import CASES  # noqa: E402

from . import MVP_ROOT, MVP_VERSION, PROMPT_VERSION
from .agent import load_scenario, run_agent
from .facts import load_facts
from .gateway import GatewayError, ModelGateway, detect_kind, has_local_transformers
from .store import ReviewError, RunStore
from .workspace_service import (
    WorkspaceValidationError,
    analyze_workspace_order,
    ask_workspace_assistant,
    list_recent_calls,
    list_workspace_confirmations,
    save_workspace_confirmation,
    validate_ask_question,
)

app = FastAPI(title="订单变更影响分析与待确认沟通系统", version=MVP_VERSION)

STATIC_DIR = MVP_ROOT / "static"

_gateway_lock = threading.Lock()
_gateway: ModelGateway | None = None
_gateway_error: str | None = None
_store = RunStore()


def get_gateway() -> ModelGateway | None:
    global _gateway, _gateway_error
    with _gateway_lock:
        if _gateway is None and _gateway_error is None:
            try:
                _gateway = ModelGateway()
            except GatewayError as exc:
                _gateway_error = str(exc)
        return _gateway


class CheckRequest(BaseModel):
    order_id: str = Field(default="O-202610-001", min_length=1)
    scenario: str | None = None


class ReviewRequest(BaseModel):
    task_id: str
    reviewer: str = Field(min_length=1)
    decision: str
    note: str = ""


class WorkspaceAnalyzeRequest(BaseModel):
    order_id: str = ""
    order_meta: dict[str, Any] = Field(default_factory=dict)
    tables: dict[str, Any] = Field(default_factory=dict)
    errors: list[str] = Field(default_factory=list)


class WorkspaceAskRequest(BaseModel):
    question: str = ""
    order_id: str = ""
    order_meta: dict[str, Any] = Field(default_factory=dict)
    tables: dict[str, Any] = Field(default_factory=dict)
    errors: list[str] = Field(default_factory=list)
    history: list[dict[str, Any]] = Field(default_factory=list)
    scope: str = "single"


class WorkspaceConfirmRequest(BaseModel):
    order_id: str = ""
    reviewer: str = ""
    dept: str = ""
    decision: str = ""
    note: str = ""
    overall_status: str = ""


@app.get("/api/health")
def health():
    gw = get_gateway()
    return {
        "status": "ok",
        "mvp_version": MVP_VERSION,
        "verified_stream": True,
        "prompt_version": PROMPT_VERSION,
        "rules_version": RULES_VERSION,
        "gateway": gw.kind if gw else None,
        "model": gw.model if gw else None,
        "gateway_error": _gateway_error,
        "detected_kind": detect_kind(),
        "local_transformers": has_local_transformers(),
    }


# ---- 显式静态资源路由（确保挂载 Gradio 根路由时静态资源仍可直达） ----
@app.get("/index.html", include_in_schema=False)
@app.get("/workspace.html", include_in_schema=False)
def serve_workspace_html():
    return FileResponse(STATIC_DIR / "index.html", media_type="text/html; charset=utf-8")


@app.get("/styles.css", include_in_schema=False)
def serve_styles_css():
    return FileResponse(STATIC_DIR / "styles.css", media_type="text/css; charset=utf-8")


@app.get("/app.js", include_in_schema=False)
def serve_app_js():
    return FileResponse(STATIC_DIR / "app.js", media_type="application/javascript; charset=utf-8")


@app.get("/engine.js", include_in_schema=False)
def serve_engine_js():
    return FileResponse(STATIC_DIR / "engine.js", media_type="application/javascript; charset=utf-8")


# ---- 企业通用工作台接口 ----
@app.post("/api/workspace/analyze")
def workspace_analyze(req: WorkspaceAnalyzeRequest):
    try:
        return analyze_workspace_order(req.model_dump(), get_gateway())
    except WorkspaceValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/workspace/ask")
def workspace_ask(req: WorkspaceAskRequest):
    try:
        return ask_workspace_assistant(req.model_dump(), get_gateway())
    except WorkspaceValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/workspace/ask-stream")
def verified_stream(req: WorkspaceAskRequest):
    # Validate fast before opening the stream so invalid inputs still return HTTP 422.
    try:
        validate_ask_question(req.question)
    except WorkspaceValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    payload = req.model_dump()
    gw = get_gateway()

    def events():
        yield json.dumps({"stage": "正在核算订单台账与业务规则…"}, ensure_ascii=False) + "\n"
        yield json.dumps({"stage": "正在调用智能模型生成答复并执行红线校验…"}, ensure_ascii=False) + "\n"
        try:
            result = ask_workspace_assistant(payload, gw)
        except WorkspaceValidationError as exc:
            yield json.dumps({"error": str(exc)}, ensure_ascii=False) + "\n"
            return
        text = result.pop("answer", "")
        yield json.dumps({"stage": "校验通过，正在输出答复…"}, ensure_ascii=False) + "\n"
        for i in range(0, len(text), 32):
            yield json.dumps({"part": text[i:i + 32]}, ensure_ascii=False) + "\n"
        yield json.dumps({"done": result}, ensure_ascii=False) + "\n"

    return StreamingResponse(events(), media_type="application/x-ndjson",
                             headers={"X-Accel-Buffering": "no"})


@app.post("/api/workspace/confirm")
def workspace_confirm(req: WorkspaceConfirmRequest):
    try:
        return save_workspace_confirmation(req.model_dump())
    except WorkspaceValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/api/workspace/confirmations")
def workspace_confirmations():
    return list_workspace_confirmations()


@app.get("/api/workspace/calls")
def workspace_calls():
    return list_recent_calls()


# ---- 原有评估与回归接口（保持完整兼容） ----
@app.get("/api/facts")
def facts():
    return list(load_facts().values())


@app.get("/api/scenarios")
def scenarios():
    return [{"id": c.id, "title": c.title, "expect": c.expect, "path": c.path} for c in CASES]


@app.post("/api/check")
def check(req: CheckRequest):
    try:
        snap, scenario_id = load_scenario(req.scenario)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    result = evaluate(snap, req.order_id)
    result["scenario"] = scenario_id
    result["level_label"] = LEVEL_LABEL.get(result["overall_status"], result["overall_status"])
    return result


@app.post("/api/agent/run")
def agent_run(req: CheckRequest):
    try:
        return run_agent(req.order_id, req.scenario, get_gateway(), _store)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/api/agent/runs/{task_id}")
def agent_run_get(task_id: str):
    run = _store.get(task_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"运行记录不存在：{task_id}")
    return run


@app.get("/api/agent/runs")
def agent_run_list():
    out = []
    for tid in _store.list_ids():
        run = _store.get(tid)
        if run:
            out.append({"task_id": tid, "order_id": run["order_id"], "scenario": run["scenario"],
                        "status": run["status"], "generated_at": run["task"]["generated_at"]})
    return out


@app.post("/api/review")
def review(req: ReviewRequest):
    try:
        return _store.review(req.task_id, req.reviewer, req.decision, req.note)
    except ReviewError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


if os.environ.get("OC_ENTERPRISE") == "1":
    from .enterprise import install
    install(app)
else:
    @app.get("/api/mode")
    def public_mode():
        return {"enterprise": False}

    @app.get("/readyz")
    def ready():
        return {"status": "ready", "enterprise": False}

    from fastapi.middleware.cors import CORSMiddleware
    app.add_middleware(
        CORSMiddleware, allow_origins=["https://panruiqi81.github.io"],
        allow_methods=["POST", "GET"], allow_headers=["Content-Type", "X-OC"]
    )
    if os.getenv("OC_PUBLIC_DEMO") == "1":
        from fastapi.responses import JSONResponse

        @app.middleware("http")
        async def limit_demo(request, call_next):
            if request.url.path.startswith("/api/") and request.url.path not in {
                "/api/health", "/api/mode", "/api/workspace/analyze", "/api/workspace/ask", "/api/workspace/ask-stream",
            }:
                return JSONResponse({"detail": "演示站仅支持核算和问答"}, 403)
            return await call_next(request)


if os.environ.get("OC_MOUNT_GRADIO") != "1":
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
