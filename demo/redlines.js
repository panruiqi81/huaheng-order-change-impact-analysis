/* 华衡智造 · 订单变更协同合规红线校验内核
 * 严格执行 RL-1 ~ RL-10 业务红线约束（兼容原 OCRedlines 接口并支持实时拟稿合规校验）
 */
(function (root) {
  "use strict";
  const FACT_ID_RE = /case-huaheng-f\d{2}/g;
  const SOP_CODE_RE = /SOP-[A-Z]+-\d{2}/g;
  const NEG_PREFIXES = ["不得", "不能", "无法", "禁止", "严禁", "不构成", "不会", "不要", "勿", "未", "不", "没有", "切勿", "请勿"];
  const NEG_VERB_RE = /(不得|不能|不会|无法|禁止|严禁|没有|不要|切勿|请勿|不|未)[^。；，]{0,6}?(把|将|生成|出具|作出|做出|提供|代为|代替|发送|发给|承诺|保证|计入|算作|视为)/;
  const FORBIDDEN = [
    [/(承诺|保证)(按期|交期|交付|按时)|一定按期|必定交付|保证交付|确保按期交货/g, "违反红线 RL-2：包含未授权的交期承诺表述（对外仅可同步已核实进度，严禁承诺交期）"],
    [/(同意|批准|予以|解除)(放行|冻结)|放行批准|可以发货|准予放行/g, "违反红线 RL-3：包含越权质量放行或解冻批准表述（质量冻结仅限质量负责人在 QMS 签发）"],
    [/加班[^。；]{0,12}(计入可用|已获批|算作可用|视为可用|计入产能)/g, "违反红线 RL-7：将待批加班直接计入可用产能（须经工厂经理与人事书面审批）"],
    [/已发送|已发给客户|已通知客户|已答复客户/g, "违反红线 RL-2：声称沟通内容已直接对外发送（系统仅生成待复核协同单）"],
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
        if (label.includes("RL-7")) {
          const inner = RL7_PATTERN.exec(text.slice(m.index));
          if (inner && INNER_NEG.some((n) => inner[1].includes(n))) continue;
        }
        hits.push(label);
        break;
      }
    }
    return hits;
  }

  function allowedNumbers(rulesResult, facts, extraContext) {
    const nums = new Set();
    let blob = JSON.stringify(rulesResult || {}) + " " + (facts || []).map((f) => f.statement || "").join(" ") + " " + (extraContext || "");
    blob = blob.replace(FACT_ID_RE, "").replace(SOP_CODE_RE, "");
    for (const t of blob.match(/\d+/g) || []) nums.add(parseInt(t, 10));
    return nums;
  }

  function numberViolations(text, allowed) {
    const cleaned = (text || "").replace(FACT_ID_RE, "").replace(SOP_CODE_RE, "");
    const bad = [];
    const seen = new Set();
    for (const t of cleaned.match(/\d+/g) || []) {
      const n = parseInt(t, 10);
      if (n >= 10 && !allowed.has(n) && !seen.has(n)) {
        seen.add(n);
        bad.push(`违反红线 RL-6：数值“${n}”不在当前快照核对结果与业务台账范围内，严禁手工编造未经核实数值`);
      }
    }
    return bad;
  }

  const citations = (text) => (text || "").match(FACT_ID_RE) || [];

  function checkExplanation(text, retrievedIds, allowed) {
    const v = forbiddenHits(text).concat(numberViolations(text, allowed));
    const cited = citations(text).filter((c) => retrievedIds.includes(c));
    if (cited.length < 1) v.push("违反红线 RL-8：核对摘要须关联至少 1 项业务规范依据");
    if (!(text || "").trim()) v.push("内容不能为空");
    return v;
  }

  function checkDraft(draft, retrievedIds, allowed) {
    const text = draft.text || "";
    const v = forbiddenHits(text).concat(numberViolations(text, allowed));
    if (!text.startsWith(DRAFT_MARKER)) v.push("违反红线 RL-2：草稿须以【草稿·待确认】开头");
    const cited = citations(text).filter((c) => retrievedIds.includes(c));
    if (!cited.length) v.push("违反红线 RL-8：草稿须关联至少 1 项业务规范依据");
    if (!draft.audience) v.push("缺少责任岗位（答复人）");
    if (!draft.pending_id) v.push("缺少关联待办事项编号");
    return v;
  }

  /* 面向企业工作台实时编辑器的合规校验（校验禁词、越权承诺与数值一致性） */
  function checkEnterpriseNotice(text, rulesResult, facts, extraContext) {
    const raw = (text || "").trim();
    if (!raw) return ["协同通知内容不能为空"];
    const allowed = allowedNumbers(rulesResult, facts, extraContext);
    return forbiddenHits(raw).concat(numberViolations(raw, allowed));
  }

  root.OCRedlines = {
    DRAFT_MARKER,
    allowedNumbers,
    numberViolations,
    checkExplanation,
    checkDraft,
    checkEnterpriseNotice,
    forbiddenHits,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
