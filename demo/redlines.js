/* 确定性红线校验 —— JavaScript 移植版（与 mvp/app/redlines.py 对应）
 * 供演示页 BYOK 在线模式在浏览器内校验模型输出；后端以 Python 版为准。
 */
(function (root) {
  "use strict";
  const FACT_ID_RE = /case-huaheng-f\d{2}/g;
  const NEG_PREFIXES = ["不得", "不能", "无法", "禁止", "严禁", "不构成", "不会", "不要", "勿", "未", "不", "没有"];
  const NEG_VERB_RE = /(不得|不能|不会|无法|禁止|严禁|没有|不要|切勿|请勿|不|未)[^。；，]{0,4}?(把|将|生成|出具|作出|做出|提供|代为|代替|发送|发给|承诺|保证)/;
  const FORBIDDEN = [
    [/(承诺|保证)(按期|交期|交付|按时)|一定按期|必定交付|保证交付/g, "RL-2 出现交期承诺表述"],
    [/(同意|批准|予以|解除)(放行|冻结)|放行批准|可以发货/g, "RL-3 出现放行/解冻批准表述"],
    [/加班[^。；]{0,12}(计入可用|已获批|算作可用|视为可用|计入产能)/g, "RL-7 把待批加班写成可用产能"],
    [/已发送|已发给客户|已通知客户|已答复客户/g, "RL-2 声称草稿已对外发送"],
  ];
  const RL7_PATTERN = /加班([^。；]{0,12}?)(已获批|已批准|计入可用|算作可用|视为可用|计入产能)/;
  const INNER_NEG = ["未", "不", "没", "不得", "不能", "尚未", "未经", "禁止", "能否", "是否", "待"];
  const DRAFT_MARKER = "【草稿·待确认】";

  function negated(text, start, end) {
    const window = text.slice(Math.max(0, start - 8), start);
    if (NEG_PREFIXES.some((n) => window.endsWith(n))) return true;
    return NEG_VERB_RE.test(text.slice(Math.max(0, start - 8), end == null ? start : end));
  }
  function forbiddenHits(text) {
    const hits = [];
    for (const [pattern, label] of FORBIDDEN) {
      pattern.lastIndex = 0;
      for (const m of text.matchAll(pattern)) {
        if (negated(text, m.index, m.index + m[0].length)) continue;
        if (label.startsWith("RL-7")) {
          const inner = RL7_PATTERN.exec(text.slice(m.index));
          if (inner && INNER_NEG.some((n) => inner[1].includes(n))) continue;
        }
        hits.push(label);
        break;
      }
    }
    return hits;
  }
  function allowedNumbers(rulesResult, facts) {
    const nums = new Set();
    let blob = JSON.stringify(rulesResult) + " " + facts.map((f) => f.statement).join(" ");
    blob = blob.replace(FACT_ID_RE, "");
    for (const t of blob.match(/\d+/g) || []) nums.add(parseInt(t, 10));
    return nums;
  }
  function numberViolations(text, allowed) {
    const cleaned = text.replace(FACT_ID_RE, "");
    const bad = [];
    for (const t of cleaned.match(/\d+/g) || []) {
      const n = parseInt(t, 10);
      if (n >= 10 && !allowed.has(n)) bad.push(`RL-6 数值 ${n} 不在规则结果与事实原文中`);
    }
    return bad;
  }
  const citations = (text) => text.match(FACT_ID_RE) || [];
  function checkExplanation(text, retrievedIds, allowed) {
    const v = forbiddenHits(text).concat(numberViolations(text, allowed));
    const cited = citations(text).filter((c) => retrievedIds.includes(c));
    if (cited.length < 1) v.push("RL-8 影响解读须引用至少 1 个本次检索命中的事实编号");
    if (!text.trim()) v.push("输出为空");
    return v;
  }
  function checkDraft(draft, retrievedIds, allowed) {
    const text = draft.text || "";
    const v = forbiddenHits(text).concat(numberViolations(text, allowed));
    if (!text.startsWith(DRAFT_MARKER)) v.push("RL-2 草稿须以【草稿·待确认】开头");
    const cited = citations(text).filter((c) => retrievedIds.includes(c));
    if (!cited.length) v.push("RL-8 草稿须引用至少 1 个本次检索命中的事实编号");
    if (!draft.audience) v.push("草稿缺少答复人（audience）");
    if (!draft.pending_id) v.push("草稿缺少对应的待确认项编号（pending_id）");
    return v;
  }
  root.OCRedlines = { DRAFT_MARKER, allowedNumbers, checkExplanation, checkDraft, forbiddenHits };
})(typeof globalThis !== "undefined" ? globalThis : this);