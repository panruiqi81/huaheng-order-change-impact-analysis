"""Agent 工作流编排：规则工具调用 → 事实检索 → 影响解读 → 沟通草稿 → 红线校验 → 人工闸门。

关键行为（与架构文档第 4 节一致）：
- 规则结论为 MANUAL_REVIEW 时不调用模型，整次转人工（f32）；
- 解读/草稿未通过确定性红线校验时重试一次，仍违规则废弃并整次转人工；
- 模型故障（GatewayError）整次转人工，保留规则结果供人工使用，不做缓存兜底；
- 自查调用只是第二意见，失败不影响运行状态。
"""

from __future__ import annotations

import json
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from oc_checker.constants import MANUAL_REVIEW  # noqa: E402
from oc_checker.models import load_snapshot  # noqa: E402
from oc_checker.rules import evaluate  # noqa: E402
from eval.cases import BY_ID, materialize  # noqa: E402  (prototype/eval)

from . import PROTO_ROOT, prompts
from .audit import bind_agent_task
from .facts import collect_fact_ids, format_facts, retrieve
from .gateway import GatewayError, ModelGateway
from .redlines import allowed_numbers, check_draft, check_explanation
from .store import RunStore

BASE_SNAPSHOT = PROTO_ROOT / "data" / "base"


def load_scenario(scenario: str | None):
    """scenario 为空或 TC-01 用基准快照；其余用例复用原型评估集派生。"""
    if not scenario or scenario in ("base", "TC-01"):
        return load_snapshot(BASE_SNAPSHOT), "TC-01"
    case = BY_ID.get(scenario)
    if case is None:
        raise ValueError(f"未知用例：{scenario}")
    dest = Path(tempfile.mkdtemp(prefix="oc_scenario_"))
    materialize(case, dest)
    return load_snapshot(dest), case.id


def _parse_json(text: str):
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.M)
    start = min((i for i in (cleaned.find("["), cleaned.find("{")) if i >= 0), default=-1)
    if start < 0:
        raise ValueError("输出中未找到 JSON")
    return json.loads(cleaned[start:])


def run_agent(order_id: str, scenario: str | None, gateway: ModelGateway | None,
              store: RunStore) -> dict:
    snap, scenario_id = load_scenario(scenario)
    rules_result = evaluate(snap, order_id)
    now = datetime.now(timezone.utc)
    gw_info = {"gateway": gateway.kind, "model": gateway.model} if gateway else {"gateway": None, "model": None}
    task = bind_agent_task(snap, order_id, now, gw_info)

    run = {
        "task": task,
        "scenario": scenario_id,
        "order_id": order_id,
        "rules_result": rules_result,
        "retrieved_facts": [],
        "explanation": None,
        "drafts": [],
        "self_check": None,
        "calls": [],
        "status": "转人工",
        "manual_review_reasons": [],
        "review": None,
    }

    # ---- 闸门 0：脏数据 / 缺失输入 / 模型通道不可用 → 不调用模型 ----
    if rules_result["overall_status"] == MANUAL_REVIEW:
        run["manual_review_reasons"] = list(rules_result.get("manual_review_reasons", [])) or ["规则核对转人工"]
        store.save(run)
        return run
    if gateway is None:
        run["manual_review_reasons"] = ["模型通道不可用，本次解读与草稿未生成；规则核对结果可供人工使用。"]
        store.save(run)
        return run

    facts = retrieve(collect_fact_ids(rules_result))
    facts_text = format_facts(facts)
    retrieved_ids = [f["id"] for f in facts]
    allowed = allowed_numbers(rules_result, facts)
    run["retrieved_facts"] = facts
    task_id = task["task_id"]

    def call(purpose: str, user: str) -> dict:
        rec = gateway.complete(purpose, prompts.SYSTEM_COMMON, user, task_id)
        run["calls"].append({"purpose": purpose, **{k: rec[k] for k in
                            ("call_id", "started_at", "duration_ms", "ok", "prompt_sha256", "response_sha256")}})
        return rec

    # ---- 调用① 影响解读 ----
    try:
        rec = call("explanation", prompts.explanation_prompt(order_id, rules_result, facts_text))
        text = rec["text"]
        violations = check_explanation(text, retrieved_ids, allowed)
        if violations:
            rec = call("explanation", prompts.explanation_prompt(order_id, rules_result, facts_text)
                       + prompts.RETRY_NOTE.format(violations="；".join(violations)))
            text = rec["text"]
            violations = check_explanation(text, retrieved_ids, allowed)
        run["explanation"] = {
            "text": text,
            "citations": [c for c in re.findall(r"case-huaheng-f\d{2}", text) if c in retrieved_ids],
            "redline_check": "pass" if not violations else violations,
            "accepted": not violations,
        }
        if violations:
            run["manual_review_reasons"].append("影响解读两次未通过红线校验：" + "；".join(violations))
            store.save(run)
            return run
    except GatewayError as exc:
        run["manual_review_reasons"].append(f"模型故障，解读未生成：{exc}")
        store.save(run)
        return run

    # ---- 调用② 分对象沟通草稿 ----
    pending = rules_result.get("pending", [])
    if pending:
        try:
            user = prompts.drafts_prompt(order_id, pending, rules_result.get("confirmed", []), facts_text)
            rec = call("drafts", user)
            drafts = _parse_json(rec["text"])
            if not isinstance(drafts, list):
                raise ValueError("草稿输出不是 JSON 数组")
            valid_ids = {p["id"] for p in pending}
            first_round = [(d, check_draft(d, retrieved_ids, allowed)) for d in drafts
                           if isinstance(d, dict) and d.get("pending_id") in valid_ids]
            violators = [(d, v) for d, v in first_round if v]
            final = {d["pending_id"]: (d, v) for d, v in first_round if not v}
            if violators:
                note = "；".join(f"{d.get('pending_id')}: {'、'.join(v)}" for d, v in violators)
                rec = call("drafts", user + prompts.RETRY_NOTE.format(violations=note))
                retry_drafts = _parse_json(rec["text"])
                retry_map = {d.get("pending_id"): d for d in retry_drafts if isinstance(d, dict)}
                for d, _ in violators:
                    nd = retry_map.get(d.get("pending_id"), d)
                    final[nd.get("pending_id")] = (nd, check_draft(nd, retrieved_ids, allowed))
            checked = list(final.values())
            discarded = []
            for d, v in checked:
                d["redline_check"] = "pass" if not v else v
                d["accepted"] = not v
                run["drafts"].append(d)
                if v:
                    discarded.append(f"{d.get('pending_id')}: {'、'.join(v)}")
            missing = valid_ids - {d.get("pending_id") for d in run["drafts"]}
            if missing:
                discarded.append(f"缺少草稿：{sorted(missing)}")
            if discarded:
                run["manual_review_reasons"].append("草稿红线校验未通过或缺失，整次转人工：" + "；".join(discarded))
                store.save(run)
                return run
        except (GatewayError, ValueError, KeyError, TypeError) as exc:
            run["manual_review_reasons"].append(f"草稿生成失败，整次转人工：{exc}")
            store.save(run)
            return run

        # ---- 调用③ 红线自查（advisory，失败不影响状态） ----
        try:
            rec = call("self_check", prompts.self_check_prompt(run["drafts"]))
            run["self_check"] = _parse_json(rec["text"])
        except (GatewayError, ValueError) as exc:
            run["self_check"] = {"verdict": "unavailable", "issues": [str(exc)]}

    run["status"] = "待人工复核"
    store.save(run)
    return run