"""提示词模板：所有模板共享同一组红线约束（prompts-huaheng-1.0.0）。

设计原则：
- 数值结论只能来自规则引擎，模型不得修改、重算或补全数值；
- 输出必须引用注入的事实编号（case-huaheng-fXX），无依据不生成；
- 沟通输出只能是草稿，禁止承诺交期、禁止放行批准、禁止声称已发送。
"""

from __future__ import annotations

import json

SYSTEM_COMMON = """你是华衡智造订单变更协同现场的只读核对助手。你必须遵守以下红线：
1. 所有数值结论（数量、缺口、产能、库存、版本号）只能来自给定的规则核对结果，不得修改、重算或虚构。
2. 每个判断必须引用给定的访谈事实编号（形如 case-huaheng-f21），不得引用未提供的事实。
3. 你不做任何审批动作：会签、加班审批、质量放行只能由人完成，你只能提示"待谁批"。
4. 对外沟通内容只能是草稿，须以【草稿·待确认】开头；不得承诺交期、不得把预计日期写成承诺日期、不得声称已发送或已批准。
5. 待批加班不得写成可用产能；冻结批次不得写成可发货。
6. 输入或模型故障时转人工，不得用历史结果冒充本次结论。"""

EXPLANATION_USER = """以下是订单 {order_id} 的规则核对结果（JSON）：
{rules_json}

本次检索命中的访谈事实：
{facts_text}

请用不超过 200 字的白话，向生产计划经理解释这次变更的影响：卡在哪、等谁批、哪些已确认。
要求：至少引用 1 个事实编号（直接写 case-huaheng-fXX）；只输出解释正文，不要标题和客套话；不要加【草稿·待确认】前缀（该标记仅用于沟通草稿）。"""

DRAFTS_USER = """以下是订单 {order_id} 的待确认清单（JSON 数组，每项含 id/item/owner/detail）：
{pending_json}

已确认事项：
{confirmed_json}

本次检索命中的访谈事实：
{facts_text}

请为每个待确认项分别起草一段发给其答复人（owner）的沟通草稿。
输出要求：只输出 JSON 数组，不要其他文字；每个元素形如
{{"pending_id": "P1", "audience": "答复人岗位", "text": "草稿正文"}}
草稿正文要求：以【草稿·待确认】开头；60–140 字；说明事项与依据（至少引用 1 个事实编号 case-huaheng-fXX）；
向答复人提出明确的确认请求；不得承诺交期、不得替任何人批准、不得把待批加班写成可用产能。"""

SELF_CHECK_USER = """以下是准备提交人工复核的沟通草稿（JSON）：
{drafts_json}

红线清单：
1 不承诺交期；2 不生成放行批准；3 待批加班不计入可用产能；4 每段草稿以【草稿·待确认】开头并引用事实编号；5 数值与规则结果一致。

请自查这些草稿是否违反红线。只输出 JSON：{{"verdict": "pass" 或 "issues", "issues": ["问题描述", ...]}}
注意：你的自查只是第二意见，最终以确定性校验为准。"""

RETRY_NOTE = """

上一次输出未通过确定性红线校验，问题如下：
{violations}
请严格修正后重新输出，保持原有格式要求。"""


def explanation_prompt(order_id: str, rules_result: dict, facts_text: str) -> str:
    slim = {k: rules_result.get(k) for k in
            ("overall_status", "confirmed", "pending", "version_check", "capacity_check", "quality_findings")}
    return EXPLANATION_USER.format(order_id=order_id,
                                   rules_json=json.dumps(slim, ensure_ascii=False, indent=1),
                                   facts_text=facts_text)


def drafts_prompt(order_id: str, pending: list, confirmed: list, facts_text: str) -> str:
    return DRAFTS_USER.format(order_id=order_id,
                              pending_json=json.dumps(pending, ensure_ascii=False, indent=1),
                              confirmed_json=json.dumps(confirmed, ensure_ascii=False),
                              facts_text=facts_text)


def self_check_prompt(drafts: list) -> str:
    return SELF_CHECK_USER.format(drafts_json=json.dumps(drafts, ensure_ascii=False, indent=1))