// JS 规则引擎 ↔ Python 规则引擎交叉验证：17 个评估用例全量结果深比对。
// 用法：node demo/verify_engine.mjs
// data.js 中的 expected 字段由 mvp/tools/make_demo_data.py 用 Python 引擎生成。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const load = (f) => (0, eval)(readFileSync(join(here, f), "utf-8"));
load("data.js");
load("engine.js");
const { DEMO_DATA, OCEngine } = globalThis;

function deepEqual(a, b, path = "$") {
  if (a === b) return [];
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return [`${path}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`];
  }
  if (Array.isArray(a) !== Array.isArray(b)) return [`${path}: array/object mismatch`];
  if (Array.isArray(a)) {
    if (a.length !== b.length) return [`${path}: length ${a.length} !== ${b.length}`];
    return a.flatMap((x, i) => deepEqual(x, b[i], `${path}[${i}]`));
  }
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (ka.join(",") !== kb.join(",")) return [`${path}: keys {${ka}} != {${kb}}`];
  return ka.flatMap((k) => deepEqual(a[k], b[k], `${path}.${k}`));
}

let pass = 0, fail = 0;
for (const c of DEMO_DATA.cases) {
  const got = OCEngine.evaluate(c.snapshot, c.order);
  const diffs = deepEqual(got, c.expected);
  const statusOk = got.overall_status === c.expect;
  if (!diffs.length && statusOk) {
    pass++;
    console.log(`[PASS] ${c.id} ${c.expect}`);
  } else {
    fail++;
    console.log(`[FAIL] ${c.id} statusOk=${statusOk}`);
    diffs.slice(0, 6).forEach((d) => console.log("   " + d));
  }
}
console.log(`\n${pass}/${DEMO_DATA.cases.length} 场景与 Python 引擎结果完全一致；失败 ${fail}`);
process.exit(fail ? 1 : 0);