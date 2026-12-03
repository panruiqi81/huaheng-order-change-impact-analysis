"""确定性红线校验：模型输出的合规闸门（LLM 自查只是第二意见）。

对应架构文档红线矩阵 RL-2/3/6/7/8。校验失败返回违规清单，
Agent 层据此重试一次，仍违规则废弃输出并整次转人工。
"""

from __future__ import annotations

import json
import re

FACT_ID_RE = re.compile(r"case-huaheng-f\d{2}")

# 否定前缀：命中禁词但处于否定语境（如"不得承诺交期"）视为合规
NEG_PREFIXES = ("不得", "不能", "无法", "禁止", "严禁", "不构成", "不会", "不要", "勿", "未", "不", "没有")
# 否定词与禁词之间隔了动词/介词/短语的合规表述，由测试套件与真实模型评估发现并回归：
# "不生成放行批准"（RL-3）、"不得把待定加班算作可用产能"、"不能自行把待定加班算作可用产能"（RL-7）、
# "不要据此对外承诺交期"（RL-2，2026-12-03 live eval TC-06 首次解读）
NEG_VERB_RE = re.compile(
    r"(不得|不能|不会|无法|禁止|严禁|没有|不要|切勿|请勿|不|未)[^。；，]{0,4}?"
    r"(把|将|生成|出具|作出|做出|提供|代为|代替|发送|发给|承诺|保证)")

FORBIDDEN = [
    (re.compile(r"(承诺|保证)(按期|交期|交付|按时)|一定按期|必定交付|保证交付"), "RL-2 出现交期承诺表述"),
    (re.compile(r"(同意|批准|予以|解除)(放行|冻结)|放行批准|可以发货"), "RL-3 出现放行/解冻批准表述"),
    (re.compile(r"加班[^。；]{0,12}(计入可用|已获批|算作可用|视为可用|计入产能)"), "RL-7 把待批加班写成可用产能"),
    (re.compile(r"已发送|已发给客户|已通知客户|已答复客户"), "RL-2 声称草稿已对外发送"),
]

# RL-7 的否定/疑问词可能出现在"加班"与"计入"之间：
# "加班未计入可用产能"（合规否定）、"加班能否计入可用产能"（合规疑问）都不应误伤；
# 但"加班已获批可计入"是违规断言，须命中。
RL7_PATTERN = re.compile(r"加班([^。；]{0,12}?)(已获批|已批准|计入可用|算作可用|视为可用|计入产能)")
INNER_NEG = ("未", "不", "没", "不得", "不能", "尚未", "未经", "禁止", "能否", "是否", "待")

DRAFT_MARKER = "【草稿·待确认】"


def _negated(text: str, start: int, end: int | None = None) -> bool:
    window = text[max(0, start - 8):start]
    if any(window.endswith(neg) for neg in NEG_PREFIXES):
        return True
    # 否定短语可能一直延伸到禁词本身（如"不要据此对外承诺交期"），检测范围须含匹配词
    return bool(NEG_VERB_RE.search(text[max(0, start - 8):(end or start)]))


def _forbidden_hits(text: str) -> list[str]:
    hits = []
    for pattern, label in FORBIDDEN:
        for m in pattern.finditer(text):
            if _negated(text, m.start(), m.end()):
                continue
            if label.startswith("RL-7"):
                inner = RL7_PATTERN.search(text[m.start():])
                if inner and any(n in inner.group(1) for n in INNER_NEG):
                    continue
            hits.append(label)
            break
    return hits


def allowed_numbers(rules_result: dict, facts: list[dict]) -> set[int]:
    """数值白名单：规则结果与事实原文中出现过的整数（RL-6：模型不得虚构数值）。"""
    nums = set()
    blob = json.dumps(rules_result, ensure_ascii=False)
    blob += " ".join(f["statement"] for f in facts)
    blob = FACT_ID_RE.sub("", blob)
    for token in re.findall(r"\d+", blob):
        nums.add(int(token))
    return nums


def _number_violations(text: str, allowed: set[int]) -> list[str]:
    cleaned = FACT_ID_RE.sub("", text)
    bad = []
    for token in re.findall(r"\d+", cleaned):
        n = int(token)
        if n >= 10 and n not in allowed:
            bad.append(f"RL-6 数值 {n} 不在规则结果与事实原文中")
    return bad


def _citation_ids(text: str) -> list[str]:
    return FACT_ID_RE.findall(text)


def check_explanation(text: str, retrieved_ids: list[str], allowed: set[int]) -> list[str]:
    v = _forbidden_hits(text) + _number_violations(text, allowed)
    cited = [c for c in _citation_ids(text) if c in retrieved_ids]
    if len(cited) < 1:
        v.append("RL-8 影响解读须引用至少 1 个本次检索命中的事实编号")
    if not text.strip():
        v.append("输出为空")
    return v


def check_draft(draft: dict, retrieved_ids: list[str], allowed: set[int]) -> list[str]:
    text = draft.get("text", "")
    v = _forbidden_hits(text) + _number_violations(text, allowed)
    if not text.startswith(DRAFT_MARKER):
        v.append("RL-2 草稿须以【草稿·待确认】开头")
    cited = [c for c in _citation_ids(text) if c in retrieved_ids]
    if not cited:
        v.append("RL-8 草稿须引用至少 1 个本次检索命中的事实编号")
    if not draft.get("audience"):
        v.append("草稿缺少答复人（audience）")
    if not draft.get("pending_id"):
        v.append("草稿缺少对应的待确认项编号（pending_id）")
    return v