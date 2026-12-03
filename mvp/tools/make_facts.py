"""从业务发现报告抽取访谈事实，生成 mvp/data/facts.json。

只抽取报告中"已采集事实"清单行（- [case-huaheng-fXX] 角色：陈述（来源）），
不新增、不改写任何事实内容；topic 取所属需求组标题。
运行：python tools/make_facts.py
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / "docs" / "华衡智造-业务发现报告.md"
OUT = Path(__file__).resolve().parents[1] / "data" / "facts.json"

FACT_LINE = re.compile(
    r"^- \[(case-huaheng-f\d{2})\]\s*([^：]+)：\s*(?:\[H\d+\]\s*)?(.+?)（(HUAHENG-LAB-\d+)[^）]*）\s*$"
)
TOPIC_LINE = re.compile(r"^### \d+\.\s*(.+?)\s*\[P\d\]")


def extract(text: str) -> list[dict]:
    facts, topic = [], ""
    for line in text.splitlines():
        t = TOPIC_LINE.match(line)
        if t:
            topic = t.group(1).strip()
            continue
        m = FACT_LINE.match(line.strip())
        if m:
            facts.append({
                "id": m.group(1),
                "role": m.group(2).strip(),
                "statement": m.group(3).strip(),
                "source": m.group(4),
                "topic": topic,
            })
    # 去重保序（报告附录可能重复引用同一事实）
    seen, out = set(), []
    for f in facts:
        if f["id"] not in seen:
            seen.add(f["id"])
            out.append(f)
    return out


def main() -> None:
    facts = extract(REPORT.read_text(encoding="utf-8"))
    if len(facts) < 30:
        raise SystemExit(f"事实抽取数量异常：{len(facts)}（预期约 32 条），请检查报告格式")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(facts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"written {len(facts)} facts -> {OUT}")


if __name__ == "__main__":
    main()