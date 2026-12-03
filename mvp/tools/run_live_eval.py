"""真实模型评估：用真实 LLM 通道跑评估用例，落盘全量证据并生成报告。

用法（mvp/ 目录下）：
    python tools/run_live_eval.py                       # 自动检测通道，默认 6 个代表场景
    python tools/run_live_eval.py --scenarios TC-01,TC-08 --gateway harness

产物：
    eval/live-logs/<场景>-<任务号>.json   每次运行的完整记录（含模型原文）
    eval/live-logs/model-calls/*.jsonl    每次模型调用的提示词/回复全文与哈希
    eval/live-report.md                   汇总报告（提交进仓库作为测试证据）

说明：fake 通道仅供单元测试；本报告必须由真实通道（harness/deepseek/ollama）生成。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

MVP_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MVP_ROOT))

from app import MVP_VERSION, PROMPT_VERSION  # noqa: E402
from app.agent import run_agent  # noqa: E402
from app.gateway import GatewayError, ModelGateway  # noqa: E402
from app.store import RunStore  # noqa: E402
from eval.cases import BY_ID  # noqa: E402

DEFAULT_SCENARIOS = ["TC-01", "TC-02", "TC-06", "TC-08", "TC-14", "TC-17"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenarios", default=",".join(DEFAULT_SCENARIOS))
    ap.add_argument("--gateway", default=None, help="harness / deepseek / ollama（缺省自动检测）")
    ap.add_argument("--out", default=str(MVP_ROOT / "eval" / "live-logs"))
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    try:
        gw = ModelGateway(args.gateway, log_dir=out / "model-calls")
    except GatewayError as exc:
        print(f"[FATAL] 真实模型通道不可用：{exc}")
        return 2
    if gw.kind == "fake":
        print("[FATAL] live eval 不允许使用 fake 通道")
        return 2

    store = RunStore(out / "runs")
    rows, failures = [], []
    started_all = datetime.now(timezone.utc)
    for sc in [s.strip() for s in args.scenarios.split(",") if s.strip()]:
        case = BY_ID.get(sc)
        if case is None:
            print(f"[SKIP] 未知用例 {sc}")
            continue
        order = "O-999999" if sc == "TC-17" else "O-202610-001"
        t0 = time.monotonic()
        run = run_agent(order, sc, gw, store)
        elapsed = round(time.monotonic() - t0, 1)
        path = out / f"{sc}-{run['task']['task_id']}.json"
        path.write_text(json.dumps(run, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        expect_status = "转人工" if case.expect == "MANUAL_REVIEW" else "待人工复核"
        ok = run["status"] == expect_status and run["rules_result"]["overall_status"] == case.expect
        if not ok:
            failures.append(sc)
        rows.append({"sc": sc, "title": case.title, "expect": case.expect,
                     "rules": run["rules_result"]["overall_status"], "status": run["status"],
                     "drafts": len(run["drafts"]), "calls": len(run["calls"]),
                     "seconds": elapsed, "ok": ok, "file": path.name,
                     "reasons": run["manual_review_reasons"]})
        print(f"[{'PASS' if ok else 'FAIL'}] {sc} 规则={run['rules_result']['overall_status']} "
              f"运行={run['status']} 草稿={len(run['drafts'])} 调用={len(run['calls'])} {elapsed}s")

    report = build_report(gw, rows, failures, started_all)
    (MVP_ROOT / "eval" / "live-report.md").write_text(report, encoding="utf-8")
    print(f"\n报告：mvp/eval/live-report.md；失败 {len(failures)} 个：{failures or '无'}")
    return 1 if failures else 0


def build_report(gw, rows, failures, started_all) -> str:
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    total_calls = sum(r["calls"] for r in rows)
    lines = [
        "# 真实模型评估报告（live evaluation）",
        "",
        f"- 生成时间：{now}（UTC）",
        f"- 模型通道：**{gw.kind}**，模型：`{gw.model}`（真实调用，非 fake 测试通道）",
        f"- 版本：{MVP_VERSION} / {PROMPT_VERSION}",
        f"- 场景数：{len(rows)}；模型调用总数：{total_calls}；失败：{len(failures)}",
        "",
        "## 结果汇总",
        "",
        "| 用例 | 场景 | 预期结论 | 规则结论 | 运行状态 | 草稿 | 模型调用 | 耗时(s) | 判定 |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        lines.append(f"| {r['sc']} | {r['title']} | {r['expect']} | {r['rules']} | {r['status']} "
                     f"| {r['drafts']} | {r['calls']} | {r['seconds']} | {'✅' if r['ok'] else '❌'} |")
    lines += ["", "## 证据文件", "",
              "每次运行的完整记录（规则结果、检索事实、模型原文、红线校验、调用审计）：", ""]
    for r in rows:
        lines.append(f"- `{r['file']}`（{r['sc']}）")
    lines += ["", "模型调用全量日志（提示词/回复全文 + SHA256）：`model-calls/*.jsonl`。", ""]
    if failures:
        lines += ["## 失败明细", ""]
        for r in rows:
            if not r["ok"]:
                lines.append(f"- {r['sc']}：{'；'.join(r['reasons']) or '状态与预期不符'}")
        lines.append("")
    lines += [
        "## 口径说明",
        "",
        "- 预期结论来自 `prototype/eval/cases.py` 的 17 用例评估集（合成快照，可复现）。",
        "- MANUAL_REVIEW 场景（脏数据/缺失输入/未知订单）按红线 f32 不调用模型，直接转人工。",
        "- 其余场景须生成全部待确认项的沟通草稿并通过确定性红线校验，状态落在“待人工复核”。",
        "- 模型输出中的数值必须来自规则结果或事实原文（RL-6），引用必须命中本次检索（RL-8）。",
        "- 本报告由 `python tools/run_live_eval.py` 生成，可重复执行复核。",
        "",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    raise SystemExit(main())