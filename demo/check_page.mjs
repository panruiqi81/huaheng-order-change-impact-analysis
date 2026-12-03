// 演示页静态完整性检查：内联脚本语法、DOM id 引用、脚本文件存在性。
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
for (const s of scripts) {
  try { new Function(s); console.log("inline script syntax OK, length", s.length); }
  catch (e) { console.log("SYNTAX ERROR:", e.message); process.exit(1); }
}
const ids = new Set([...html.matchAll(/id="([a-zA-Z0-9_-]+)"/g)].map((m) => m[1]));
const refs = new Set([...scripts.join("\n").matchAll(/\$\("([a-zA-Z0-9_-]+)"\)/g)].map((m) => m[1]));
const missing = [...refs].filter((r) => !ids.has(r));
console.log("DOM ids:", ids.size, "referenced:", refs.size, "missing:", missing.length ? missing : "none");
const srcs = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
for (const s of srcs) if (!existsSync(join(here, s))) { console.log("MISSING FILE:", s); process.exit(1); }
console.log("script files OK:", srcs.join(", "));
process.exit(missing.length ? 1 : 0);