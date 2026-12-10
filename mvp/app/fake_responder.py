"""确定性测试通道（OC_MODEL_GATEWAY=fake）的应答器。

用于自动化单元/集成测试与离线 CI 验证。
"""

from __future__ import annotations

import json
import re

FACT_ID_RE = re.compile(r"case-huaheng-f\d{2}")


def respond(prompt: str) -> str:
    # 1. 工作台智能问答 (workspace_qa)
    if "【用户提问】" in prompt:
        m_q = re.search(r"【用户提问】\s*(.+)", prompt, re.S)
        q = (m_q.group(1).strip() if m_q else "")
        out_of_scope = ["天气", "食堂", "菜单", "运费", "股价", "铜价", "工资", "密码"]
        if any(k in q for k in out_of_scope) or "当前工作台状态：未加载任何订单数据" in prompt:
            return "当前录入的订单与台账数据中未包含该信息，无法给出结论。您可以查询当前已录入订单的版本、排产计划、产能缺口或库存批次检验情况。"
        m_ord = re.search(r"当前订单：([A-Za-z0-9_-]+)", prompt)
        oid = m_ord.group(1) if m_ord else "当前订单"
        return f"根据{oid}的台账核对数据：订单版本、排产计划、可用产能与库存批次均已按最新记录完成比对，待确认事项需相关岗位确认后再执行。"

    # 2. 工作台智能解读与沟通草稿 (workspace_analyze)
    if "【工作台订单分析请求】" in prompt:
        m = re.search(r"待确认事项JSON：\n(\[.*?\])\n", prompt, re.S)
        pending = json.loads(m.group(1)) if m else []
        drafts = []
        for p in pending:
            drafts.append({
                "pending_id": p["id"],
                "audience": p["owner"],
                "text": f"关于“{p['item']}”，请{p['owner']}核对当前订单排产与库存情况后予以确认。",
            })
        return json.dumps({
            "summary": "已完成订单版本、车间排产、产线产能与库存批次的综合比对，请按下方待办事项与相关岗位确认后推进。",
            "customer_reply": "您好，您提交的订单变更信息我们已收到，目前正在核对产线排期与在库物料情况，待内部确认后第一时间向您反馈，当前暂不作为最终交期确认。",
            "drafts": drafts,
        }, ensure_ascii=False)

    # 3. 兼容原有评估集接口
    ids = FACT_ID_RE.findall(prompt)
    if "请自查这些草稿" in prompt:
        return json.dumps({"verdict": "pass", "issues": []}, ensure_ascii=False)
    if "请为每个待确认项分别起草" in prompt:
        m = re.search(r"：\n(\[.*?\])\n\n已确认事项", prompt, re.S)
        pending = json.loads(m.group(1)) if m else []
        cite = ids[0] if ids else "case-huaheng-f54"
        out = []
        for p in pending:
            out.append({
                "pending_id": p["id"],
                "audience": p["owner"],
                "text": (f"【草稿·待确认】关于{p['item']}，请{p['owner']}核实并书面确认。"
                         f"依据：{cite}。本草稿仅供人工复核，复核前不对外使用。"),
            })
        return json.dumps(out, ensure_ascii=False)
    cite = "、".join(ids[:2]) if len(ids) >= 2 else (ids[0] if ids else "case-huaheng-f20")
    return ("核对结论以规则引擎为准：版本关系、产能缺口与质量状态已逐条列出；"
            "待确认事项已写明答复岗位，须由相应负责人人工审批，工具不替代任何审批。"
            f"依据：{cite}。")
