"""通用企业工作台后端服务层（纯标准库实现，供 FastAPI 与独立 HTTP 服务共用）。

提供三项核心在线能力：
1. 自定义订单与台账的规则核对 + 真实大模型影响解读与沟通草稿生成 (/api/workspace/analyze)
2. 基于当前台账上下文的真实大模型自由业务问答 + 严格防幻觉拒答 (/api/workspace/ask)
3. 人工确认归档与最近模型调用记录查询 (/api/workspace/confirm, /api/workspace/calls)
"""

from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import threading

from oc_checker import models as oc_models  # noqa: E402
from oc_checker.rules import evaluate as oc_evaluate  # noqa: E402

from . import MVP_ROOT
from .gateway import GatewayError, ModelGateway
from .redlines import _forbidden_hits as forbidden_hits

MAX_QUESTION_LEN = 1000
MAX_ORDER_ID_LEN = 64

_calls_lock = threading.Lock()
_recent_calls: deque[dict] = deque(maxlen=50)
_confirm_lock = threading.Lock()


class WorkspaceValidationError(Exception):
    """前端输入不合法（空输入、超长输入、字段格式错误），映射为 HTTP 422 友好提示。"""


def record_call(entry: dict) -> None:
    with _calls_lock:
        _recent_calls.appendleft(entry)


def list_recent_calls(limit: int = 20) -> list[dict]:
    with _calls_lock:
        return list(_recent_calls)[: max(1, min(limit, 50))]


def _norm_str(row: dict, key: str, default: str = "") -> str:
    val = row.get(key)
    if val is None:
        return default
    s = str(val).strip()
    return s if s else default


def build_snapshot_from_tables(tables: dict | None, extra_errors: list[str] | None = None) -> oc_models.Snapshot:
    tables = tables or {}
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    today = now_iso[:10]
    snap = oc_models.Snapshot(root=Path("."), errors=list(extra_errors or []))

    # 1. ERP 变更单
    erp_rows = []
    for r in tables.get("erp") or []:
        if r is None:
            erp_rows.append({"order_id": "", "qty": "非法行"})
            continue
        st = _norm_str(r, "status", "proposed")
        erp_rows.append({
            "order_id": _norm_str(r, "order_id"),
            "change_version": _norm_str(r, "change_version", "V1"),
            "qty": str(r.get("qty", "")).strip(),
            "due_date": _norm_str(r, "due_date", today),
            "status": st,
            "proposed_at": _norm_str(r, "proposed_at", now_iso),
            "entered_at": _norm_str(r, "entered_at", now_iso),
            "countersign_plan": _norm_str(r, "countersign_plan", "yes" if st != "proposed" else "no"),
            "countersign_sales": _norm_str(r, "countersign_sales", "yes" if st != "proposed" else "no"),
            "quality_approval": _norm_str(r, "quality_approval", "no"),
            "released_by": _norm_str(r, "released_by", "已签发" if st == "released" else ""),
            "released_at": _norm_str(r, "released_at", now_iso if st == "released" else ""),
        })
    snap.change_orders = oc_models._build(
        oc_models.ChangeOrder, "订单变更表", erp_rows, oc_models.ERP_SPECS, snap.errors
    )

    # 2. MES 排产
    mes_rows = []
    for r in tables.get("mes") or []:
        if r is None:
            mes_rows.append({"schedule_id": "", "qty": "非法行"})
            continue
        mes_rows.append({
            "schedule_id": _norm_str(r, "schedule_id", "S-01"),
            "order_id": _norm_str(r, "order_id"),
            "planned_version": _norm_str(r, "planned_version", "V1"),
            "qty": str(r.get("qty", "")).strip(),
            "line_id": _norm_str(r, "line_id", "L1"),
            "status": _norm_str(r, "status", "released"),
            "updated_at": _norm_str(r, "updated_at", now_iso),
        })
    snap.schedules = oc_models._build(
        oc_models.Schedule, "排产计划表", mes_rows, oc_models.MES_SPECS, snap.errors
    )

    # 3. 产线产能
    cap_rows = []
    for r in tables.get("cap") or []:
        if r is None:
            cap_rows.append({"line_id": "", "confirmed_capacity": "非法行"})
            continue
        cap_rows.append({
            "line_id": _norm_str(r, "line_id", "L1"),
            "window_start": _norm_str(r, "window_start", today),
            "window_end": _norm_str(r, "window_end", today),
            "confirmed_capacity": str(r.get("confirmed_capacity", 0)).strip(),
            "pending_overtime": str(r.get("pending_overtime", 0)).strip(),
        })
    snap.capacities = oc_models._build(
        oc_models.Capacity, "产能负荷表", cap_rows, oc_models.CAP_SPECS, snap.errors
    )

    # 4. WMS 库存
    wms_rows = []
    for r in tables.get("wms") or []:
        if r is None:
            wms_rows.append({"order_id": "", "available_qty": "非法行"})
            continue
        wms_rows.append({
            "order_id": _norm_str(r, "order_id"),
            "sku": _norm_str(r, "sku", "默认物料"),
            "batch_id": _norm_str(r, "batch_id"),
            "available_qty": str(r.get("available_qty", 0)).strip(),
            "wms_hold_status": _norm_str(r, "wms_hold_status", "released"),
            "recorded_at": _norm_str(r, "recorded_at", now_iso),
        })
    snap.inventories = oc_models._build(
        oc_models.Inventory, "库存批次表", wms_rows, oc_models.WMS_SPECS, snap.errors
    )

    # 5. QMS 质检
    qms_rows = []
    for r in tables.get("qms") or []:
        if r is None:
            qms_rows.append({"batch_id": "", "record_version": "非法行"})
            continue
        qms_rows.append({
            "batch_id": _norm_str(r, "batch_id"),
            "hold_status": _norm_str(r, "hold_status", "released"),
            "record_version": str(r.get("record_version", 1)).strip(),
            "effective_at": _norm_str(r, "effective_at", now_iso),
            "recorded_at": _norm_str(r, "recorded_at", now_iso),
            "signed_by": _norm_str(r, "signed_by", ""),
        })
    snap.holds = oc_models._build(
        oc_models.QualityHold, "质量检验表", qms_rows, oc_models.QMS_SPECS, snap.errors
    )

    return snap


def _fallback_texts(order_id: str, rr: dict) -> dict:
    """无模型通道或数据待补充时的自然中文说明（不带任何技术术语）。"""
    st = rr.get("overall_status")
    if st == "MANUAL_REVIEW":
        reasons = (rr.get("input_errors") or []) + (rr.get("manual_review_reasons") or [])
        msg = "；".join(reasons) if reasons else "缺少排产、产能或库存质检记录"
        return {
            "summary": f"订单 {order_id} 当前信息尚不完整（{msg}），请补充对应记录后再完成核对。",
            "customer_reply": f"您好，您提交的订单 {order_id} 变更需求已收到，我们正在核对现场排产与库存情况，确认后第一时间向您反馈。",
            "drafts": [],
        }

    ver = rr.get("version_check") or {}
    cap = rr.get("capacity_check") or {}
    scs = cap.get("scenarios") or []
    last_sc = scs[-1] if scs else {}
    gap = last_sc.get("gap") or 0

    parts = []
    if ver.get("approved_version"):
        parts.append(f"当前已生效版本为 {ver['approved_version']}")
    else:
        parts.append("当前尚无正式签发的生效版本")
    if ver.get("latest_version") and ver.get("latest_version") != ver.get("approved_version"):
        parts.append(f"新变更版本 {ver['latest_version']} 仍待会签确认")
    if gap > 0:
        parts.append(f"按 {last_sc.get('version')} 核算存在 {gap} 件缺口")
    else:
        parts.append("可用产能与合格库存可满足需求")

    drafts = []
    for p in rr.get("pending") or []:
        drafts.append({
            "pending_id": p["id"],
            "audience": p["owner"],
            "text": f"订单 {order_id} 待确认：{p['item']}。请{p['owner']}结合当前排产与库存情况确认处理意见。",
        })

    return {
        "summary": "，".join(parts) + "。",
        "customer_reply": (
            f"您好，订单 {order_id} 目前内部已确认的执行版本为 {ver.get('approved_version') or '待核定'}；"
            "新提交的变更需求正在同步核算产线产能与物料批次，确认后将由销售人员向您正式反馈，当前暂不作为最终交期承诺。"
            if (rr.get("pending") or [])
            else f"您好，订单 {order_id} 已按最新版本 {ver.get('approved_version')} 安排排产，产能与在库合格物料均已到位，正按计划正常推进。"
        ),
        "drafts": drafts,
    }


def _extract_json_obj(text: str) -> dict:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.M)
    idx = cleaned.find("{")
    ridx = cleaned.rfind("}")
    if idx < 0 or ridx <= idx:
        raise ValueError("模型未返回有效 JSON 对象")
    return json.loads(cleaned[idx : ridx + 1])


def analyze_workspace_order(payload: dict, gateway: ModelGateway | None) -> dict:
    order_id = str(payload.get("order_id") or "").strip()
    if not order_id:
        raise WorkspaceValidationError("请选择或输入需要分析的订单编号")
    if len(order_id) > MAX_ORDER_ID_LEN:
        raise WorkspaceValidationError(f"订单编号长度不能超过 {MAX_ORDER_ID_LEN} 个字符")

    tables = payload.get("tables")
    if not isinstance(tables, dict):
        raise WorkspaceValidationError("订单台账数据格式不正确")

    snap = build_snapshot_from_tables(tables, payload.get("errors"))
    rr = oc_evaluate(snap, order_id)
    fallback = _fallback_texts(order_id, rr)

    if rr["overall_status"] == "MANUAL_REVIEW" or gateway is None:
        return {
            "order_id": order_id,
            "rules_result": rr,
            "llm_used": False,
            "model": None,
            "gateway": None,
            **fallback,
            "calls": [],
        }

    slim_context = {
        "order_id": order_id,
        "meta": payload.get("order_meta") or {},
        "overall_status": rr["overall_status"],
        "version_check": rr.get("version_check"),
        "capacity_check": rr.get("capacity_check"),
        "quality_findings": rr.get("quality_findings"),
        "confirmed": rr.get("confirmed"),
        "pending": rr.get("pending"),
    }

    system_prompt = (
        "你是企业生产计划与订单协同专员。请根据给定的订单核对数据，输出简洁、自然、可直接用于日常办公的中文内容。\n"
        "严格遵守：\n"
        "1. 所有数量、缺口、产能、库存、版本号必须与给定数据完全一致，禁止重算或编造任何数字；\n"
        "2. 待批加班未获批前不能算入可用产能；冻结或待复检批次不能算入可用库存，也不能替质检人员下达放行决定；\n"
        "3. 对客户的回复只能同步已确认进展和“正在内部核实”事项，存在待确认项时不得承诺按期交货；\n"
        "4. 不要出现任何内部代码编号、规则代号或技术术语。"
    )
    user_prompt = (
        f"【工作台订单分析请求】\n"
        f"订单核对数据：\n{json.dumps(slim_context, ensure_ascii=False, indent=2)}\n\n"
        f"待确认事项JSON：\n{json.dumps(rr.get('pending') or [], ensure_ascii=False)}\n\n"
        "请只输出一个 JSON 对象，格式严格如下（不要带其他说明文字）：\n"
        "{\n"
        '  "summary": "80-150字的影响分析摘要，写明版本对齐情况、产能库存缺口及需要哪些岗位确认",\n'
        '  "customer_reply": "60-120字的客户沟通参考回复，语气礼貌自然，不作未经批准的交期承诺",\n'
        '  "drafts": [{"pending_id": "P1", "audience": "对应负责岗位", "text": "50-110字的内部协同确认消息"}]\n'
        "}"
    )

    calls = []
    try:
        rec = gateway.complete("workspace_analyze", system_prompt, user_prompt, task_id=f"WS-{order_id}")
        call_info = {
            "call_id": rec["call_id"],
            "purpose": "智能解读与沟通拟稿",
            "gateway": rec["gateway"],
            "model": rec["model"],
            "started_at": rec["started_at"],
            "duration_ms": rec["duration_ms"],
            "ok": rec["ok"],
        }
        record_call(call_info)
        calls.append(call_info)

        parsed = _extract_json_obj(rec["text"])
        summary = str(parsed.get("summary") or fallback["summary"]).strip()
        customer_reply = str(parsed.get("customer_reply") or fallback["customer_reply"]).strip()
        raw_drafts = parsed.get("drafts") if isinstance(parsed.get("drafts"), list) else []

        # 业务护栏检查：若模型误写了违规交期承诺或越权放行，回退对应单条为安全草稿
        if forbidden_hits(customer_reply):
            customer_reply = fallback["customer_reply"]

        fb_map = {d["pending_id"]: d for d in fallback["drafts"]}
        clean_drafts = []
        seen_ids = set()
        for d in raw_drafts:
            if not isinstance(d, dict):
                continue
            pid = str(d.get("pending_id") or "").strip()
            if pid not in fb_map or pid in seen_ids:
                continue
            seen_ids.add(pid)
            txt = str(d.get("text") or "").strip()
            if not txt or forbidden_hits(txt):
                clean_drafts.append(fb_map[pid])
            else:
                clean_drafts.append({
                    "pending_id": pid,
                    "audience": str(d.get("audience") or fb_map[pid]["audience"]).strip(),
                    "text": txt,
                })
        for pid, fbd in fb_map.items():
            if pid not in seen_ids:
                clean_drafts.append(fbd)

        return {
            "order_id": order_id,
            "rules_result": rr,
            "llm_used": True,
            "model": rec["model"],
            "gateway": rec["gateway"],
            "summary": summary,
            "customer_reply": customer_reply,
            "drafts": clean_drafts,
            "calls": calls,
        }
    except (GatewayError, ValueError, KeyError, TypeError) as exc:
        err_call = {
            "call_id": "err",
            "purpose": "智能解读与沟通拟稿",
            "gateway": gateway.kind,
            "model": gateway.model,
            "started_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "duration_ms": 0,
            "ok": False,
            "error": str(exc),
        }
        record_call(err_call)
        return {
            "order_id": order_id,
            "rules_result": rr,
            "llm_used": False,
            "model": gateway.model,
            "gateway": gateway.kind,
            "gateway_warning": f"智能生成服务暂不可用，已为您提供标准核对草稿（{exc}）",
            **fallback,
            "calls": [err_call],
        }


def ask_workspace_assistant(payload: dict, gateway: ModelGateway | None) -> dict:
    raw_q = payload.get("question")
    if raw_q is None or not str(raw_q).strip():
        raise WorkspaceValidationError("请输入需要咨询的问题")
    question = str(raw_q).strip()
    if len(question) > MAX_QUESTION_LEN:
        raise WorkspaceValidationError(f"输入内容过长（上限 {MAX_QUESTION_LEN} 字，当前 {len(question)} 字），请精简后再提交")

    # 检查纯无意义符号/控制字符输入，直接友好提示
    if not re.search(r"[\u4e00-\u9fffA-Za-z0-9]", question):
        raise WorkspaceValidationError("未能识别有效文字，请输入与订单版本、排产产能或库存批次相关的具体问题")

    order_id = str(payload.get("order_id") or "").strip()
    tables = payload.get("tables") if isinstance(payload.get("tables"), dict) else {}
    all_orders = sorted({
        str(r.get("order_id")).strip()
        for k in ("erp", "mes", "wms")
        for r in (tables.get(k) or [])
        if isinstance(r, dict) and str(r.get("order_id") or "").strip()
    })

    if not all_orders:
        context_block = "当前工作台状态：未加载任何订单数据。"
    else:
        snap = build_snapshot_from_tables(tables, payload.get("errors"))
        target_oid = order_id if order_id in all_orders else all_orders[0]
        evaluations = {}
        for oid in all_orders[:10]:
            evaluations[oid] = oc_evaluate(snap, oid)
        context_block = (
            f"当前选中订单：{target_oid}\n"
            f"已录入全部订单列表：{', '.join(all_orders)}\n"
            f"原始台账数据：{json.dumps(tables, ensure_ascii=False)}\n"
            f"系统核算结果：{json.dumps(evaluations, ensure_ascii=False)}"
        )

    if gateway is None:
        raise WorkspaceValidationError("当前环境未连接大模型服务，请在系统设置中配置模型密钥或启动本地模型服务")

    system_prompt = (
        "你是企业订单变更协同系统的智能业务助手，负责根据当前台账与核算数据回答用户的业务咨询。\n"
        "请严格遵守以下准则：\n"
        "1. 只依据下方提供的【当前台账与核算数据】以及基本业务协同原则（未签发变更不算批准、待批加班不计入可用产能、冻结或返工未检批次不计入可用库存、不得替客户做决定或擅自承诺新交期）作答；\n"
        "2. 严禁编造或猜测任何未在数据中出现的信息！如果用户询问的内容不在当前数据范围内（例如：询问未录入的订单号、商品价格、运费、原材料行情、天气、餐饮或其他无关问题），或者当前尚未加载任何订单数据，必须明确回答“当前录入的订单与台账数据中未包含该信息，无法给出结论”，并简要提示当前可查询的内容；\n"
        "3. 回答应简洁、准确、自然流畅（建议控制在 50～200 字以内），不要输出内部字段英文变量名。"
    )
    user_prompt = (
        f"【当前台账与核算数据】\n"
        f"当前订单：{order_id or '未指定'}\n"
        f"{context_block}\n\n"
        f"【用户提问】\n{question}"
    )

    try:
        rec = gateway.complete("workspace_qa", system_prompt, user_prompt, task_id=f"QA-{order_id or 'ALL'}")
        call_info = {
            "call_id": rec["call_id"],
            "purpose": "订单业务问答",
            "gateway": rec["gateway"],
            "model": rec["model"],
            "started_at": rec["started_at"],
            "duration_ms": rec["duration_ms"],
            "ok": rec["ok"],
        }
        record_call(call_info)
        return {
            "question": question,
            "order_id": order_id,
            "answer": rec["text"],
            "call": call_info,
        }
    except GatewayError as exc:
        err_call = {
            "call_id": "err",
            "purpose": "订单业务问答",
            "gateway": gateway.kind,
            "model": gateway.model,
            "started_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "duration_ms": 0,
            "ok": False,
            "error": str(exc),
        }
        record_call(err_call)
        raise WorkspaceValidationError(f"模型服务调用异常，请稍后重试（{exc}）") from exc


def save_workspace_confirmation(payload: dict) -> dict:
    order_id = str(payload.get("order_id") or "").strip()
    reviewer = str(payload.get("reviewer") or "").strip()
    decision = str(payload.get("decision") or "").strip()
    dept = str(payload.get("dept") or "").strip()
    note = str(payload.get("note") or "").strip()

    if not order_id:
        raise WorkspaceValidationError("缺少订单编号")
    if not reviewer:
        raise WorkspaceValidationError("请填写确认人姓名")
    if len(reviewer) > 40:
        raise WorkspaceValidationError("确认人姓名过长")
    if decision not in ("approve", "reject"):
        raise WorkspaceValidationError("确认决定必须为确认通过（approve）或退回修改（reject）")
    if len(note) > 500:
        raise WorkspaceValidationError("备注内容不能超过 500 字")

    rec = {
        "record_id": f"CFM-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}",
        "order_id": order_id,
        "reviewer": reviewer,
        "dept": dept or "业务部门",
        "decision": decision,
        "note": note,
        "confirmed_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "overall_status": str(payload.get("overall_status") or ""),
    }
    out_dir = MVP_ROOT / "out" / "confirmations"
    out_dir.mkdir(parents=True, exist_ok=True)
    with _confirm_lock:
        log_file = out_dir / "confirmations.jsonl"
        with log_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return rec


def list_workspace_confirmations(limit: int = 50) -> list[dict]:
    log_file = MVP_ROOT / "out" / "confirmations" / "confirmations.jsonl"
    if not log_file.is_file():
        return []
    lines = log_file.read_text(encoding="utf-8").splitlines()
    items = []
    for line in reversed(lines):
        if line.strip():
            try:
                items.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        if len(items) >= limit:
            break
    return items
