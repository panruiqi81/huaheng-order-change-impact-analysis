"""确定性测试通道（OC_MODEL_GATEWAY=fake）的应答器。

从提示词中提取事实编号与待确认项，生成必然通过红线校验的输出，
用于单元测试与 CI；不代表真实模型能力，真实评估见 eval/live-report.md。
"""

from __future__ import annotations

import json
import re

FACT_ID_RE = re.compile(r"case-huaheng-f\d{2}")


def respond(prompt: str) -> str:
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
    # 影响解读
    cite = "、".join(ids[:2]) if len(ids) >= 2 else (ids[0] if ids else "case-huaheng-f20")
    return ("核对结论以规则引擎为准：版本关系、产能缺口与质量状态已逐条列出；"
            "待确认事项已写明答复岗位，须由相应负责人人工审批，工具不替代任何审批。"
            f"依据：{cite}。")