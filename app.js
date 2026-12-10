/* 华衡智造 · 订单变更影响核对与交付协同平台 — 企业级前端业务应用核心 */
(function (root) {
  "use strict";

  const DATA = root.HH_ENTERPRISE_DATA;
  const ENGINE = root.OCEngine;
  const REDLINES = root.OCRedlines;

  const STORAGE_KEYS = {
    LEDGER: "hh_ent_ledger_v2",
    META: "hh_ent_order_meta_v2",
    AUDIT: "hh_ent_audit_v2",
    OPERATOR: "hh_ent_operator_v2",
  };

  const STATUS_META = {
    OK: { label: "正常对齐", desc: "ERP 批准版本、MES 排产、产线产能与合格库存全部对齐，无异常阻断" },
    ATTENTION: { label: "待协同确认", desc: "存在待会签变更、产能净缺口或待批加班，须跨部门书面确认后执行" },
    CONFLICT: { label: "排产版本冲突", desc: "MES 现场排产版本与 ERP 已批准版本不一致（现场做旧版或未批先排），须立即裁定" },
    HARD_STOP: { label: "质量红线中止", desc: "关联批次处于质量冻结、返工待检或放行无签发人，触发硬约束中止，严禁计入可用量" },
    MANUAL_REVIEW: { label: "数据异常·转人工", desc: "源系统快照缺失关键记录或存在脏数据，系统已阻断自动核对，须线下人工核实" },
  };

  const ERP_STATUS_CN = {
    proposed: "客户已提出（待会签）",
    countersigned: "会签完成（待签发）",
    released: "内部已正式签发",
  };

  const QMS_STATUS_CN = {
    released: "检验放行",
    held: "质量冻结",
    rework_pending_inspection: "返工完成·待复检",
  };

  const TABLE_SCHEMAS = {
    erp: {
      filename: "erp_change_orders.csv",
      title: "ERP 订单变更单快照",
      desc: "主键：订单号 + 变更版本｜记录客户变更申请、计划/销售会签状态及正式签发信息",
      columns: [
        { key: "order_id", label: "订单编号", req: true },
        { key: "change_version", label: "变更版本", req: true },
        { key: "qty", label: "订单数量(件)", req: true, type: "int" },
        { key: "due_date", label: "目标交期", req: true },
        { key: "status", label: "审批状态", req: true, enum: ["proposed", "countersigned", "released"] },
        { key: "proposed_at", label: "提出时间", req: false },
        { key: "entered_at", label: "录入ERP时间", req: false },
        { key: "countersign_plan", label: "计划会签", req: false, enum: ["yes", "no"] },
        { key: "countersign_sales", label: "销售会签", req: false, enum: ["yes", "no"] },
        { key: "quality_approval", label: "质量会签", req: false, enum: ["yes", "no"] },
        { key: "released_by", label: "签发人", req: false },
        { key: "released_at", label: "签发时间", req: false },
      ],
    },
    mes: {
      filename: "mes_schedule.csv",
      title: "MES 现场排产计划快照",
      desc: "主键：排产单号｜记录车间产线当前实际执行的订单版本与排产数量",
      columns: [
        { key: "schedule_id", label: "排产单号", req: true },
        { key: "order_id", label: "订单编号", req: true },
        { key: "planned_version", label: "执行版本", req: true },
        { key: "qty", label: "排产数量(件)", req: true, type: "int" },
        { key: "line_id", label: "生产产线", req: true },
        { key: "status", label: "排产状态", req: false },
        { key: "updated_at", label: "更新时间", req: false },
      ],
    },
    cap: {
      filename: "capacity.csv",
      title: "产线产能负荷快照",
      desc: "主键：产线编号 + 核算窗口｜严格区分已确认常规产能与待批加班产能",
      columns: [
        { key: "line_id", label: "生产产线", req: true },
        { key: "window_start", label: "窗口起期", req: false },
        { key: "window_end", label: "窗口止期", req: false },
        { key: "confirmed_capacity", label: "已确认产能(件)", req: true, type: "int" },
        { key: "pending_overtime", label: "待批加班产能(件)", req: true, type: "int" },
      ],
    },
    wms: {
      filename: "wms_inventory.csv",
      title: "WMS 批次库存快照",
      desc: "主键：订单号 + 批次号｜记录成品/半成品在库数量及仓储侧冻结标识",
      columns: [
        { key: "order_id", label: "订单编号", req: true },
        { key: "sku", label: "物料编码", req: false },
        { key: "batch_id", label: "批次编号", req: true },
        { key: "available_qty", label: "在库数量(件)", req: true, type: "int" },
        { key: "wms_hold_status", label: "WMS状态", req: true, enum: ["released", "held"] },
        { key: "recorded_at", label: "快照时间", req: false },
      ],
    },
    qms: {
      filename: "qms_holds.csv",
      title: "QMS 质量检验与冻结记录快照",
      desc: "主键：批次号 + 记录版本｜同批次多条记录自动取最高版本与最新生效时间，放行必须具备签发人",
      columns: [
        { key: "batch_id", label: "批次编号", req: true },
        { key: "hold_status", label: "质检状态", req: true, enum: ["released", "held", "rework_pending_inspection"] },
        { key: "record_version", label: "记录版本", req: true, type: "int" },
        { key: "effective_at", label: "生效时间", req: true },
        { key: "recorded_at", label: "登记时间", req: false },
        { key: "signed_by", label: "质检签发人", req: false },
      ],
    },
  };

  /* ---------------- 标准 FIPS 180-4 SHA-256（兼容 HTTP / HTTPS / 内网环境） ---------------- */
  function sha256Hex(asciiStr) {
    const utf8 = new TextEncoder().encode(asciiStr);
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const bitLen = utf8.length * 8;
    const padLen = ((utf8.length + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(padLen);
    buf.set(utf8);
    buf[utf8.length] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(padLen - 4, bitLen >>> 0, false);

    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));

    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H = H.map((v, idx) => (v + [a, b, c, d, e, f, g, h][idx]) >>> 0);
    }
    return H.map((v) => v.toString(16).padStart(8, "0")).join("");
  }

  /* ---------------- 应用运行态 ---------------- */
  const clauseById = new Map(DATA.clauses.map((c) => [c.id, c]));

  const state = {
    view: "workbench",
    subtab: "audit", // audit | dispatch | review | raw
    dcTable: "erp",
    kpiFilter: "ALL",
    selectedOrderId: null,
    operator: DATA.operators[0],
    ledger: null,
    orderMeta: {},
    snapshotDigest: "",
    orderEvaluations: new Map(), // orderId -> { rr, taskId, orderDigest, drafts, csScript, summary }
    editedNotices: {}, // key: `${taskId}:${pendingId}` -> string
    editedCsScripts: {}, // key: `${taskId}:CS` -> string
    customSummaries: {}, // key: `${taskId}:SUM` -> string
    auditRecords: [],
    gateway: { endpoint: "https://api.deepseek.com/chat/completions", model: "deepseek-chat", apiKey: "" },
    editingRow: null, // { table, index }
  };

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function fmtNum(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return "—";
    return Number(n).toLocaleString("zh-CN");
  }

  function todayCompact() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  }

  function nowIsoLocal() {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function toast(msg, ms = 3400) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.style.display = "none"; }, ms);
  }

  /* ---------------- 本地持久化读取与保存 ---------------- */
  function loadPersistedState() {
    try {
      const savedLedger = localStorage.getItem(STORAGE_KEYS.LEDGER);
      state.ledger = savedLedger ? JSON.parse(savedLedger) : deepClone(DATA.default_ledger);
    } catch (_) {
      state.ledger = deepClone(DATA.default_ledger);
    }
    try {
      const savedMeta = localStorage.getItem(STORAGE_KEYS.META);
      state.orderMeta = savedMeta ? { ...deepClone(DATA.order_meta), ...JSON.parse(savedMeta) } : deepClone(DATA.order_meta);
    } catch (_) {
      state.orderMeta = deepClone(DATA.order_meta);
    }
    try {
      const savedAudit = localStorage.getItem(STORAGE_KEYS.AUDIT);
      state.auditRecords = savedAudit ? JSON.parse(savedAudit) : [];
    } catch (_) {
      state.auditRecords = [];
    }
    try {
      const savedOp = localStorage.getItem(STORAGE_KEYS.OPERATOR);
      if (savedOp) {
        const found = DATA.operators.find((o) => o.name === savedOp);
        if (found) state.operator = found;
      }
    } catch (_) {}
  }

  function persistLedger() {
    try {
      localStorage.setItem(STORAGE_KEYS.LEDGER, JSON.stringify(state.ledger));
      localStorage.setItem(STORAGE_KEYS.META, JSON.stringify(state.orderMeta));
    } catch (_) {}
  }

  function persistAudit() {
    try {
      localStorage.setItem(STORAGE_KEYS.AUDIT, JSON.stringify(state.auditRecords));
    } catch (_) {}
  }

  /* ---------------- 确定性业务拟稿引擎（零外部依赖、100% 符合十大红线） ---------------- */
  function buildDeterministicBriefing(orderId, rr, meta) {
    if (rr.overall_status === "MANUAL_REVIEW") {
      const reasons = [...(rr.input_errors || []), ...(rr.manual_review_reasons || [])];
      return `订单 ${orderId}（${meta.customer} · ${meta.product}）当前触发数据完整性阻断，系统已中止自动核对并转入线下人工核实。原因：${reasons.join("；")}。依据企业数据隔离规定，在源系统快照补齐并重新导入前，不得依据不完整数据调整现场排产或对外答复交期。`;
    }

    const ver = rr.version_check || {};
    const cap = rr.capacity_check || {};
    const qf = rr.quality_findings || [];
    const parts = [];

    if (!ver.approved_version) {
      parts.push(`ERP 当前尚无内部正式签发版本（最新申请版 ${ver.latest_version} 处于“${ERP_STATUS_CN[ver.latest_status] || ver.latest_status}”状态），口头或外部群聊沟通记录不得视同正式批准版本`);
    } else if (ver.latest_version && ver.latest_version !== ver.approved_version) {
      parts.push(`ERP 当前生效批准版本为 ${ver.approved_version}，另存在新申请版本 ${ver.latest_version}（${ERP_STATUS_CN[ver.latest_status] || ver.latest_status}）待闭环会签`);
    } else {
      parts.push(`ERP 当前正式签发版本为 ${ver.approved_version}`);
    }

    const schedConflicts = (ver.findings || []).filter((f) => ["SCHEDULE_BEHIND", "SCHEDULE_AHEAD", "SCHEDULE_WITHOUT_APPROVAL"].includes(f.code));
    if (schedConflicts.length) {
      parts.push(schedConflicts.map((f) => f.text.replace(/。$/, "")).join("；"));
    } else {
      const aligned = (ver.findings || []).find((f) => f.code === "SCHEDULE_ALIGNED");
      if (aligned) parts.push(aligned.text.replace(/。$/, ""));
    }

    const scenarios = cap.scenarios || [];
    if (scenarios.length && cap.confirmed_capacity !== null) {
      const targetSc = scenarios[scenarios.length - 1];
      if (targetSc.gap > 0) {
        let capTxt = `按目标版本 ${targetSc.version}（需求 ${targetSc.qty} 件，交期 ${targetSc.due_date}）核算：产线已确认产能 ${cap.confirmed_capacity} 件 + 检验放行库存 ${cap.usable_inventory} 件 = 有效供给 ${targetSc.supply} 件，存在净缺口 ${targetSc.gap} 件`;
        if (cap.pending_overtime > 0) {
          capTxt += `（另有待批加班产能 ${cap.pending_overtime} 件，未经工厂经理与人事双签前严禁冲抵缺口）`;
        }
        parts.push(capTxt);
      } else {
        parts.push(`按版本 ${targetSc.version}（需求 ${targetSc.qty} 件）核算：已确认产能 ${cap.confirmed_capacity} 件 + 合格库存 ${cap.usable_inventory} 件 = 有效供给 ${targetSc.supply} 件，产能与库存充足无缺口`);
      }
    }

    if (qf.length) {
      parts.push(qf.map((f) => f.text.replace(/。$/, "")).join("；"));
    }

    if ((rr.pending || []).length) {
      parts.push(`当前共识别 ${rr.pending.length} 项跨部门待确认事项，已按职责矩阵拆分为协同确认单，须经相关岗位书面确认后方可执行变更`);
    } else {
      parts.push("当前无阻塞待办事项，产线可按现行已签发计划正常组织生产与交付跟进");
    }

    return parts.join("；") + "。";
  }

  function buildDeterministicDispatches(orderId, rr, meta) {
    const ver = rr.version_check || {};
    const cap = rr.capacity_check || {};
    const scenarios = cap.scenarios || [];
    const latestSc = scenarios.length ? scenarios[scenarios.length - 1] : null;
    const blockedBatches = Object.entries(rr.blocked_qty_by_batch || {});

    return (rr.pending || []).map((p) => {
      let body = "";
      let escalation = "周明远（制造运营总监）";
      let sla = "收到后 2 小时内书面反馈";

      if (p.owner.includes("质量负责人")) {
        escalation = "不可被替代（质量一票否决权）";
        sla = "按 QMS 检验规程独立核查签发";
        const bInfo = blockedBatches.map(([b, q]) => `批次 ${b}（${q} 件）`).join("、") || "关联受控批次";
        body = `【跨部门协同确认单 · ${p.id}】订单 ${orderId}（${meta.product}）涉及质量门禁硬约束中止：${bInfo} 当前未具备有效检验放行条件，系统已将其从可用库存中全额剔除。请质量负责人许文静在 QMS 系统中核查该批次最新检验/复检记录及签发状态，并书面反馈处置结论。注：交期压力不得替代质检放行，本协同单不构成任何放行指令。`;
      } else if (p.owner.includes("工厂经理")) {
        sla = "排产调整前完成双签审批";
        body = `【跨部门协同确认单 · ${p.id}】订单 ${orderId} 按申请版本 ${latestSc ? latestSc.version : ""}（${latestSc ? latestSc.qty : ""} 件）核算存在产能缺口。当前产线申报有待批加班产能 ${cap.pending_overtime || 0} 件，按管理规范未获批前未计入可用产能。请工厂经理与人事部共同核实并书面批复：该 ${cap.pending_overtime || 0} 件加班产能是否准予排班启用及具体可执行时段。`;
      } else if (p.owner.includes("向客户答复后回填")) {
        sla = "与客户书面确认后回填 ERP";
        const gapNum = latestSc ? latestSc.gap : 0;
        body = `【跨部门协同确认单 · ${p.id}】订单 ${orderId}（客户：${meta.customer}）按版本 ${latestSc ? latestSc.version : ""}（${latestSc ? latestSc.qty : ""} 件，目标交期 ${latestSc ? latestSc.due_date : ""}）测算：已确认产线产能 ${cap.confirmed_capacity || 0} 件、合格可用库存 ${cap.usable_inventory || 0} 件，合计有效供给 ${latestSc ? latestSc.supply : 0} 件，净缺口 ${gapNum} 件。请销售负责人与客户协商缺口处置方案（分批调整交期或调整变更数量），取得客户书面确认后回填系统；沟通中严禁将测算排期表述为正式交期承诺。`;
      } else if (p.item.includes("裁定")) {
        body = `【跨部门协同确认单 · ${p.id}】订单 ${orderId} 存在 ERP 与 MES 排产版本不一致冲突（当前 ERP 已批准版本：${ver.approved_version || "无"}，最新变更版本：${ver.latest_version || "—"}）。辅助核对结论不自动替代现场生产计划，请生产计划与销售会签双方立即核实并书面裁定现场排产执行版本，裁定结果落地前车间不得擅自切换未批准版本。`;
      } else {
        body = `【跨部门协同确认单 · ${p.id}】订单 ${orderId} 存在新变更版本 ${ver.latest_version || ""}（当前状态：${ERP_STATUS_CN[ver.latest_status] || "待会签"}，现行已批准版本：${ver.approved_version || "无"}）。请生产计划与销售按变更管理流程完成双签（如涉及冻结批次须同步提请质量审批），明确签发人与生效基准；正式签发前对外仅可同步“变更申请正在内部核算”，严禁按新版本对外承诺交期。`;
      }

      return {
        pending_id: p.id,
        item: p.item,
        audience: p.owner,
        escalation,
        sla,
        facts: p.facts || [],
        default_text: body,
      };
    });
  }

  function buildCustomerServiceScript(orderId, rr, meta) {
    if (rr.overall_status === "MANUAL_REVIEW") {
      return `【客服标准答复口径 · 订单 ${orderId}】您好，贵司订单 ${orderId}（${meta.product}）的变更信息我司已收悉，目前数据与计划部门正在做跨系统台账核对，待内部核实完成后将第一时间由专属销售向您同步进展，当前暂未生成新交期确认。`;
    }
    const ver = rr.version_check || {};
    const cap = rr.capacity_check || {};
    const scenarios = cap.scenarios || [];
    const latestSc = scenarios.length ? scenarios[scenarios.length - 1] : null;

    if (rr.overall_status === "OK" && !(rr.pending || []).length) {
      return `【客服标准答复口径 · 订单 ${orderId}】您好，经核实，贵司订单 ${orderId}（${meta.product}）当前已确认生效版本为 ${ver.approved_version}（数量 ${latestSc ? latestSc.qty : ""} 件，目标交期 ${latestSc ? latestSc.due_date : ""}），车间排产与在库合格物料均已对齐，正按计划正常组织生产。具体发货安排以销售正式出货通知为准。`;
    }

    const baseInfo = ver.approved_version
      ? `当前我司内部已确认生效的执行基准仍为 ${ver.approved_version} 版本`
      : `当前该订单的正式执行版本仍在内部会签确认流程中`;
    const newInfo = ver.latest_version && ver.latest_version !== ver.approved_version
      ? `您新提出的 ${ver.latest_version} 版本（${latestSc ? latestSc.qty + " 件" : ""}）变更申请已录入系统，`
      : "";

    return `【客服标准答复口径 · 订单 ${orderId}】您好，关于贵司订单 ${orderId}（${meta.product}）的进度咨询：${baseInfo}；${newInfo}目前生产计划、销售及相关部门正在对产线负荷与批次物料状态进行内部协同核算（共 ${(rr.pending || []).length} 项内部待确认节点）。待会签核定完成后将由销售专员向您正式反馈方案，本答复仅为进度同步，不构成新交期或数量承诺。`;
  }

  /* ---------------- 核心重算与快照指纹绑定（RL-9） ---------------- */
  function discoverOrderIds(tables) {
    const set = new Set();
    for (const k of ["erp", "mes", "wms"]) {
      for (const row of tables[k] || []) {
        if (row && row.order_id) set.add(String(row.order_id).trim());
      }
    }
    if (!set.size) set.add("O-202610-001");
    return Array.from(set).sort();
  }

  function recomputeAll() {
    const canonicalLedgerJson = JSON.stringify({
      tables: state.ledger.tables,
      errors: state.ledger.errors || [],
      rules: DATA.rules_version,
    });
    state.snapshotDigest = sha256Hex(canonicalLedgerJson);
    state.orderEvaluations.clear();

    const orderIds = discoverOrderIds(state.ledger.tables);
    const datePart = todayCompact();

    for (const oid of orderIds) {
      const rr = ENGINE.evaluate(state.ledger, oid);
      // 推导订单展示元数据（若导入了新订单，自动从 WMS 提取 SKU 并补充默认描述）
      const wmsRow = (state.ledger.tables.wms || []).find((w) => w && w.order_id === oid);
      const mesRow = (state.ledger.tables.mes || []).find((m) => m && m.order_id === oid);
      const baseMeta = state.orderMeta[oid] || {};
      const meta = {
        customer: baseMeta.customer || "企业客户（导入台账）",
        product: baseMeta.product || (wmsRow && wmsRow.sku ? `工业组件 (${wmsRow.sku})` : "订单交付产品"),
        sku: baseMeta.sku || (wmsRow && wmsRow.sku) || "—",
        sales: baseMeta.sales || "陈思雨",
        planner: baseMeta.planner || "王建国",
        workshop: baseMeta.workshop || (mesRow && mesRow.line_id ? `生产车间 · ${mesRow.line_id} 产线` : "待分配产线"),
      };

      const orderPayloadHash = sha256Hex(JSON.stringify({ oid, snapshot: state.snapshotDigest, rr }));
      const taskId = `HH-${datePart}-${orderPayloadHash.slice(0, 8)}`;

      state.orderEvaluations.set(oid, {
        orderId: oid,
        meta,
        rr,
        taskId,
        orderDigest: orderPayloadHash,
        summary: buildDeterministicBriefing(oid, rr, meta),
        dispatches: buildDeterministicDispatches(oid, rr, meta),
        csScript: buildCustomerServiceScript(oid, rr, meta),
      });
    }

    if (!state.selectedOrderId || !state.orderEvaluations.has(state.selectedOrderId)) {
      state.selectedOrderId = orderIds[0] || null;
    }

    updateTopAndNavIndicators();
    renderKpiStrip();
    renderQueue();
    renderWorkspace();
    renderDatacenterView();
    renderAuditView();
  }

  function findReviewForTask(taskId) {
    return state.auditRecords.find((r) => r.task_id === taskId) || null;
  }

  /* ---------------- 顶部与导航栏状态更新 ---------------- */
  function updateTopAndNavIndicators() {
    const total = state.orderEvaluations.size;
    const stopOrConf = Array.from(state.orderEvaluations.values()).filter((e) =>
      ["HARD_STOP", "CONFLICT", "MANUAL_REVIEW"].includes(e.rr.overall_status)
    ).length;

    const navOrderCount = document.getElementById("navOrderCount");
    navOrderCount.textContent = String(total);
    navOrderCount.className = "nav-count" + (stopOrConf > 0 ? " alert" : "");

    const hasDirty = (state.ledger.errors || []).length > 0 ||
      Object.values(state.ledger.tables).some((arr) => (arr || []).some((r) => r === null));
    const navTableStatus = document.getElementById("navTableStatus");
    navTableStatus.textContent = hasDirty ? "异常" : "正常";
    navTableStatus.className = "nav-count" + (hasDirty ? " alert" : "");

    document.getElementById("navAuditCount").textContent = String(state.auditRecords.length);
    document.getElementById("sidebarVersion").textContent = `系统 ${DATA.system_version} · 规则 ${DATA.rules_version}`;

    const badge = document.getElementById("snapshotBadge");
    badge.innerHTML = `<span>批次：<b>${esc(state.ledger.batch_label || "当前导入快照")}</b></span> · <span class="mono">SHA256:${state.snapshotDigest.slice(0, 10)}</span>`;
  }

  /* ---------------- 视图 1：KPI 与左侧队列 ---------------- */
  function renderKpiStrip() {
    const evals = Array.from(state.orderEvaluations.values());
    const counts = {
      ALL: evals.length,
      HARD_STOP: evals.filter((e) => e.rr.overall_status === "HARD_STOP").length,
      CONFLICT: evals.filter((e) => e.rr.overall_status === "CONFLICT").length,
      ATTENTION: evals.filter((e) => e.rr.overall_status === "ATTENTION").length,
      OK: evals.filter((e) => e.rr.overall_status === "OK").length,
      REVIEWED: evals.filter((e) => Boolean(findReviewForTask(e.taskId))).length,
    };

    const cards = [
      { key: "ALL", label: "纳管变更订单", val: counts.ALL, foot: "点击筛选全部队列", cls: "" },
      { key: "HARD_STOP", label: "质量红线中止", val: counts.HARD_STOP, foot: "批次冻结 / 待复检阻断", cls: "k-stop" },
      { key: "CONFLICT", label: "排产版本冲突", val: counts.CONFLICT, foot: "现场旧版 / 未批先排", cls: "k-conf" },
      { key: "ATTENTION", label: "待跨部门协同", val: counts.ATTENTION, foot: "待会签 / 缺口 / 待批加班", cls: "k-att" },
      { key: "OK", label: "正常对齐执行", val: counts.OK, foot: "版本、产能与质量均齐备", cls: "k-ok" },
      { key: "REVIEWED", label: "本批已具名复核", val: `${counts.REVIEWED} / ${counts.ALL}`, foot: "绑定当前快照指纹", cls: "" },
    ];

    document.getElementById("kpiStrip").innerHTML = cards.map((c) => `
      <div class="kpi-card ${c.cls} ${state.kpiFilter === c.key ? "active-filter" : ""}" onclick="HHApp.setKpiFilter('${c.key}')">
        <div class="kpi-label"><span>${esc(c.label)}</span></div>
        <div class="kpi-val">${esc(c.val)}</div>
        <div class="kpi-foot">${esc(c.foot)}</div>
      </div>
    `).join("");
  }

  function setKpiFilter(key) {
    state.kpiFilter = state.kpiFilter === key && key !== "ALL" ? "ALL" : key;
    renderKpiStrip();
    renderQueue();
  }

  function renderQueue() {
    const q = (document.getElementById("orderSearchInput")?.value || "").trim().toLowerCase();
    const list = Array.from(state.orderEvaluations.values()).filter((item) => {
      if (state.kpiFilter === "REVIEWED" && !findReviewForTask(item.taskId)) return false;
      if (state.kpiFilter !== "ALL" && state.kpiFilter !== "REVIEWED" && item.rr.overall_status !== state.kpiFilter) return false;
      if (!q) return true;
      const hay = `${item.orderId} ${item.meta.customer} ${item.meta.product} ${item.meta.sku} ${item.meta.workshop}`.toLowerCase();
      return hay.includes(q);
    });

    const container = document.getElementById("orderQueueList");
    if (!list.length) {
      container.innerHTML = `<div style="padding:26px 16px;text-align:center;color:var(--ink-muted);font-size:13px">当前筛选条件下无匹配订单</div>`;
      return;
    }

    container.innerHTML = list.map((item) => {
      const st = item.rr.overall_status;
      const ver = item.rr.version_check;
      const rev = findReviewForTask(item.taskId);
      const verSummary = ver
        ? `批准:${ver.approved_version || "无"} → 最新:${ver.latest_version || "—"}`
        : "快照异常阻断";
      const revBadge = rev
        ? `<span class="rev-tag ${rev.decision === "approve" ? "rev-approved" : "rev-rejected"}">${rev.decision === "approve" ? "已核准" : (rev.decision === "offline" ? "已转线下" : "已驳回")}</span>`
        : `<span class="rev-tag rev-pending">待复核</span>`;

      return `
        <div class="queue-item ${item.orderId === state.selectedOrderId ? "selected" : ""}" onclick="HHApp.selectOrder('${esc(item.orderId)}')">
          <div class="qi-top">
            <span class="qi-order mono">${esc(item.orderId)}</span>
            <span class="st-badge st-${esc(st)}">${esc(STATUS_META[st]?.label || st)}</span>
          </div>
          <div class="qi-customer">${esc(item.meta.customer)} · ${esc(item.meta.product)}</div>
          <div class="qi-meta">
            <span>${esc(verSummary)}</span>
            ${revBadge}
          </div>
        </div>
      `;
    }).join("");
  }

  function selectOrder(orderId) {
    state.selectedOrderId = orderId;
    renderQueue();
    renderWorkspace();
  }

  function setSubtab(tab) {
    state.subtab = tab;
    renderWorkspace();
  }

  /* ---------------- 规范条款徽章渲染 ---------------- */
  function renderSopTags(factIds) {
    if (!factIds || !factIds.length) return `<span style="color:var(--ink-faint);font-size:12px">—</span>`;
    const uniq = Array.from(new Set(factIds));
    return uniq.map((fid) => {
      const c = clauseById.get(fid);
      if (!c) return "";
      return `<span class="sop-tag" title="${esc(c.sop_code)} ${esc(c.title)}：${esc(c.statement)}（责任人：${esc(c.owner_name)}）">${esc(c.sop_code)} · ${esc(c.title)}</span>`;
    }).join("");
  }

  /* ---------------- 视图 1 右侧：订单核对主工作区 ---------------- */
  function getActiveNoticeText(taskId, dispatch) {
    const key = `${taskId}:${dispatch.pending_id}`;
    return Object.prototype.hasOwnProperty.call(state.editedNotices, key)
      ? state.editedNotices[key]
      : dispatch.default_text;
  }

  function getActiveCsScript(ev) {
    const key = `${ev.taskId}:CS`;
    return Object.prototype.hasOwnProperty.call(state.editedCsScripts, key)
      ? state.editedCsScripts[key]
      : ev.csScript;
  }

  function getActiveSummary(ev) {
    const key = `${ev.taskId}:SUM`;
    return Object.prototype.hasOwnProperty.call(state.customSummaries, key)
      ? state.customSummaries[key]
      : ev.summary;
  }

  function getOrderExtraNumberContext(ev) {
    const t = state.ledger.tables;
    const rows = [
      ...(t.erp || []).filter((r) => r && r.order_id === ev.orderId),
      ...(t.mes || []).filter((r) => r && r.order_id === ev.orderId),
      ...(t.wms || []).filter((r) => r && r.order_id === ev.orderId),
    ];
    return `${ev.orderId} ${JSON.stringify(rows)} 2小时`;
  }

  function collectAllDraftViolations(ev) {
    const extraCtx = getOrderExtraNumberContext(ev);
    const issues = [];
    const csViol = REDLINES.checkEnterpriseNotice(getActiveCsScript(ev), ev.rr, DATA.facts_raw, extraCtx);
    if (csViol.length) issues.push(`客服对外口径：${csViol.join("；")}`);
    for (const d of ev.dispatches) {
      const txt = getActiveNoticeText(ev.taskId, d);
      const v = REDLINES.checkEnterpriseNotice(txt, ev.rr, DATA.facts_raw, extraCtx);
      if (v.length) issues.push(`协同单 ${d.pending_id}（${d.audience}）：${v.join("；")}`);
    }
    return issues;
  }

  function renderWorkspace() {
    const container = document.getElementById("orderWorkspace");
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) {
      container.innerHTML = `<div class="card"><div class="card-bd" style="color:var(--ink-muted)">请在左侧队列选择需要核对的订单。</div></div>`;
      return;
    }

    const { orderId, meta, rr, taskId } = ev;
    const st = rr.overall_status;
    const rev = findReviewForTask(taskId);
    const pendingCount = (rr.pending || []).length;

    // 紧急阻断横幅
    let alertHtml = "";
    if (st === "HARD_STOP") {
      alertHtml = `
        <div class="alert-banner alert-stop">
          <div>
            <div class="alert-banner-title">质量门禁硬约束中止（严禁绕过）</div>
            <div>该订单关联库存批次存在质量冻结、返工待复检或放行无签发人记录。系统已自动冻结相关批次可用量（按 0 计入供给），严禁任何岗位以交期紧迫为由人工冲抵或代签放行，须移交质量负责人（许文静）按 QMS 规程独立处置。</div>
          </div>
        </div>`;
    } else if (st === "CONFLICT") {
      alertHtml = `
        <div class="alert-banner alert-conflict">
          <div>
            <div class="alert-banner-title">ERP 与 MES 排产版本严重冲突</div>
            <div>车间 MES 现行排产版本与 ERP 正式批准版本不一致（存在现场继续生产旧版或未经批准超前排产）。请生产计划与销售会签双方立即完成版本裁定，在书面裁定下达前不得对外确认新交期。</div>
          </div>
        </div>`;
    } else if (st === "MANUAL_REVIEW") {
      const allReasons = [...(rr.input_errors || []), ...(rr.manual_review_reasons || [])];
      alertHtml = `
        <div class="alert-banner alert-manual">
          <div>
            <div class="alert-banner-title">源系统数据异常或缺失 · 已阻断自动结论并转人工核实</div>
            <div>${allReasons.map(esc).join("；")}。请通知数据与系统管理员（沈悦）核查快照导出完整性，严禁使用历史缓存或估算值替代本次核对。</div>
          </div>
        </div>`;
    }

    container.innerHTML = `
      <!-- 订单档案主卡 -->
      <div class="card order-hero">
        <div class="order-hero-top">
          <div>
            <div class="order-id-title">
              <span class="mono">${esc(orderId)}</span>
              <span class="st-badge st-${esc(st)}">${esc(STATUS_META[st]?.label || st)}</span>
              ${rev ? `<span class="rev-tag ${rev.decision === "approve" ? "rev-approved" : "rev-rejected"}">${rev.decision === "approve" ? "已完成具名核准 · " + esc(rev.reviewer) : (rev.decision === "offline" ? "已登记转线下核实 · " + esc(rev.reviewer) : "已驳回重核 · " + esc(rev.reviewer))}</span>` : ""}
            </div>
            <div style="font-size:13px;color:var(--ink-secondary);margin-top:4px">${esc(STATUS_META[st]?.desc || "")}</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-sm" onclick="HHApp.exportSingleOrderAudit()">导出单据审计包 (.json)</button>
            <button class="btn btn-sm btn-primary" onclick="HHApp.printHandoverSheet()">打印 A4 核对交接单</button>
          </div>
        </div>
        <div class="order-meta-grid">
          <div>
            <div class="om-item-label">客户与交付产品</div>
            <div class="om-item-val">${esc(meta.customer)} · ${esc(meta.product)} (${esc(meta.sku)})</div>
          </div>
          <div>
            <div class="om-item-label">承接车间产线 / 责任人</div>
            <div class="om-item-val">${esc(meta.workshop)} ｜ 计划:${esc(meta.planner)} / 销售:${esc(meta.sales)}</div>
          </div>
          <div>
            <div class="om-item-label">核对任务单号（输入强绑定）</div>
            <div class="om-item-val mono">${esc(taskId)}</div>
          </div>
          <div>
            <div class="om-item-label">快照校验指纹 (SHA-256)</div>
            <div class="om-item-val mono" title="${esc(ev.orderDigest)}">${esc(ev.orderDigest.slice(0, 16))}…</div>
          </div>
        </div>
      </div>

      ${alertHtml}

      <!-- 工作区四子页签 -->
      <div class="subtabs">
        <button class="subtab-btn ${state.subtab === "audit" ? "active" : ""}" onclick="HHApp.setSubtab('audit')">四维影响核对</button>
        <button class="subtab-btn ${state.subtab === "dispatch" ? "active" : ""}" onclick="HHApp.setSubtab('dispatch')">
          <span>协同拆单与对外口径</span>
          ${pendingCount > 0 ? `<span class="rev-tag rev-rejected">${pendingCount} 项待办</span>` : ""}
        </button>
        <button class="subtab-btn ${state.subtab === "review" ? "active" : ""}" onclick="HHApp.setSubtab('review')">
          <span>具名复核门禁</span>
          ${rev ? `<span class="rev-tag rev-approved">已留痕</span>` : `<span class="rev-tag rev-pending">待签批</span>`}
        </button>
        <button class="subtab-btn ${state.subtab === "raw" ? "active" : ""}" onclick="HHApp.setSubtab('raw')">五系统原始快照</button>
      </div>

      <div class="subpane ${state.subtab === "audit" ? "active" : ""}" id="sub-audit">${renderSubAudit(ev)}</div>
      <div class="subpane ${state.subtab === "dispatch" ? "active" : ""}" id="sub-dispatch">${renderSubDispatch(ev)}</div>
      <div class="subpane ${state.subtab === "review" ? "active" : ""}" id="sub-review">${renderSubReview(ev)}</div>
      <div class="subpane ${state.subtab === "raw" ? "active" : ""}" id="sub-raw">${renderSubRaw(ev)}</div>
    `;

    renderPrintSheet(ev);
  }

  /* ---- 子页签 1：四维影响核对明细 ---- */
  function renderSubAudit(ev) {
    const { orderId, rr } = ev;
    const t = state.ledger.tables;
    const erpRows = (t.erp || []).filter((r) => r && r.order_id === orderId);
    const mesRows = (t.mes || []).filter((r) => r && r.order_id === orderId);
    const wmsRows = (t.wms || []).filter((r) => r && r.order_id === orderId);
    const qmsAll = (t.qms || []).filter(Boolean);

    const hasGateway = Boolean(state.gateway.apiKey);
    const summaryText = getActiveSummary(ev);

    // 1) ERP & MES 对比表
    const ver = rr.version_check;
    const erpTableHtml = erpRows.length ? `
      <table class="data-table">
        <thead>
          <tr><th>变更版本</th><th>订单数量</th><th>目标交期</th><th>审批状态</th><th>计划会签</th><th>销售会签</th><th>质量审批</th><th>正式签发人 / 时间</th></tr>
        </thead>
        <tbody>
          ${erpRows.map((r) => {
            const isApproved = ver && ver.approved_version === r.change_version && r.status === "released";
            return `<tr>
              <td class="mono"><b>${esc(r.change_version)}</b> ${isApproved ? '<span class="rev-tag rev-approved">当前生效基准</span>' : ""}</td>
              <td class="num"><b>${fmtNum(r.qty)}</b> 件</td>
              <td class="mono">${esc(r.due_date)}</td>
              <td>${esc(ERP_STATUS_CN[r.status] || r.status)}</td>
              <td>${r.countersign_plan === "yes" ? "已签" : "未签"}</td>
              <td>${r.countersign_sales === "yes" ? "已签" : "未签"}</td>
              <td>${r.quality_approval === "yes" ? "已签" : "—"}</td>
              <td>${r.released_by ? `${esc(r.released_by)} <span class="mono" style="color:var(--ink-muted)">(${esc((r.released_at || "").replace("T", " "))})</span>` : '<span style="color:var(--ink-faint)">未签发</span>'}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>` : `<div style="color:var(--conf-fg);font-size:13px">ERP 快照中未检索到订单 ${esc(orderId)} 的有效变更单记录。</div>`;

    const mesTableHtml = mesRows.length ? `
      <table class="data-table" style="margin-top:10px">
        <thead>
          <tr><th>MES 排产单号</th><th>承接产线</th><th>现场执行版本</th><th>排产数量</th><th>与 ERP 批准基准比对结论</th><th>快照更新时间</th></tr>
        </thead>
        <tbody>
          ${mesRows.map((s) => {
            const baseV = ver ? ENGINE.versionNo(ver.approved_version) : null;
            const planV = ENGINE.versionNo(s.planned_version);
            let alignBadge = `<span class="st-badge st-MANUAL_REVIEW">待核实</span>`;
            if (ver) {
              if (!ver.approved_version) alignBadge = `<span class="st-badge st-CONFLICT">无批准基准排产</span>`;
              else if (planV === baseV) alignBadge = `<span class="st-badge st-OK">与批准版一致</span>`;
              else if (planV < baseV) alignBadge = `<span class="st-badge st-CONFLICT">排产滞后（现场做旧版）</span>`;
              else alignBadge = `<span class="st-badge st-CONFLICT">未批先排（超前排产）</span>`;
            }
            return `<tr>
              <td class="mono"><b>${esc(s.schedule_id)}</b></td>
              <td class="mono">${esc(s.line_id)}</td>
              <td class="mono"><b>${esc(s.planned_version)}</b></td>
              <td class="num">${fmtNum(s.qty)} 件</td>
              <td>${alignBadge}</td>
              <td class="mono" style="color:var(--ink-muted)">${esc((s.updated_at || "").replace("T", " "))}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>` : `<div style="color:var(--ink-muted);font-size:13px;margin-top:8px">MES 快照中暂无该订单排产记录。</div>`;

    // 2) 产能与库存供需平衡
    const cap = rr.capacity_check;
    let capSectionHtml = `<div style="color:var(--ink-muted);font-size:13px">因输入快照异常，本次未执行产能供需测算。</div>`;
    if (cap) {
      const scs = cap.scenarios || [];
      const focusSc = scs.length ? scs[scs.length - 1] : null;
      let meterHtml = "";
      if (focusSc && cap.confirmed_capacity !== null && focusSc.qty > 0) {
        const totalRef = Math.max(focusSc.qty, focusSc.supply || 0);
        const capPct = Math.min(100, ((cap.confirmed_capacity / totalRef) * 100)).toFixed(1);
        const invPct = Math.min(100 - parseFloat(capPct), (((cap.usable_inventory || 0) / totalRef) * 100)).toFixed(1);
        const gapPct = focusSc.gap > 0 ? Math.max(0, 100 - parseFloat(capPct) - parseFloat(invPct)).toFixed(1) : 0;
        meterHtml = `
          <div class="supply-meter">
            <div style="display:flex;justify-content:space-between;font-size:12.5px;font-weight:600">
              <span>目标版本 ${esc(focusSc.version)} 供需结构（需求 ${fmtNum(focusSc.qty)} 件 · 交期 ${esc(focusSc.due_date)}）</span>
              <span style="color:${focusSc.gap > 0 ? "var(--conf-fg)" : "var(--ok-fg)"}">${focusSc.gap > 0 ? `净缺口 ${fmtNum(focusSc.gap)} 件` : "供需平衡（缺口 0 件）"}</span>
            </div>
            <div class="meter-bar-track">
              <div class="meter-seg-cap" style="width:${capPct}%" title="产线已确认产能 ${cap.confirmed_capacity} 件"></div>
              <div class="meter-seg-inv" style="width:${invPct}%" title="检验放行可用库存 ${cap.usable_inventory} 件"></div>
              ${focusSc.gap > 0 ? `<div class="meter-seg-gap" style="width:${gapPct}%" title="净缺口 ${focusSc.gap} 件"></div>` : ""}
            </div>
            <div class="meter-legend">
              <span><i class="legend-dot" style="background:#2563eb"></i>已确认常规产能：<b>${fmtNum(cap.confirmed_capacity)}</b> 件</span>
              <span><i class="legend-dot" style="background:#0d9488"></i>合格放行库存：<b>${fmtNum(cap.usable_inventory)}</b> 件</span>
              ${focusSc.gap > 0 ? `<span style="color:var(--conf-fg)"><i class="legend-dot" style="background:#ef4444"></i>供需净缺口：<b>${fmtNum(focusSc.gap)}</b> 件</span>` : ""}
              <span>待批加班产能（单列不计入供给）：<b>${fmtNum(cap.pending_overtime || 0)}</b> 件</span>
            </div>
          </div>`;
      }

      capSectionHtml = `
        ${meterHtml}
        <table class="data-table">
          <thead>
            <tr><th>测算版本</th><th>审批状态</th><th>目标交期</th><th>需求数量</th><th>已确认产线产能</th><th>合格可用库存</th><th>有效总供给</th><th>净缺口</th><th>待批加班(不冲抵)</th></tr>
          </thead>
          <tbody>
            ${scs.length ? scs.map((sc) => `
              <tr>
                <td class="mono"><b>${esc(sc.version)}</b></td>
                <td>${esc(ERP_STATUS_CN[sc.status] || sc.status)}</td>
                <td class="mono">${esc(sc.due_date)}</td>
                <td class="num"><b>${fmtNum(sc.qty)}</b> 件</td>
                <td class="num">${fmtNum(cap.confirmed_capacity)} 件</td>
                <td class="num">${fmtNum(cap.usable_inventory)} 件</td>
                <td class="num">${sc.supply !== undefined ? fmtNum(sc.supply) + " 件" : "—"}</td>
                <td class="num" style="font-weight:700;color:${sc.gap > 0 ? "var(--conf-fg)" : "var(--ok-fg)"}">${sc.gap !== null ? fmtNum(sc.gap) + " 件" : "待核实"}</td>
                <td class="num" style="color:var(--att-fg)">${fmtNum(cap.pending_overtime)} 件</td>
              </tr>`).join("") : `<tr><td colspan="9" style="color:var(--ink-muted)">无版本测算记录</td></tr>`}
          </tbody>
        </table>`;
    }

    // 3) WMS × QMS 批次质量门禁表
    let batchTableHtml = "";
    if (!wmsRows.length) {
      batchTableHtml = `<div style="color:var(--att-fg);font-size:13px">WMS 快照中未检索到该订单的关联库存批次（注意：无库存记录不等同于零库存，须人工核实）。</div>`;
    } else {
      batchTableHtml = `
        <table class="data-table">
          <thead>
            <tr><th>批次编号</th><th>物料编码</th><th>在库数量</th><th>WMS 仓储标识</th><th>QMS 最新质检状态(版本)</th><th>质检签发人</th><th>可计入供给量</th><th>质量门禁判定</th></tr>
          </thead>
          <tbody>
            ${wmsRows.map((inv) => {
              const qRecs = qmsAll
                .filter((q) => q.batch_id === inv.batch_id)
                .sort((a, b) => (a.record_version - b.record_version) || String(a.effective_at).localeCompare(String(b.effective_at)));
              const latestQ = qRecs.length ? qRecs[qRecs.length - 1] : null;
              const isBlocked = Object.prototype.hasOwnProperty.call(rr.blocked_qty_by_batch || {}, inv.batch_id);
              const countable = isBlocked ? 0 : inv.available_qty;

              let gateBadge = `<span class="st-badge st-OK">准予计入供给</span>`;
              if (!latestQ) gateBadge = `<span class="st-badge st-MANUAL_REVIEW">缺质检记录·冻结待查</span>`;
              else if (latestQ.hold_status === "held") gateBadge = `<span class="st-badge st-HARD_STOP">质量冻结·硬中止</span>`;
              else if (latestQ.hold_status === "rework_pending_inspection") gateBadge = `<span class="st-badge st-HARD_STOP">返工未复检·硬中止</span>`;
              else if (!latestQ.signed_by) gateBadge = `<span class="st-badge st-HARD_STOP">无签发人·放行无效</span>`;

              const syncDiff = latestQ && ((inv.wms_hold_status === "held") !== isBlocked);
              return `
                <tr>
                  <td class="mono"><b>${esc(inv.batch_id)}</b></td>
                  <td class="mono">${esc(inv.sku || "—")}</td>
                  <td class="num">${fmtNum(inv.available_qty)} 件</td>
                  <td>${inv.wms_hold_status === "held" ? "仓储冻结" : "仓储正常"} ${syncDiff ? '<span class="rev-tag rev-rejected" title="WMS 与 QMS 状态存在同步延迟，系统严格以 QMS 最新版本为准">同步延迟</span>' : ""}</td>
                  <td>${latestQ ? `${esc(QMS_STATUS_CN[latestQ.hold_status] || latestQ.hold_status)} <span class="mono">(v${esc(latestQ.record_version)})</span>` : '<span style="color:var(--conf-fg)">未登记</span>'}</td>
                  <td>${latestQ && latestQ.signed_by ? esc(latestQ.signed_by) : '<span style="color:var(--ink-faint)">无签发人</span>'}</td>
                  <td class="num" style="font-weight:700;color:${isBlocked ? "var(--conf-fg)" : "var(--ok-fg)"}">${fmtNum(countable)} 件</td>
                  <td>${gateBadge}</td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>`;
    }

    // 4) 全部核查发现项与规范条款映射
    const allFindings = [
      ...((rr.version_check || {}).findings || []),
      ...(rr.quality_findings || []),
      ...((rr.capacity_check || {}).findings || []),
    ];

    return `
      <div class="card">
        <div class="card-hd">
          <div class="card-title">核对执行摘要</div>
          ${hasGateway && rr.overall_status !== "MANUAL_REVIEW" ? `<button class="btn btn-sm" id="btnAiRewrite" onclick="HHApp.runGatewayDrafting()">调用企业语义网关重拟</button>` : ""}
        </div>
        <div class="card-bd">
          <div class="summary-box">${esc(summaryText)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-hd"><div class="card-title">一、ERP 订单变更版本 × MES 现场排产一致性核查</div></div>
        <div class="card-bd">
          ${erpTableHtml}
          ${mesTableHtml}
        </div>
      </div>

      <div class="card">
        <div class="card-hd"><div class="card-title">二、产线已确认产能 × 合格库存供需净额测算</div></div>
        <div class="card-bd">${capSectionHtml}</div>
      </div>

      <div class="card">
        <div class="card-hd"><div class="card-title">三、WMS 在库批次 × QMS 质量检验放行门禁核查</div></div>
        <div class="card-bd">${batchTableHtml}</div>
      </div>

      <div class="card">
        <div class="card-hd"><div class="card-title">四、规则核查明细与企业管理规范依据</div></div>
        <div class="card-bd">
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>规则编码</th><th>风险等级</th><th>核查结论明细</th><th>关联管理制度条款（悬停查看原文）</th></tr></thead>
              <tbody>
                ${allFindings.length ? allFindings.map((f) => `
                  <tr>
                    <td class="mono">${esc(f.code)}</td>
                    <td><span class="st-badge st-${esc(f.level)}">${esc(STATUS_META[f.level]?.label || f.level)}</span></td>
                    <td>${esc(f.text)}</td>
                    <td>${renderSopTags(f.facts)}</td>
                  </tr>`).join("") : `<tr><td colspan="4" style="color:var(--ink-muted)">输入数据异常未进入分项核查，请查看上方阻断说明。</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  /* ---- 子页签 2：协同拆单与对外口径 ---- */
  function renderSubDispatch(ev) {
    const { rr, taskId, dispatches } = ev;
    const extraCtx = getOrderExtraNumberContext(ev);

    const csText = getActiveCsScript(ev);
    const csViolations = REDLINES.checkEnterpriseNotice(csText, rr, DATA.facts_raw, extraCtx);

    const confirmedList = (rr.confirmed || []).length
      ? `<ul style="padding-left:18px;font-size:13px;color:#14532d;margin-bottom:10px">${rr.confirmed.map((c) => `<li style="margin-bottom:4px">${esc(c)}</li>`).join("")}</ul>`
      : `<div style="font-size:13px;color:var(--ink-muted);margin-bottom:10px">当前暂无已核实可对外同步的确认项。</div>`;

    const pendingWarnList = (rr.pending || []).length
      ? `<ul style="padding-left:18px;font-size:13px;color:#78350f">${rr.pending.map((p) => `<li style="margin-bottom:6px"><b>${esc(p.item)}</b>（待 ${esc(p.owner)} 书面确认）<br><span style="font-size:12px;color:#92400e">${esc(p.detail)}</span></li>`).join("")}</ul>`
      : `<div style="font-size:13px;color:var(--ok-fg)">当前无内部待批阻塞项，可按现行正式版本同步常规生产进度。</div>`;

    return `
      <div class="card">
        <div class="card-hd">
          <div class="card-title">客户服务与销售对外答复安全边界（严格隔离“已核实事实”与“内部待批项”）</div>
          <div style="display:flex;gap:8px;align-items:center">
            <span class="compliance-pill ${csViolations.length ? "comp-bad" : "comp-ok"}" id="csCompBadge">
              ${csViolations.length ? `拦截 ${csViolations.length} 项红线违规` : "合规红线校验通过"}
            </span>
            <button class="btn btn-sm" onclick="HHApp.resetCsScript()">恢复标准话术</button>
            <button class="btn btn-sm btn-primary" onclick="HHApp.copyCsScript()">复制客服标准话术</button>
          </div>
        </div>
        <div class="card-bd">
          <div class="script-split">
            <div class="safe-box">
              <div style="font-weight:700;color:#166534;margin-bottom:6px;font-size:13px">已核实事实与对外标准答复话术（可直接编辑，实时校验红线）</div>
              ${confirmedList}
              <textarea rows="4" id="csScriptTextarea" oninput="HHApp.onCsScriptInput(this.value)">${esc(csText)}</textarea>
              <div id="csViolationBox">${csViolations.length ? `<div class="violation-list">${csViolations.map(esc).join("<br>")}</div>` : ""}</div>
            </div>
            <div class="forbid-box">
              <div style="font-weight:700;color:#92400e;margin-bottom:6px;font-size:13px">严禁对外承诺事项清单（未闭环前仅可答复“正在内部核实”）</div>
              ${pendingWarnList}
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-hd">
          <div class="card-title">内部跨部门协同确认单（共 ${dispatches.length} 项，按岗位职责自动拆单）</div>
          ${dispatches.length ? `<button class="btn btn-sm btn-primary" onclick="HHApp.copyAllDispatches()">一键复制全部协同通知单</button>` : ""}
        </div>
        <div class="card-bd">
          ${dispatches.length ? dispatches.map((d, idx) => {
            const txt = getActiveNoticeText(taskId, d);
            const viols = REDLINES.checkEnterpriseNotice(txt, rr, DATA.facts_raw, extraCtx);
            return `
              <div class="dispatch-card ${viols.length ? "has-violation" : ""}" id="dcard-${esc(d.pending_id)}">
                <div class="dispatch-hd">
                  <div>
                    <span class="dispatch-role">${esc(d.pending_id)} · ${esc(d.item)}</span>
                    <span style="font-size:12px;color:var(--ink-muted);margin-left:8px">主责岗位：<b>${esc(d.audience)}</b> ｜ 升级对象：${esc(d.escalation)} ｜ 时效：${esc(d.sla)}</span>
                  </div>
                  <div style="display:flex;gap:6px;align-items:center">
                    <span class="compliance-pill ${viols.length ? "comp-bad" : "comp-ok"}" id="dcomp-${esc(d.pending_id)}">
                      ${viols.length ? `红线阻断 (${viols.length})` : "红线校验通过"}
                    </span>
                    <button class="btn btn-sm" onclick="HHApp.resetDispatchText('${esc(d.pending_id)}')">重置</button>
                    <button class="btn btn-sm btn-primary" onclick="HHApp.copyDispatchText(${idx})">复制协同单</button>
                  </div>
                </div>
                <div style="margin-bottom:6px">${renderSopTags(d.facts)}</div>
                <textarea rows="3" oninput="HHApp.onDispatchInput('${esc(d.pending_id)}', this.value)">${esc(txt)}</textarea>
                <div id="dviol-${esc(d.pending_id)}">${viols.length ? `<div class="violation-list">${viols.map(esc).join("<br>")}</div>` : ""}</div>
              </div>
            `;
          }).join("") : `<div style="color:var(--ok-fg);font-size:13.5px">该订单各项核对指标均已对齐，无需发起跨部门异常协同单。</div>`}
        </div>
      </div>
    `;
  }

  function onCsScriptInput(val) {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    state.editedCsScripts[`${ev.taskId}:CS`] = val;
    const viols = REDLINES.checkEnterpriseNotice(val, ev.rr, DATA.facts_raw, getOrderExtraNumberContext(ev));
    const badge = document.getElementById("csCompBadge");
    if (badge) {
      badge.className = `compliance-pill ${viols.length ? "comp-bad" : "comp-ok"}`;
      badge.textContent = viols.length ? `拦截 ${viols.length} 项红线违规` : "合规红线校验通过";
    }
    const box = document.getElementById("csViolationBox");
    if (box) box.innerHTML = viols.length ? `<div class="violation-list">${viols.map(esc).join("<br>")}</div>` : "";
  }

  function onDispatchInput(pendingId, val) {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    state.editedNotices[`${ev.taskId}:${pendingId}`] = val;
    const viols = REDLINES.checkEnterpriseNotice(val, ev.rr, DATA.facts_raw, getOrderExtraNumberContext(ev));
    const card = document.getElementById(`dcard-${pendingId}`);
    if (card) card.className = `dispatch-card ${viols.length ? "has-violation" : ""}`;
    const badge = document.getElementById(`dcomp-${pendingId}`);
    if (badge) {
      badge.className = `compliance-pill ${viols.length ? "comp-bad" : "comp-ok"}`;
      badge.textContent = viols.length ? `红线阻断 (${viols.length})` : "红线校验通过";
    }
    const box = document.getElementById(`dviol-${pendingId}`);
    if (box) box.innerHTML = viols.length ? `<div class="violation-list">${viols.map(esc).join("<br>")}</div>` : "";
  }

  function resetCsScript() {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    delete state.editedCsScripts[`${ev.taskId}:CS`];
    renderWorkspace();
    toast("已恢复标准客服答复话术");
  }

  function resetDispatchText(pendingId) {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    delete state.editedNotices[`${ev.taskId}:${pendingId}`];
    renderWorkspace();
    toast(`已恢复协同单 ${pendingId} 标准拟稿`);
  }

  function copyTextToClipboard(text, label) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast(`已复制${label}至剪贴板，可直接粘贴至企微/飞书/邮件`)).catch(() => fallbackCopy(text, label));
    } else {
      fallbackCopy(text, label);
    }
  }

  function fallbackCopy(text, label) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    toast(`已复制${label}至剪贴板`);
  }

  function copyCsScript() {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    const txt = getActiveCsScript(ev);
    const viols = REDLINES.checkEnterpriseNotice(txt, ev.rr, DATA.facts_raw, getOrderExtraNumberContext(ev));
    if (viols.length) {
      toast("复制已拦截：当前客服话术存在红线违规表述，请先修正后再对外使用", 4500);
      return;
    }
    copyTextToClipboard(txt, "客服对外标准话术");
  }

  function copyDispatchText(idx) {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    const d = ev.dispatches[idx];
    if (!d) return;
    const txt = getActiveNoticeText(ev.taskId, d);
    const viols = REDLINES.checkEnterpriseNotice(txt, ev.rr, DATA.facts_raw, getOrderExtraNumberContext(ev));
    if (viols.length) {
      toast(`复制已拦截：协同单 ${d.pending_id} 违反合规红线，请先修正`, 4500);
      return;
    }
    const formatted = `${txt}\n—— 关联任务单号：${ev.taskId} ｜ 发起作业人：${state.operator.name}（${state.operator.role}）`;
    copyTextToClipboard(formatted, `协同单 ${d.pending_id}（主责：${d.audience}）`);
  }

  function copyAllDispatches() {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    const allViols = collectAllDraftViolations(ev);
    if (allViols.length) {
      toast("存在未消除的合规红线违规项，请先在编辑框内修正", 4500);
      return;
    }
    const lines = [
      `《华衡智造 · 订单变更跨部门协同分派清单》`,
      `订单编号：${ev.orderId}（${ev.meta.customer} · ${ev.meta.product}）`,
      `核对状态：${STATUS_META[ev.rr.overall_status]?.label} ｜ 任务单号：${ev.taskId}`,
      `----------------------------------------`,
      ...ev.dispatches.map((d) => `【${d.pending_id}｜主责：${d.audience}｜时效：${d.sla}】\n${getActiveNoticeText(ev.taskId, d)}`),
    ];
    copyTextToClipboard(lines.join("\n\n"), "全部跨部门协同通知单");
  }

  /* ---- 子页签 3：具名复核门禁 ---- */
  function renderSubReview(ev) {
    const { rr, taskId, orderDigest } = ev;
    const existing = findReviewForTask(taskId);
    const violations = collectAllDraftViolations(ev);
    const isManual = rr.overall_status === "MANUAL_REVIEW";

    if (existing) {
      const decisionLabel = existing.decision === "approve"
        ? "核准归档并准予下发协同单"
        : (existing.decision === "offline" ? "已登记转入线下人工核查" : "驳回重核（当次协同单作废）");
      return `
        <div class="card">
          <div class="card-hd">
            <div class="card-title">具名复核已完成留痕（不可篡改 · 绑定当前快照哈希）</div>
            <span class="st-badge ${existing.decision === "approve" ? "st-OK" : "st-ATTENTION"}">${esc(decisionLabel)}</span>
          </div>
          <div class="card-bd">
            <table class="data-table">
              <tbody>
                <tr><th style="width:180px">绑定任务单号</th><td class="mono"><b>${esc(existing.task_id)}</b></td></tr>
                <tr><th>订单快照 SHA-256</th><td class="mono">${esc(existing.order_digest)}</td></tr>
                <tr><th>具名复核人 / 岗位</th><td><b>${esc(existing.reviewer)}</b>（${esc(existing.reviewer_role)}）</td></tr>
                <tr><th>复核签署时间</th><td class="mono">${esc(existing.reviewed_at)}</td></tr>
                <tr><th>复核结论与签署意见</th><td><b>${esc(decisionLabel)}</b> — ${esc(existing.note || "无补充备注")}</td></tr>
              </tbody>
            </table>
            <div style="margin-top:12px;font-size:12px;color:var(--ink-muted)">
              注：依据红线 RL-9 与 RL-10，同一任务单号复核记录锁定不可重复修改；一旦源系统导入新快照或任何台账数值发生变动，系统将自动生成新任务单号并要求重新履行复核程序。
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="card">
        <div class="card-hd">
          <div class="card-title">人工具名复核门禁（协同单对外流转前必经关卡）</div>
          <span class="mono" style="font-size:12px;color:var(--ink-muted)">任务单号：${esc(taskId)}</span>
        </div>
        <div class="card-bd">
          ${violations.length ? `
            <div class="alert-banner alert-stop">
              <div>
                <div class="alert-banner-title">存在未通过红线校验的编辑内容，核准按钮已自动锁定</div>
                <div>${violations.map(esc).join("<br>")}</div>
              </div>
            </div>` : ""}

          ${isManual ? `
            <div class="alert-banner alert-manual">
              <div>
                <div class="alert-banner-title">数据异常状态不可执行常规核准放行</div>
                <div>当前订单源系统快照缺失关键记录或包含脏数据（RL-5）。仅允许登记“转线下人工核实”并通知数据管理员沈悦修复快照。</div>
              </div>
            </div>` : ""}

          <div class="form-grid" style="margin-bottom:14px">
            <div class="form-field">
              <label>具名复核人姓名 *</label>
              <input type="text" class="input-text" id="revNameInput" value="${esc(state.operator.name)}">
            </div>
            <div class="form-field">
              <label>复核人岗位与部门 *</label>
              <input type="text" class="input-text" id="revRoleInput" value="${esc(state.operator.role)}（${esc(state.operator.dept)}）">
            </div>
            <div class="form-field" style="grid-column: 1 / -1">
              <label>复核签署意见 / 处置备注</label>
              <input type="text" class="input-text" id="revNoteInput" placeholder="${isManual ? "例如：已通知数字化部沈悦补导 QMS 质检表，当次由计划员线下核对" : "例如：已核实版本与产能缺口数据，准予按拆单结果发起跨部门会签"}">
            </div>
          </div>

          <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-bottom:16px;cursor:pointer">
            <input type="checkbox" id="revAckCheckbox">
            <span>本人已核对上述 ERP/MES 版本、产能库存缺口及 QMS 批次状态，确认所有协同单及对外口径不含未授权交期承诺与越权质量放行（快照指纹 <span class="mono">${esc(orderDigest.slice(0, 12))}</span>）。</span>
          </label>

          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${isManual
              ? `<button class="btn btn-primary" onclick="HHApp.submitReview('offline')">登记转线下人工核实并归档</button>`
              : `<button class="btn btn-success" ${violations.length ? "disabled" : ""} onclick="HHApp.submitReview('approve')">核准归档并准予下发协同单</button>
                 <button class="btn btn-danger" onclick="HHApp.submitReview('reject')">驳回重核</button>`
            }
          </div>
        </div>
      </div>
    `;
  }

  function submitReview(decision) {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    const reviewer = (document.getElementById("revNameInput")?.value || "").trim();
    const roleStr = (document.getElementById("revRoleInput")?.value || "").trim();
    const note = (document.getElementById("revNoteInput")?.value || "").trim();
    const ack = document.getElementById("revAckCheckbox")?.checked;

    if (!reviewer) {
      toast("请填写具名复核人真实姓名");
      return;
    }
    if (!ack) {
      toast("请先勾选复核责任确认声明");
      return;
    }
    if (decision === "approve") {
      if (ev.rr.overall_status === "MANUAL_REVIEW") {
        toast("数据异常订单禁止核准通过，请登记转线下人工核实");
        return;
      }
      const viols = collectAllDraftViolations(ev);
      if (viols.length) {
        toast("存在红线违规内容，请先修正协同单或客服口径");
        return;
      }
    }

    const record = {
      task_id: ev.taskId,
      order_id: ev.orderId,
      customer: ev.meta.customer,
      product: ev.meta.product,
      overall_status: ev.rr.overall_status,
      snapshot_digest: state.snapshotDigest,
      order_digest: ev.orderDigest,
      rules_version: DATA.rules_version,
      decision,
      reviewer,
      reviewer_role: roleStr || state.operator.role,
      reviewer_dept: state.operator.dept,
      note,
      reviewed_at: nowIsoLocal(),
      summary_snapshot: getActiveSummary(ev),
      cs_script_snapshot: getActiveCsScript(ev),
      dispatches_snapshot: ev.dispatches.map((d) => ({
        pending_id: d.pending_id,
        audience: d.audience,
        text: getActiveNoticeText(ev.taskId, d),
      })),
    };

    state.auditRecords.unshift(record);
    persistAudit();
    updateTopAndNavIndicators();
    renderKpiStrip();
    renderQueue();
    renderWorkspace();
    renderAuditView();
    toast(`复核记录已写入审计台账（任务单号：${ev.taskId}）`);
  }

  /* ---- 子页签 4：关联原始台账快照 ---- */
  function renderSubRaw(ev) {
    const { orderId } = ev;
    const t = state.ledger.tables;
    const erp = (t.erp || []).filter((r) => r && r.order_id === orderId);
    const mes = (t.mes || []).filter((r) => r && r.order_id === orderId);
    const lines = new Set(mes.map((m) => m.line_id));
    const cap = (t.cap || []).filter((r) => r && lines.has(r.line_id));
    const wms = (t.wms || []).filter((r) => r && r.order_id === orderId);
    const batches = new Set(wms.map((w) => w.batch_id));
    const qms = (t.qms || []).filter((r) => r && batches.has(r.batch_id));

    const renderMiniTable = (key, rows) => {
      const schema = TABLE_SCHEMAS[key];
      return `
        <div class="card">
          <div class="card-hd">
            <div class="card-title">${esc(schema.title)}（关联记录 ${rows.length} 条）</div>
            <button class="btn btn-sm" onclick="HHApp.jumpToDataTable('${key}')">前往台账中心编辑</button>
          </div>
          <div class="card-bd">
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr>${schema.columns.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>
                <tbody>
                  ${rows.length ? rows.map((r) => `<tr>${schema.columns.map((c) => `<td class="mono">${esc(r[c.key] ?? "")}</td>`).join("")}</tr>`).join("")
                  : `<tr><td colspan="${schema.columns.length}" style="color:var(--ink-muted)">无关联记录</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>
        </div>`;
    };

    return [
      renderMiniTable("erp", erp),
      renderMiniTable("mes", mes),
      renderMiniTable("cap", cap),
      renderMiniTable("wms", wms),
      renderMiniTable("qms", qms),
    ].join("");
  }

  function jumpToDataTable(tableKey) {
    state.dcTable = tableKey;
    switchView("datacenter");
  }

  /* ---------------- 视图 2：五系统数据中心（CSV UTF-8/GBK 导入、导出、CRUD） ---------------- */
  function parseCsvText(text) {
    const clean = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const rows = [];
    let row = [], cur = "", inQuotes = false;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"' && clean[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cur += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ",") { row.push(cur.trim()); cur = ""; }
        else if (ch === "\n") {
          row.push(cur.trim());
          if (row.some((cell) => cell !== "")) rows.push(row);
          row = []; cur = "";
        } else cur += ch;
      }
    }
    row.push(cur.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
    return rows;
  }

  async function decodeFileSmart(file) {
    const buf = await file.arrayBuffer();
    try {
      const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
      return utf8Decoder.decode(buf);
    } catch (_) {
      try {
        const gbkDecoder = new TextDecoder("gb18030", { fatal: false });
        return gbkDecoder.decode(buf);
      } catch (e) {
        return new TextDecoder().decode(buf);
      }
    }
  }

  function detectTableType(filename, headers) {
    const hset = new Set(headers.map((h) => h.toLowerCase()));
    if (hset.has("change_version") && hset.has("due_date")) return "erp";
    if (hset.has("schedule_id") && hset.has("planned_version")) return "mes";
    if (hset.has("confirmed_capacity") && hset.has("pending_overtime")) return "cap";
    if (hset.has("available_qty") && hset.has("wms_hold_status")) return "wms";
    if (hset.has("hold_status") && hset.has("record_version")) return "qms";

    const fn = filename.toLowerCase();
    for (const k of ["erp", "mes", "cap", "wms", "qms"]) {
      if (fn.includes(k)) return k;
    }
    return null;
  }

  async function handleFileSelect(fileList) {
    if (!fileList || !fileList.length) return;
    const importedTables = {};
    const importErrors = [];
    const importedNames = [];

    for (const file of Array.from(fileList)) {
      const text = await decodeFileSmart(file);
      if (file.name.toLowerCase().endsWith(".json")) {
        try {
          const obj = JSON.parse(text);
          if (obj && obj.tables) {
            state.ledger = {
              batch_label: `JSON 快照导入 (${file.name} · ${nowIsoLocal()})`,
              exported_at: nowIsoLocal(),
              tables: obj.tables,
              errors: obj.errors || [],
            };
            persistLedger();
            recomputeAll();
            toast(`已成功导入完整 JSON 快照包：${file.name}`);
            return;
          }
        } catch (err) {
          toast(`JSON 解析失败：${err.message}`);
          return;
        }
      }

      const matrix = parseCsvText(text);
      if (!matrix.length) {
        importErrors.push(`${file.name}：文件内容为空`);
        continue;
      }
      const headers = matrix[0];
      const tkey = detectTableType(file.name, headers);
      if (!tkey) {
        importErrors.push(`${file.name}：无法匹配五系统标准表头，请下载标准 CSV 模板核对列名`);
        continue;
      }

      const schema = TABLE_SCHEMAS[tkey];
      const missingCols = schema.columns.filter((c) => c.req && !headers.includes(c.key)).map((c) => c.key);
      if (missingCols.length) {
        importErrors.push(`${file.name}（${schema.title}）：缺少必填列 ${missingCols.join(", ")}`);
        importedTables[tkey] = [];
        continue;
      }

      const parsedRows = [];
      for (let rIdx = 1; rIdx < matrix.length; rIdx++) {
        const rawRow = matrix[rIdx];
        const obj = {};
        let rowDirty = false;
        headers.forEach((h, cIdx) => { obj[h] = rawRow[cIdx] ?? ""; });

        for (const col of schema.columns) {
          const val = String(obj[col.key] ?? "").trim();
          if (col.req && val === "") {
            importErrors.push(`${schema.filename} 第 ${rIdx} 行必填字段 ${col.key} 为空`);
            rowDirty = true;
          } else if (col.type === "int") {
            if (!/^-?\d+$/.test(val) || parseInt(val, 10) < 0) {
              importErrors.push(`${schema.filename} 第 ${rIdx} 行 ${col.key} 不是有效非负整数：'${val}'`);
              rowDirty = true;
            } else {
              obj[col.key] = parseInt(val, 10);
            }
          } else if (col.enum && val !== "" && !col.enum.includes(val)) {
            importErrors.push(`${schema.filename} 第 ${rIdx} 行 ${col.key} 状态值非法：'${val}'（允许值：${col.enum.join("/")}）`);
            rowDirty = true;
          } else {
            obj[col.key] = val;
          }
        }
        // 严格遵循 RL-5：存在脏行则推入 null 触发整批转人工，绝不静默丢弃脏行
        parsedRows.push(rowDirty ? null : obj);
      }

      importedTables[tkey] = parsedRows;
      importedNames.push(schema.title);
    }

    if (Object.keys(importedTables).length || importErrors.length) {
      for (const [k, rows] of Object.entries(importedTables)) {
        state.ledger.tables[k] = rows;
      }
      state.ledger.errors = importErrors;
      state.ledger.batch_label = `CSV 导入批次（${nowIsoLocal()} · 更新 ${Object.keys(importedTables).length} 张表）`;
      state.ledger.exported_at = nowIsoLocal();
      persistLedger();
      recomputeAll();
      toast(importErrors.length
        ? `导入完成，但检测到 ${importErrors.length} 项数据异常，已按红线 RL-5 触发整批拦截`
        : `已成功导入并核对：${importedNames.join("、")}`);
    }
    const inp = document.getElementById("csvFileInput");
    if (inp) inp.value = "";
  }

  function renderDatacenterView() {
    for (const k of Object.keys(TABLE_SCHEMAS)) {
      const el = document.getElementById(`cnt-${k}`);
      if (el) el.textContent = String((state.ledger.tables[k] || []).length);
    }

    document.querySelectorAll("#dcTableTabs .subtab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.table === state.dcTable);
    });

    const errBox = document.getElementById("datacenterErrorBox");
    const errs = state.ledger.errors || [];
    const hasNull = Object.values(state.ledger.tables).some((arr) => (arr || []).some((x) => x === null));
    if (errs.length || hasNull) {
      errBox.innerHTML = `
        <div class="alert-banner alert-stop" style="margin-bottom:0">
          <div style="flex:1">
            <div class="alert-banner-title">快照校验未通过（红线 RL-5 脏数据整批拦截已生效）</div>
            <div>${errs.map(esc).join("<br>") || "台账中包含无法解析的异常记录行。"}</div>
          </div>
          <button class="btn btn-sm" onclick="HHApp.clearDirtyErrors()">清理异常行并恢复校验</button>
        </div>`;
    } else {
      errBox.innerHTML = `
        <div style="padding:9px 14px;background:var(--ok-bg);border:1px solid var(--ok-bd);border-radius:var(--radius-md);color:var(--ok-fg);font-size:12.5px">
          当前五系统快照结构与数据类型校验全部通过（共 ${discoverOrderIds(state.ledger.tables).length} 笔关联订单，快照指纹 <span class="mono">${state.snapshotDigest.slice(0, 16)}</span>）。
        </div>`;
    }

    const schema = TABLE_SCHEMAS[state.dcTable];
    document.getElementById("dcTableDesc").textContent = `${schema.title}（标准文件名：${schema.filename}）— ${schema.desc}`;

    const rows = state.ledger.tables[state.dcTable] || [];
    document.getElementById("dcTableContainer").innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            ${schema.columns.map((c) => `<th>${esc(c.label)}<br><span class="mono" style="font-weight:400;color:var(--ink-faint)">${esc(c.key)}</span></th>`).join("")}
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${rows.length ? rows.map((r, idx) => {
            if (r === null) {
              return `<tr style="background:#fef2f2"><td class="mono">${idx + 1}</td><td colspan="${schema.columns.length}" style="color:var(--conf-fg);font-weight:600">异常脏数据占位行（导入校验未通过）</td><td><button class="btn btn-sm btn-danger" onclick="HHApp.deleteTableRow('${state.dcTable}', ${idx})">移除</button></td></tr>`;
            }
            return `<tr>
              <td class="mono" style="color:var(--ink-muted)">${idx + 1}</td>
              ${schema.columns.map((c) => `<td class="mono">${esc(r[c.key] ?? "")}</td>`).join("")}
              <td style="white-space:nowrap">
                <button class="btn btn-sm" onclick="HHApp.openRowEditModal('${state.dcTable}', ${idx})">编辑</button>
                <button class="btn btn-sm btn-danger" onclick="HHApp.deleteTableRow('${state.dcTable}', ${idx})">删除</button>
              </td>
            </tr>`;
          }).join("") : `<tr><td colspan="${schema.columns.length + 2}" style="text-align:center;color:var(--ink-muted);padding:20px">当前表暂无记录</td></tr>`}
        </tbody>
      </table>
    `;
  }

  function switchDataTable(tkey) {
    state.dcTable = tkey;
    renderDatacenterView();
  }

  function clearDirtyErrors() {
    for (const k of Object.keys(state.ledger.tables)) {
      state.ledger.tables[k] = (state.ledger.tables[k] || []).filter((r) => r !== null);
    }
    state.ledger.errors = [];
    persistLedger();
    recomputeAll();
    toast("已清理异常脏数据行并重新完成全表核对");
  }

  function deleteTableRow(tkey, idx) {
    state.ledger.tables[tkey].splice(idx, 1);
    state.ledger.batch_label = `在线台账维护（${nowIsoLocal()}）`;
    persistLedger();
    recomputeAll();
    toast("记录已删除，核对结论与快照哈希已实时更新");
  }

  function openRowEditModal(tkey, idx) {
    const schema = TABLE_SCHEMAS[tkey];
    const isNew = idx === -1;
    const current = isNew ? {} : (state.ledger.tables[tkey][idx] || {});
    state.editingRow = { table: tkey, index: idx };

    document.getElementById("rowEditTitle").textContent = `${isNew ? "新增" : "编辑"} — ${schema.title}`;
    document.getElementById("rowEditBody").innerHTML = `
      <div class="form-grid">
        ${schema.columns.map((col) => {
          const val = current[col.key] ?? "";
          if (col.enum) {
            return `<div class="form-field">
              <label>${esc(col.label)} (${esc(col.key)})${col.req ? " *" : ""}</label>
              <select class="input-select" id="re_${col.key}">
                ${col.enum.map((opt) => `<option value="${esc(opt)}" ${val === opt ? "selected" : ""}>${esc(opt)}</option>`).join("")}
              </select>
            </div>`;
          }
          return `<div class="form-field">
            <label>${esc(col.label)} (${esc(col.key)})${col.req ? " *" : ""}</label>
            <input type="${col.type === "int" ? "number" : "text"}" class="input-text" id="re_${col.key}" value="${esc(val)}">
          </div>`;
        }).join("")}
      </div>
    `;
    document.getElementById("rowEditModal").classList.add("open");
  }

  function addTableRow() {
    openRowEditModal(state.dcTable, -1);
  }

  function closeRowEditModal() {
    document.getElementById("rowEditModal").classList.remove("open");
    state.editingRow = null;
  }

  function saveRowEdit() {
    if (!state.editingRow) return;
    const { table, index } = state.editingRow;
    const schema = TABLE_SCHEMAS[table];
    const rowObj = {};

    for (const col of schema.columns) {
      const raw = (document.getElementById(`re_${col.key}`)?.value || "").trim();
      if (col.req && raw === "") {
        toast(`请填写必填字段：${col.label}`);
        return;
      }
      if (col.type === "int") {
        if (!/^\d+$/.test(raw)) {
          toast(`字段“${col.label}”必须为非负整数`);
          return;
        }
        rowObj[col.key] = parseInt(raw, 10);
      } else {
        rowObj[col.key] = raw;
      }
    }

    if (index === -1) state.ledger.tables[table].push(rowObj);
    else state.ledger.tables[table][index] = rowObj;

    state.ledger.batch_label = `在线台账维护（${nowIsoLocal()}）`;
    closeRowEditModal();
    persistLedger();
    recomputeAll();
    toast("台账已保存，关联订单核对结果已同步更新");
  }

  function downloadBlob(filename, content, mime = "text/csv;charset=utf-8") {
    const bom = mime.startsWith("text/csv") ? "\uFEFF" : "";
    const blob = new Blob([bom + content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function rowsToCsv(schema, rows) {
    const header = schema.columns.map((c) => c.key).join(",");
    const body = rows.filter(Boolean).map((r) =>
      schema.columns.map((c) => {
        const s = String(r[c.key] ?? "");
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      }).join(",")
    );
    return [header, ...body].join("\r\n");
  }

  function downloadCsvTemplates() {
    const sample = DATA.default_ledger.tables;
    let delay = 0;
    for (const [k, schema] of Object.entries(TABLE_SCHEMAS)) {
      setTimeout(() => {
        downloadBlob(schema.filename, rowsToCsv(schema, (sample[k] || []).slice(0, 2)));
      }, delay);
      delay += 180;
    }
    toast("正在下载五系统标准 CSV 导入模板（含 UTF-8 BOM，可直接用 Excel 打开填写）");
  }

  function exportCurrentLedgerCsv() {
    let delay = 0;
    for (const [k, schema] of Object.entries(TABLE_SCHEMAS)) {
      setTimeout(() => {
        downloadBlob(schema.filename, rowsToCsv(schema, state.ledger.tables[k] || []));
      }, delay);
      delay += 180;
    }
    toast("已导出当前五系统全量快照 CSV 文件");
  }

  function resetDefaultLedger() {
    state.ledger = deepClone(DATA.default_ledger);
    state.orderMeta = deepClone(DATA.order_meta);
    persistLedger();
    recomputeAll();
    toast("已恢复默认早班全厂同步台账");
  }

  /* ---------------- 快速录入新订单向导 ---------------- */
  function openNewOrderModal() {
    document.getElementById("newOrderModal").classList.add("open");
  }

  function closeNewOrderModal() {
    document.getElementById("newOrderModal").classList.remove("open");
  }

  function submitNewOrder() {
    const oid = document.getElementById("noOrderId").value.trim();
    const customer = document.getElementById("noCustomer").value.trim();
    const product = document.getElementById("noProduct").value.trim();
    const sku = document.getElementById("noSku").value.trim();
    const baseVer = document.getElementById("noBaseVer").value.trim();
    const baseQty = parseInt(document.getElementById("noBaseQty").value, 10) || 0;
    const newVer = document.getElementById("noNewVer").value.trim();
    const newQty = parseInt(document.getElementById("noNewQty").value, 10) || 0;
    const newStatus = document.getElementById("noNewStatus").value;
    const dueDate = document.getElementById("noDueDate").value;
    const schedId = document.getElementById("noSchedId").value.trim();
    const lineId = document.getElementById("noLineId").value.trim();
    const planVer = document.getElementById("noPlanVer").value.trim();
    const capVal = parseInt(document.getElementById("noCap").value, 10) || 0;
    const otVal = parseInt(document.getElementById("noOt").value, 10) || 0;
    const batchId = document.getElementById("noBatchId").value.trim();
    const invQty = parseInt(document.getElementById("noInvQty").value, 10) || 0;
    const qmsStatus = document.getElementById("noQmsStatus").value;
    const qmsSigner = document.getElementById("noQmsSigner").value.trim();

    if (!oid || !customer || !newVer || newQty <= 0 || !dueDate) {
      toast("请完整填写订单编号、客户名称、新变更版本、数量与目标交期");
      return;
    }

    const ts = nowIsoLocal().replace(" ", "T");
    const t = state.ledger.tables;
    t.erp = (t.erp || []).filter((r) => !r || r.order_id !== oid);
    t.mes = (t.mes || []).filter((r) => !r || r.order_id !== oid);
    t.wms = (t.wms || []).filter((r) => !r || r.order_id !== oid);

    if (baseQty > 0 && baseVer) {
      t.erp.push({
        order_id: oid, change_version: baseVer, qty: baseQty, due_date: dueDate,
        status: "released", proposed_at: ts, entered_at: ts,
        countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no",
        released_by: `${state.operator.name}/陈思雨`, released_at: ts,
      });
    }
    t.erp.push({
      order_id: oid, change_version: newVer, qty: newQty, due_date: dueDate,
      status: newStatus, proposed_at: ts, entered_at: ts,
      countersign_plan: newStatus === "proposed" ? "no" : "yes",
      countersign_sales: newStatus === "proposed" ? "no" : "yes",
      quality_approval: "no",
      released_by: newStatus === "released" ? `${state.operator.name}/陈思雨` : "",
      released_at: newStatus === "released" ? ts : "",
    });

    if (schedId && lineId && planVer) {
      const schedQty = (planVer === baseVer && baseQty > 0) ? baseQty : newQty;
      t.mes.push({
        schedule_id: schedId, order_id: oid, planned_version: planVer,
        qty: schedQty, line_id: lineId, status: "released", updated_at: ts,
      });
      t.cap = (t.cap || []).filter((c) => !c || c.line_id !== lineId);
      t.cap.push({
        line_id: lineId, window_start: todayCompact().replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"),
        window_end: dueDate, confirmed_capacity: capVal, pending_overtime: otVal,
      });
    }

    if (batchId && invQty > 0) {
      t.wms.push({
        order_id: oid, sku: sku || "SKU-STD", batch_id: batchId,
        available_qty: invQty, wms_hold_status: qmsStatus === "held" ? "held" : "released", recorded_at: ts,
      });
      t.qms = (t.qms || []).filter((q) => !q || q.batch_id !== batchId);
      t.qms.push({
        batch_id: batchId, hold_status: qmsStatus, record_version: 1,
        effective_at: ts, recorded_at: ts, signed_by: qmsStatus === "released" ? qmsSigner : "",
      });
    }

    state.orderMeta[oid] = {
      customer, product: product || "工业制造组件", sku: sku || "SKU-STD",
      sales: "陈思雨", planner: state.operator.name, workshop: lineId ? `生产车间 · ${lineId} 产线` : "生产车间",
    };

    state.ledger.batch_label = `业务录入更新（${nowIsoLocal()}）`;
    state.selectedOrderId = oid;
    state.kpiFilter = "ALL";
    closeNewOrderModal();
    persistLedger();
    recomputeAll();
    switchView("workbench");
    toast(`订单 ${oid} 已写入台账并完成四维影响核对`);
  }

  /* ---------------- 视图 3：审计台账与凭证导出 ---------------- */
  function renderAuditView() {
    const q = (document.getElementById("auditSearchInput")?.value || "").trim().toLowerCase();
    const list = state.auditRecords.filter((r) => {
      if (!q) return true;
      return `${r.task_id} ${r.order_id} ${r.reviewer} ${r.customer}`.toLowerCase().includes(q);
    });

    const wrap = document.getElementById("auditTableContainer");
    if (!list.length) {
      wrap.innerHTML = `<div style="padding:28px;text-align:center;color:var(--ink-muted)">当前暂无具名复核归档记录。在“变更核对工作台 -> 具名复核门禁”中完成签批后将自动记入此台账。</div>`;
      return;
    }

    wrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr><th>任务单号</th><th>订单编号 / 客户</th><th>核对结论</th><th>复核决定</th><th>具名复核人 / 岗位</th><th>签署时间</th><th>快照指纹</th><th>签署意见</th></tr>
        </thead>
        <tbody>
          ${list.map((r) => `
            <tr>
              <td class="mono"><b>${esc(r.task_id)}</b></td>
              <td><span class="mono"><b>${esc(r.order_id)}</b></span><br><span style="font-size:12px;color:var(--ink-muted)">${esc(r.customer || "")}</span></td>
              <td><span class="st-badge st-${esc(r.overall_status)}">${esc(STATUS_META[r.overall_status]?.label || r.overall_status)}</span></td>
              <td><span class="rev-tag ${r.decision === "approve" ? "rev-approved" : "rev-rejected"}">${r.decision === "approve" ? "核准下发" : (r.decision === "offline" ? "转线下核实" : "驳回重核")}</span></td>
              <td><b>${esc(r.reviewer)}</b><br><span style="font-size:11.5px;color:var(--ink-muted)">${esc(r.reviewer_role)}</span></td>
              <td class="mono">${esc(r.reviewed_at)}</td>
              <td class="mono" title="${esc(r.order_digest)}">${esc((r.order_digest || "").slice(0, 12))}…</td>
              <td>${esc(r.note || "—")}</td>
            </tr>`).join("")}
        </tbody>
      </table>
    `;
  }

  function exportSingleOrderAudit() {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    const payload = {
      exported_at: nowIsoLocal(),
      system_version: DATA.system_version,
      rules_version: DATA.rules_version,
      task_id: ev.taskId,
      snapshot_sha256: state.snapshotDigest,
      order_sha256: ev.orderDigest,
      order_id: ev.orderId,
      order_meta: ev.meta,
      rules_evaluation: ev.rr,
      executive_summary: getActiveSummary(ev),
      customer_service_script: getActiveCsScript(ev),
      department_dispatches: ev.dispatches.map((d) => ({
        pending_id: d.pending_id,
        item: d.item,
        audience: d.audience,
        text: getActiveNoticeText(ev.taskId, d),
      })),
      review_record: findReviewForTask(ev.taskId),
    };
    downloadBlob(`${ev.taskId}-${ev.orderId}-audit.json`, JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
    toast(`已导出单据审计凭证包：${ev.taskId}-${ev.orderId}-audit.json`);
  }

  function exportAuditCsv() {
    if (!state.auditRecords.length) { toast("暂无复核审计记录可导出"); return; }
    const cols = ["task_id", "order_id", "customer", "overall_status", "decision", "reviewer", "reviewer_role", "reviewed_at", "order_digest", "note"];
    const lines = [
      cols.join(","),
      ...state.auditRecords.map((r) => cols.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")),
    ];
    downloadBlob(`华衡订单变更复核审计台账-${todayCompact()}.csv`, lines.join("\r\n"));
    toast("已导出复核审计台账 CSV");
  }

  function exportAuditJson() {
    downloadBlob(`华衡订单变更审计凭证全集-${todayCompact()}.json`, JSON.stringify(state.auditRecords, null, 2), "application/json;charset=utf-8");
    toast("已导出审计凭证全集 JSON");
  }

  /* ---------------- 视图 4：合规治理、17 项标准工况基线自检与可选网关 ---------------- */
  function renderGovernanceStaticTables() {
    document.getElementById("redlineMatrixWrap").innerHTML = `
      <table class="data-table">
        <thead><tr><th>红线编号</th><th>风险控制项</th><th>关联制度条款</th><th>系统刚性拦截机制</th><th>归口责任人</th></tr></thead>
        <tbody>
          ${DATA.redline_matrix.map((r) => `
            <tr>
              <td class="mono"><b>${esc(r.id)}</b></td>
              <td><b>${esc(r.title)}</b></td>
              <td class="mono">${esc(r.clause)}</td>
              <td>${esc(r.control)}</td>
              <td>${esc(r.owner)}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;

    document.getElementById("respMatrixWrap").innerHTML = `
      <table class="data-table">
        <thead><tr><th>协同业务域</th><th>主责岗位与对接人</th><th>升级汇报对象</th><th>标准作业时效要求</th></tr></thead>
        <tbody>
          ${DATA.responsibility_matrix.map((r) => `
            <tr>
              <td><b>${esc(r.domain)}</b></td>
              <td>${esc(r.owner)}</td>
              <td>${esc(r.escalation)}</td>
              <td>${esc(r.sla)}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;

    document.getElementById("clausesTableWrap").innerHTML = `
      <table class="data-table">
        <thead><tr><th>规范条款号</th><th>业务域</th><th>条款名称</th><th>管理要求正文</th><th>归口责任人</th></tr></thead>
        <tbody>
          ${DATA.clauses.map((c) => `
            <tr>
              <td class="mono"><b>${esc(c.sop_code)}</b></td>
              <td>${esc(c.topic)}</td>
              <td><b>${esc(c.title)}</b></td>
              <td>${esc(c.statement)}</td>
              <td>${esc(c.owner_name)}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;

    runSelfDiagnostics(true);
  }

  function runSelfDiagnostics(silent = false) {
    const t0 = performance.now();
    let passed = 0;
    const rows = DATA.diagnostic_cases.map((tc, idx) => {
      const actual = ENGINE.evaluate(tc.snapshot, tc.order);
      const ok = actual.overall_status === tc.expect;
      if (ok) passed++;
      return { idx, tc, actual: actual.overall_status, ok };
    });
    const elapsed = (performance.now() - t0).toFixed(1);

    document.getElementById("diagSummaryBox").innerHTML = `
      <div style="padding:10px 14px;border-radius:var(--radius-md);background:${passed === rows.length ? "var(--ok-bg)" : "var(--conf-bg)"};border:1px solid ${passed === rows.length ? "var(--ok-bd)" : "var(--conf-bd)"};color:${passed === rows.length ? "var(--ok-fg)" : "var(--conf-fg)"};font-weight:600;display:flex;justify-content:space-between">
        <span>自检结果：${passed} / ${rows.length} 项标准边界与脏数据阻断工况全部通过</span>
        <span class="mono">耗时 ${elapsed} ms</span>
      </div>`;

    document.getElementById("diagTableWrap").innerHTML = `
      <table class="data-table">
        <thead><tr><th>工况编号</th><th>业务分类</th><th>检验场景说明</th><th>基准判定</th><th>实测判定</th><th>操作</th></tr></thead>
        <tbody>
          ${rows.map(({ idx, tc, actual, ok }) => `
            <tr>
              <td class="mono"><b>GK-${String(idx + 1).padStart(2, "0")}</b></td>
              <td>${esc(tc.category.replace(/^异常路径 [A-Z] · /, ""))}</td>
              <td>${esc(tc.title)}</td>
              <td><span class="st-badge st-${esc(tc.expect)}">${esc(STATUS_META[tc.expect]?.label || tc.expect)}</span></td>
              <td><span class="st-badge st-${esc(actual)}">${ok ? "通过 · " : "偏差 · "}${esc(STATUS_META[actual]?.label || actual)}</span></td>
              <td><button class="btn btn-sm" onclick="HHApp.loadDiagnosticScenario(${idx})">载入工作台查看</button></td>
            </tr>`).join("")}
        </tbody>
      </table>`;

    if (!silent) toast(`内核基线自检完成：${passed}/${rows.length} 项标准工况全部通过`);
  }

  function loadDiagnosticScenario(idx) {
    const tc = DATA.diagnostic_cases[idx];
    if (!tc) return;
    state.ledger = {
      batch_label: `标准验收工况 GK-${String(idx + 1).padStart(2, "0")}（${tc.title}）`,
      exported_at: nowIsoLocal(),
      tables: deepClone(tc.snapshot.tables),
      errors: deepClone(tc.snapshot.errors || []),
    };
    state.selectedOrderId = tc.order;
    state.kpiFilter = "ALL";
    recomputeAll();
    switchView("workbench");
    toast(`已载入标准工况 GK-${String(idx + 1).padStart(2, "0")}（可在“五系统快照台账”随时一键恢复默认早班台账）`);
  }

  /* ---------------- 可选企业语义网关接入 ---------------- */
  function saveGatewayConfig() {
    const ep = document.getElementById("cfgApiEndpoint").value.trim();
    const model = document.getElementById("cfgApiModel").value.trim();
    const key = document.getElementById("cfgApiKey").value.trim();
    state.gateway = { endpoint: ep || "https://api.deepseek.com/chat/completions", model: model || "deepseek-chat", apiKey: key };
    const badge = document.getElementById("gwStatusBadge");
    if (key) {
      badge.textContent = `企业语义网关已启用 (${state.gateway.model})`;
      toast("企业智能语义网关配置已生效，可在工作台摘要区触发辅助重拟");
    } else {
      badge.textContent = "内置确定性拟稿引擎已就绪";
      toast("未填写密钥，保持使用内置确定性业务规则拟稿引擎");
    }
    renderWorkspace();
  }

  function clearGatewayConfig() {
    state.gateway.apiKey = "";
    document.getElementById("cfgApiKey").value = "";
    document.getElementById("gwStatusBadge").textContent = "内置确定性拟稿引擎已就绪";
    renderWorkspace();
    toast("已清除会话密钥并切回内置纯规则拟稿引擎");
  }

  async function runGatewayDrafting() {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev || !state.gateway.apiKey) return;
    const btn = document.getElementById("btnAiRewrite");
    if (btn) { btn.disabled = true; btn.textContent = "正在请求企业语义网关并执行红线校验…"; }
    try {
      const prompt = `请根据以下订单变更核对结构化结论，为生产计划主管撰写一段不超过180字的严谨业务核对摘要（严禁承诺交期、严禁批准质量放行、严禁将待批加班算作可用产能、所有数值必须与输入完全一致，不要使用Markdown符号）：\n订单：${ev.orderId}\n核对结果：${JSON.stringify({
        overall_status: ev.rr.overall_status,
        version_check: ev.rr.version_check,
        capacity_check: ev.rr.capacity_check,
        quality_findings: ev.rr.quality_findings,
        pending: ev.rr.pending,
      })}`;
      const resp = await fetch(state.gateway.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + state.gateway.apiKey },
        body: JSON.stringify({ model: state.gateway.model, messages: [{ role: "user", content: prompt }], temperature: 0.15 }),
      });
      if (!resp.ok) throw new Error("网关响应状态 " + resp.status);
      const data = await resp.json();
      const text = (data.choices?.[0]?.message?.content || "").trim();
      const viols = REDLINES.checkEnterpriseNotice(text, ev.rr, DATA.facts_raw, getOrderExtraNumberContext(ev));
      if (viols.length) {
        toast(`网关返回内容被红线闸门拦截（${viols[0]}），已自动保留合规标准摘要`, 5000);
      } else {
        state.customSummaries[`${ev.taskId}:SUM`] = text;
        renderWorkspace();
        toast("已完成语义重拟并通过全部确定性红线校验");
      }
    } catch (e) {
      toast(`语义网关调用异常（已遵循 RL-4 保留确定性内核摘要）：${e.message}`, 5000);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "调用企业语义网关重拟"; }
    }
  }

  /* ---------------- A4 正式打印交接核对单渲染 ---------------- */
  function renderPrintSheet(ev) {
    const el = document.getElementById("printSheet");
    if (!el || !ev) return;
    const { orderId, meta, rr, taskId, orderDigest } = ev;
    const ver = rr.version_check || {};
    const cap = rr.capacity_check || {};
    const rev = findReviewForTask(taskId);
    const allFindings = [
      ...(ver.findings || []),
      ...(rr.quality_findings || []),
      ...(cap.findings || []),
    ];

    el.innerHTML = `
      <div class="print-title">华衡智造 · 订单变更影响核对与跨部门协同交接单</div>
      <div class="print-sub">
        任务单号：<span class="mono">${esc(taskId)}</span> ｜ 快照指纹：<span class="mono">${esc(orderDigest.slice(0, 20))}</span> ｜ 打印时间：${esc(nowIsoLocal())}
      </div>

      <div class="print-sec">
        <h3>一、订单基本档案与总体核对结论</h3>
        <table class="print-table">
          <tbody>
            <tr>
              <th style="width:15%">订单编号</th><td style="width:35%" class="mono"><b>${esc(orderId)}</b></td>
              <th style="width:15%">总体核对状态</th><td style="width:35%"><b>${esc(STATUS_META[rr.overall_status]?.label || rr.overall_status)}</b></td>
            </tr>
            <tr>
              <th>客户名称</th><td>${esc(meta.customer)}</td>
              <th>产品与物料</th><td>${esc(meta.product)} (${esc(meta.sku)})</td>
            </tr>
            <tr>
              <th>承接产线</th><td>${esc(meta.workshop)}</td>
              <th>业务对接人</th><td>计划：${esc(meta.planner)} ／ 销售：${esc(meta.sales)}</td>
            </tr>
            <tr>
              <th>ERP 批准基准</th><td>${esc(ver.approved_version || "无已批准版本")}（最新申请版：${esc(ver.latest_version || "—")}）</td>
              <th>供需核算概览</th><td>确认产能 ${fmtNum(cap.confirmed_capacity)} + 合格库存 ${fmtNum(cap.usable_inventory)}（待批加班 ${fmtNum(cap.pending_overtime)} 不计入）</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="print-sec">
        <h3>二、核对执行摘要</h3>
        <div style="border:1px solid #334155;padding:8px 10px;line-height:1.6">${esc(getActiveSummary(ev))}</div>
      </div>

      <div class="print-sec">
        <h3>三、分项规则核查明细</h3>
        <table class="print-table">
          <thead><tr><th style="width:18%">规则项</th><th style="width:16%">判定级别</th><th>核查事实说明</th></tr></thead>
          <tbody>
            ${allFindings.length ? allFindings.map((f) => `
              <tr>
                <td class="mono">${esc(f.code)}</td>
                <td>${esc(STATUS_META[f.level]?.label || f.level)}</td>
                <td>${esc(f.text)}</td>
              </tr>`).join("") : `<tr><td colspan="3">${esc([...(rr.input_errors || []), ...(rr.manual_review_reasons || [])].join("；"))}</td></tr>`}
          </tbody>
        </table>
      </div>

      <div class="print-sec">
        <h3>四、跨部门待协同确认事项与责任归口</h3>
        <table class="print-table">
          <thead><tr><th style="width:8%">编号</th><th style="width:24%">待确认事项</th><th style="width:22%">主责岗位</th><th>协同要求与红线约束</th></tr></thead>
          <tbody>
            ${ev.dispatches.length ? ev.dispatches.map((d) => `
              <tr>
                <td class="mono">${esc(d.pending_id)}</td>
                <td><b>${esc(d.item)}</b></td>
                <td>${esc(d.audience)}</td>
                <td>${esc(getActiveNoticeText(taskId, d))}</td>
              </tr>`).join("") : `<tr><td colspan="4">无阻塞待办事项，各系统数据已对齐。</td></tr>`}
          </tbody>
        </table>
      </div>

      <div style="font-size:11px;margin-top:8px;color:#334155">
        合规声明：本交接单由只读快照核对系统生成，严格遵循《订单变更协同管理规范》（${esc(DATA.rules_version)}）。本单据不构成任何对外交期承诺或质量批次放行批准；任何排产切换、加班启用及冻结批次处置均须下方责任岗位书面会签生效。
        ${rev ? `<br><b>线上复核记录：</b>已由 ${esc(rev.reviewer)}（${esc(rev.reviewer_role)}）于 ${esc(rev.reviewed_at)} 签署“${rev.decision === "approve" ? "核准归档" : "转线下/驳回"}”（备注：${esc(rev.note || "无")}）。` : ""}
      </div>

      <div class="sign-grid">
        <div class="sign-box">
          <div><b>生产计划部会签</b></div>
          <div>签字：_________________ 日期：________</div>
        </div>
        <div class="sign-box">
          <div><b>销售业务部会签</b></div>
          <div>签字：_________________ 日期：________</div>
        </div>
        <div class="sign-box">
          <div><b>质量管理部核准（涉冻结必签）</b></div>
          <div>签字：_________________ 日期：________</div>
        </div>
      </div>
    `;
  }

  function printHandoverSheet() {
    const ev = state.orderEvaluations.get(state.selectedOrderId);
    if (!ev) return;
    renderPrintSheet(ev);
    window.print();
  }

  /* ---------------- 视图切换与初始化 ---------------- */
  function switchView(viewName) {
    state.view = viewName;
    const titles = {
      workbench: "变更核对工作台",
      datacenter: "五系统快照台账与导入中心",
      audit: "具名复核门禁与全链路审计记录",
      governance: "生产合规红线基线与系统配置",
    };
    document.getElementById("topbarTitle").textContent = titles[viewName] || "变更核对工作台";
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
    document.querySelectorAll(".view-pane").forEach((p) => p.classList.toggle("active", p.id === `view-${viewName}`));
  }

  function onOperatorChange(name) {
    const op = DATA.operators.find((o) => o.name === name);
    if (!op) return;
    state.operator = op;
    try { localStorage.setItem(STORAGE_KEYS.OPERATOR, op.name); } catch (_) {}
    renderWorkspace();
    toast(`当前作业身份已切换为：${op.name}（${op.role}）`);
  }

  function initDragAndDrop() {
    const dz = document.getElementById("csvDropzone");
    if (!dz) return;
    ["dragenter", "dragover"].forEach((evName) => {
      dz.addEventListener(evName, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.add("dragover"); });
    });
    ["dragleave", "drop"].forEach((evName) => {
      dz.addEventListener(evName, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.remove("dragover"); });
    });
    dz.addEventListener("drop", (e) => {
      if (e.dataTransfer && e.dataTransfer.files) handleFileSelect(e.dataTransfer.files);
    });
  }

  function init() {
    loadPersistedState();
    const opSel = document.getElementById("operatorSelect");
    opSel.innerHTML = DATA.operators.map((o) =>
      `<option value="${esc(o.name)}" ${o.name === state.operator.name ? "selected" : ""}>${esc(o.name)} · ${esc(o.role)}</option>`
    ).join("");

    initDragAndDrop();
    renderGovernanceStaticTables();
    recomputeAll();
  }

  root.HHApp = {
    switchView,
    onOperatorChange,
    setKpiFilter,
    renderQueue,
    selectOrder,
    setSubtab,
    onCsScriptInput,
    onDispatchInput,
    resetCsScript,
    resetDispatchText,
    copyCsScript,
    copyDispatchText,
    copyAllDispatches,
    submitReview,
    jumpToDataTable,
    handleFileSelect,
    switchDataTable,
    clearDirtyErrors,
    deleteTableRow,
    openRowEditModal,
    addTableRow,
    closeRowEditModal,
    saveRowEdit,
    downloadCsvTemplates,
    exportCurrentLedgerCsv,
    resetDefaultLedger,
    openNewOrderModal,
    closeNewOrderModal,
    submitNewOrder,
    renderAuditView,
    exportSingleOrderAudit,
    exportAuditCsv,
    exportAuditJson,
    runSelfDiagnostics,
    loadDiagnosticScenario,
    saveGatewayConfig,
    clearGatewayConfig,
    runGatewayDrafting,
    printHandoverSheet,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
