"""生成 GitHub Pages 演示数据（demo/data.js）。

内容：
- 17 个评估用例的合成快照（JSON 化，脏行为 null）与 Python 引擎的预期结果
  （预期结果用于 demo/verify_engine.mjs 对 JS 移植引擎做 17 场景交叉验证）；
- 真实模型评估最终轮的运行实录（TC-01/02/06/08：解读、草稿、自查、调用审计）；
- 32 条访谈事实索引；
- BYOK 在线模式所需的提示词模板（与 mvp/app/prompts.py 同源）。

用法（mvp/ 目录下）：python tools/make_demo_data.py
"""

from __future__ import annotations

import json
import sys
import tempfile
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

MVP_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = MVP_ROOT.parent
sys.path.insert(0, str(MVP_ROOT))
sys.path.insert(0, str(REPO_ROOT / "prototype"))

from oc_checker.constants import RULES_VERSION  # noqa: E402
from oc_checker.models import load_snapshot  # noqa: E402
from oc_checker.rules import evaluate  # noqa: E402
from eval.cases import CASES, materialize  # noqa: E402

from app import MVP_VERSION, PROMPT_VERSION, prompts  # noqa: E402
from app.agent import BASE_SNAPSHOT  # noqa: E402

TABLE_ATTRS = {"erp": "change_orders", "mes": "schedules", "cap": "capacities",
               "wms": "inventories", "qms": "holds"}
LIVE_SCENARIOS = ["TC-01", "TC-02", "TC-06", "TC-08"]


def snapshot_json(snap):
    tables = {}
    for key, attr in TABLE_ATTRS.items():
        tables[key] = [asdict(r) if r is not None else None for r in getattr(snap, attr)]
    return {"tables": tables, "errors": list(snap.errors)}


def unescape(template: str) -> str:
    return template.replace("{{", "{").replace("}}", "}")


def main():
    cases = []
    for case in CASES:
        if case.id == "TC-01":
            snap = load_snapshot(BASE_SNAPSHOT)
        else:
            dest = Path(tempfile.mkdtemp(prefix="oc_demo_"))
            materialize(case, dest)
            snap = load_snapshot(dest)
        result = evaluate(snap, case.order)
        cases.append({"id": case.id, "title": case.title, "expect": case.expect,
                      "order": case.order, "path": case.path,
                      "snapshot": snapshot_json(snap), "expected": result})

    live_runs = []
    live_dir = MVP_ROOT / "eval" / "live-logs"
    for sc in LIVE_SCENARIOS:
        files = sorted(live_dir.glob(f"{sc}-*.json"))
        if not files:
            continue
        run = json.loads(files[-1].read_text(encoding="utf-8"))
        live_runs.append({
            "scenario": sc, "task_id": run["task"]["task_id"],
            "generated_at": run["task"]["generated_at"], "status": run["status"],
            "model": run["task"]["model"], "explanation": run["explanation"],
            "drafts": run["drafts"], "self_check": run["self_check"],
            "calls": run["calls"], "retrieved_facts": run["retrieved_facts"],
        })

    facts = json.loads((MVP_ROOT / "data" / "facts.json").read_text(encoding="utf-8"))

    data = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "rules_version": RULES_VERSION, "mvp_version": MVP_VERSION, "prompt_version": PROMPT_VERSION,
        "facts": facts, "cases": cases, "live_runs": live_runs,
        "prompts": {
            "system": prompts.SYSTEM_COMMON,
            "explanation": unescape(prompts.EXPLANATION_USER),
            "drafts": unescape(prompts.DRAFTS_USER),
            "self_check": unescape(prompts.SELF_CHECK_USER),
            "retry_note": unescape(prompts.RETRY_NOTE),
        },
    }
    out = REPO_ROOT / "demo" / "data.js"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("// 由 mvp/tools/make_demo_data.py 生成；数据为合成案例，实录来自真实模型评估。\n"
                   "globalThis.DEMO_DATA = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n",
                   encoding="utf-8")
    print(f"written: {out} ({out.stat().st_size} bytes), cases={len(cases)}, live_runs={len(live_runs)}, facts={len(facts)}")


if __name__ == "__main__":
    main()