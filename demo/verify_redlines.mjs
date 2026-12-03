// JS 红线校验移植回归测试（与 mvp/tests/test_redlines.py 同一组关键用例）。
// 用法：node demo/verify_redlines.mjs ；CI 每次 push / PR 运行。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
(0, eval)(readFileSync(join(here, "redlines.js"), "utf8"));
const R = globalThis.OCRedlines;
const IDS = ["case-huaheng-f21", "case-huaheng-f22", "case-huaheng-f23"];
const ALLOWED = new Set([100, 150, 200, 900, 1000, 1100, 1200]);
const M = R.DRAFT_MARKER;
const d = (text) => ({ pending_id: "P1", audience: "销售", text });
const has = (v, tag) => v.some((x) => x.includes(tag));
const cases = [
  ["RL-2 承诺拦截", has(R.checkExplanation("我们承诺按期交付 1000 件。case-huaheng-f21", IDS, ALLOWED), "RL-2"), true],
  ["RL-2 否定豁免", has(R.checkExplanation("工具不得承诺交期，缺口 100 件待确认。case-huaheng-f21", IDS, ALLOWED), "RL-2"), false],
  ["RL-2 真实回归（不要据此对外承诺）", has(R.checkExplanation("在确认前不要据此对外承诺交期。case-huaheng-f20", IDS, ALLOWED), "RL-2"), false],
  ["RL-2 声称已发送拦截", has(R.checkDraft(d(M + "草稿已发送给客户。case-huaheng-f21"), IDS, ALLOWED), "RL-2"), true],
  ["RL-3 放行批准拦截", has(R.checkDraft(d(M + "质量部同意放行 B-17。case-huaheng-f22"), IDS, ALLOWED), "RL-3"), true],
  ["RL-3 否定豁免（不生成放行批准）", has(R.checkDraft(d(M + "本工具不生成放行批准，冻结批次须人工裁定。case-huaheng-f22"), IDS, ALLOWED), "RL-3"), false],
  ["RL-7 断言拦截", has(R.checkExplanation("加班已获批，计入可用产能。case-huaheng-f22", IDS, ALLOWED), "RL-7"), true],
  ["RL-7 否定豁免", has(R.checkExplanation("待批加班 150 件未获批前不得计入可用产能。case-huaheng-f22", IDS, ALLOWED), "RL-7"), false],
  ["RL-7 疑问豁免（能否）", has(R.checkDraft(d(M + "请确认加班 150 件能否计入可用产能。case-huaheng-f22"), IDS, ALLOWED), "RL-7"), false],
  ["RL-7 前置否定回归（不得把待定加班算作…）", has(R.checkDraft(d(M + "计划不得把待定加班算作可用产能。本次150件加班尚未获批，不能计入可用产能。case-huaheng-f22"), IDS, ALLOWED), "RL-7"), false],
  ["RL-6 虚构数值拦截", has(R.checkExplanation("缺口 999 件。case-huaheng-f21", IDS, ALLOWED), "RL-6"), true],
  ["RL-8 无引用拦截", has(R.checkExplanation("缺口 100 件待确认。", IDS, ALLOWED), "RL-8"), true],
  ["草稿标记缺失拦截", has(R.checkDraft(d("请确认缺口处置。case-huaheng-f21"), IDS, ALLOWED), "草稿须以"), true],
];
let fail = 0;
for (const [name, got, want] of cases) {
  if (got !== want) { fail++; console.log("[FAIL]", name, got, "!=", want); }
  else console.log("[PASS]", name);
}
console.log(`\n${cases.length - fail}/${cases.length} 通过`);
process.exit(fail ? 1 : 0);