"""REST API 与工作台入口。

运行（mvp/ 目录下）：
    python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
接口契约见 docs/系统架构设计.md 第 5 节；自动文档 /docs。
"""

from __future__ import annotations

import threading

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from oc_checker.constants import LEVEL_LABEL, RULES_VERSION  # noqa: E402
from oc_checker.models import load_snapshot  # noqa: E402
from oc_checker.rules import evaluate  # noqa: E402
from eval.cases import CASES  # noqa: E402

from . import MVP_ROOT, MVP_VERSION, PROMPT_VERSION
from .agent import BASE_SNAPSHOT, load_scenario, run_agent
from .facts import load_facts
from .gateway import GatewayError, ModelGateway, detect_kind
from .store import ReviewError, RunStore

app = FastAPI(title="华衡智造 · 订单变更影响分析与待确认沟通智能体", version=MVP_VERSION)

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


@app.get("/api/health")
def health():
    gw = get_gateway()
    return {
        "status": "ok",
        "mvp_version": MVP_VERSION,
        "prompt_version": PROMPT_VERSION,
        "rules_version": RULES_VERSION,
        "gateway": gw.kind if gw else None,
        "model": gw.model if gw else None,
        "gateway_error": _gateway_error,
        "detected_kind": detect_kind(),
    }


@app.get("/api/facts")
def facts():
    return list(load_facts().values())


@app.get("/api/scenarios")
def scenarios():
    return [{"id": c.id, "title": c.title, "expect": c.expect, "path": c.path} for c in CASES]


@app.post("/api/check")
def check(req: CheckRequest):
    """纯规则核对（不调用模型）。"""
    try:
        snap, scenario_id = load_scenario(req.scenario)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    result = evaluate(snap, req.order_id)
    result["scenario"] = scenario_id
    result["level_label"] = LEVEL_LABEL.get(result["overall_status"], result["overall_status"])
    return result


@app.post("/api/agent/run")
def agent_run(req: CheckRequest):
    """完整 Agent 闭环；模型故障/脏数据返回 200 + status=转人工（f32）。"""
    try:
        return run_agent(req.order_id, req.scenario, get_gateway(), _store)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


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
        raise HTTPException(status_code=409, detail=str(exc))


app.mount("/", StaticFiles(directory=MVP_ROOT / "static", html=True), name="static")