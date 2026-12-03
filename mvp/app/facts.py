"""事实检索（RAG-lite）：按发现引用的事实编号精确检索访谈原文。

索引由 tools/make_facts.py 从业务发现报告抽取（32 条，f00–f55），
检索结果注入提示词，模型输出必须引用这些编号（redlines.RL-8 校验）。
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from . import MVP_ROOT

FACTS_PATH = MVP_ROOT / "data" / "facts.json"


@lru_cache(maxsize=1)
def load_facts() -> dict[str, dict]:
    facts = json.loads(FACTS_PATH.read_text(encoding="utf-8"))
    return {f["id"]: f for f in facts}


def retrieve(fact_ids) -> list[dict]:
    """按编号检索，保序去重；未知编号直接忽略（不编造事实）。"""
    index, out, seen = load_facts(), [], set()
    for fid in fact_ids:
        if fid in index and fid not in seen:
            seen.add(fid)
            out.append(index[fid])
    return out


def collect_fact_ids(rules_result: dict) -> list[str]:
    """汇总规则结果中所有发现与待确认项引用的事实编号。"""
    ids = []
    for f in rules_result.get("version_check", {}).get("findings", []) if rules_result.get("version_check") else []:
        ids += f.get("facts", [])
    for f in rules_result.get("quality_findings", []):
        ids += f.get("facts", [])
    for f in rules_result.get("capacity_check", {}).get("findings", []) if rules_result.get("capacity_check") else []:
        ids += f.get("facts", [])
    for p in rules_result.get("pending", []):
        ids += p.get("facts", [])
    return ids


def format_facts(facts: list[dict]) -> str:
    return "\n".join(f"- [{f['id']}] {f['role']}：{f['statement']}（{f['source']}）" for f in facts)