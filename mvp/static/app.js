/* 订单变更协同系统 — 通用企业工作台前端逻辑 */
(function (root) {
  "use strict";

  const ENGINE = root.OCEngine;

  const STORE_KEYS = {
    TABLES: "oc_clean_tables_v3",
    META: "oc_clean_meta_v3",
    RECORDS: "oc_clean_records_v3",
    SETTINGS: "oc_clean_settings_v3",
  };

  const STATUS_TEXT = {
    OK: "可正常执行",
    ATTENTION: "待内部确认",
    CONFLICT: "排产版本不一致",
    HARD_STOP: "存在冻结批次",
    MANUAL_REVIEW: "信息待补充",
  };

  const VER_STATUS_TEXT = {
    proposed: "待内部会签",
    countersigned: "已会签·待签发",
    released: "已正式签发",
  };

  const QMS_STATUS_TEXT = {
    released: "检验合格",
    held: "质量冻结",
    rework_pending_inspection: "返工待复检",
  };

  const TABLE_DEFS = {
    erp: {
      filename: "order_changes.csv",
      legacyName: "erp_change_orders.csv",
      title: "订单变更单",
      hint: "记录各订单的版本、数量、要求交期与内部签发状态",
      cols: [
        { key: "order_id", label: "订单编号", req: true },
        { key: "change_version", label: "版本号", req: true },
        { key: "qty", label: "数量(件)", req: true, type: "int" },
        { key: "due_date", label: "要求交期", req: true },
        { key: "status", label: "状态", req: true, enum: ["proposed", "countersigned", "released"], enumLabels: VER_STATUS_TEXT },
        { key: "released_by", label: "签发确认", req: false },
      ],
    },
    mes: {
      filename: "workshop_schedules.csv",
      legacyName: "mes_schedule.csv",
      title: "车间排产计划",
      hint: "记录产线当前正在执行的订单版本与排产数量",
      cols: [
        { key: "schedule_id", label: "排产单号", req: true },
        { key: "order_id", label: "订单编号", req: true },
        { key: "line_id", label: "产线", req: true },
        { key: "planned_version", label: "当前生产版本", req: true },
        { key: "qty", label: "排产数量(件)", req: true, type: "int" },
      ],
    },
    cap: {
      filename: "line_capacity.csv",
      legacyName: "capacity.csv",
      title: "产线可用产能",
      hint: "区分交期前已确认的常规产能与尚待审批的加班产能",
      cols: [
        { key: "line_id", label: "产线", req: true },
        { key: "window_end", label: "核算截止日", req: false },
        { key: "confirmed_capacity", label: "可用常规产能(件)", req: true, type: "int" },
        { key: "pending_overtime", label: "待批加班产能(件)", req: true, type: "int" },
      ],
    },
    wms: {
      filename: "inventory_batches.csv",
      legacyName: "wms_inventory.csv",
      title: "在库物料批次",
      hint: "记录订单关联的在库成品或半成品批次数量",
      cols: [
        { key: "order_id", label: "订单编号", req: true },
        { key: "sku", label: "物料编码", req: false },
        { key: "batch_id", label: "批次号", req: true },
        { key: "available_qty", label: "在库数量(件)", req: true, type: "int" },
        { key: "wms_hold_status", label: "库存状态", req: true, enum: ["released", "held"], enumLabels: { released: "正常", held: "冻结" } },
      ],
    },
    qms: {
      filename: "quality_records.csv",
      legacyName: "qms_holds.csv",
      title: "批次质检记录",
      hint: "记录各库存批次的质检状态与质检确认人（放行批次需填写确认人）",
      cols: [
        { key: "batch_id", label: "批次号", req: true },
        { key: "hold_status", label: "质检结论", req: true, enum: ["released", "held", "rework_pending_inspection"], enumLabels: QMS_STATUS_TEXT },
        { key: "record_version", label: "记录序号", req: true, type: "int" },
        { key: "signed_by", label: "质检确认", req: false },
        { key: "effective_at", label: "更新时间", req: false },
      ],
    },
  };

  /* 中性通用的示例数据（仅在用户主动点击“载入示例数据”时加载，不含任何特定企业或虚构人名） */
  const SAMPLE_PACKAGE = {
    tables: {
      erp: [
        { order_id: "SO-2026-01", change_version: "V1", qty: 1000, due_date: "2026-12-25", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-01T09:00:00", entered_at: "2026-12-01T09:15:00", released_at: "2026-12-01T11:00:00" },
        { order_id: "SO-2026-01", change_version: "V2", qty: 1200, due_date: "2026-12-18", status: "proposed", countersign_plan: "no", countersign_sales: "no", quality_approval: "no", released_by: "", proposed_at: "2026-12-09T10:00:00", entered_at: "2026-12-09T10:20:00", released_at: "" },
        { order_id: "SO-2026-02", change_version: "V1", qty: 500, due_date: "2026-12-20", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "yes", released_by: "计划部/销售部", proposed_at: "2026-12-02T10:00:00", entered_at: "2026-12-02T10:10:00", released_at: "2026-12-02T14:00:00" },
        { order_id: "SO-2026-03", change_version: "V1", qty: 400, due_date: "2026-12-28", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-03T09:00:00", entered_at: "2026-12-03T09:10:00", released_at: "2026-12-03T10:30:00" },
        { order_id: "SO-2026-03", change_version: "V2", qty: 600, due_date: "2026-12-26", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-06T14:00:00", entered_at: "2026-12-06T14:15:00", released_at: "2026-12-06T16:00:00" },
      ],
      mes: [
        { schedule_id: "P-101", order_id: "SO-2026-01", planned_version: "V1", qty: 1000, line_id: "1号线", status: "released", updated_at: "2026-12-01T11:30:00" },
        { schedule_id: "P-102", order_id: "SO-2026-02", planned_version: "V1", qty: 500, line_id: "2号线", status: "released", updated_at: "2026-12-02T15:00:00" },
        { schedule_id: "P-103", order_id: "SO-2026-03", planned_version: "V2", qty: 600, line_id: "3号线", status: "released", updated_at: "2026-12-06T16:30:00" },
      ],
      cap: [
        { line_id: "1号线", window_start: "2026-12-10", window_end: "2026-12-18", confirmed_capacity: 900, pending_overtime: 150 },
        { line_id: "2号线", window_start: "2026-12-10", window_end: "2026-12-20", confirmed_capacity: 420, pending_overtime: 80 },
        { line_id: "3号线", window_start: "2026-12-10", window_end: "2026-12-26", confirmed_capacity: 500, pending_overtime: 0 },
      ],
      wms: [
        { order_id: "SO-2026-01", sku: "MAT-101", batch_id: "B-101", available_qty: 200, wms_hold_status: "released", recorded_at: "2026-12-10T08:30:00" },
        { order_id: "SO-2026-02", sku: "MAT-204", batch_id: "B-102", available_qty: 200, wms_hold_status: "held", recorded_at: "2026-12-10T08:30:00" },
        { order_id: "SO-2026-03", sku: "MAT-308", batch_id: "B-103", available_qty: 150, wms_hold_status: "released", recorded_at: "2026-12-10T08:30:00" },
      ],
      qms: [
        { batch_id: "B-101", hold_status: "released", record_version: 1, effective_at: "2026-12-08T10:00:00", recorded_at: "2026-12-08T10:05:00", signed_by: "质检部" },
        { batch_id: "B-102", hold_status: "held", record_version: 2, effective_at: "2026-12-09T14:00:00", recorded_at: "2026-12-09T14:05:00", signed_by: "" },
        { batch_id: "B-103", hold_status: "released", record_version: 1, effective_at: "2026-12-07T15:00:00", recorded_at: "2026-12-07T15:05:00", signed_by: "质检部" },
      ],
    },
    meta: {
      "SO-2026-01": { customer: "设备制造客户 A", product: "伺服驱动组件", sku: "MAT-101" },
      "SO-2026-02": { customer: "精密机械客户 B", product: "主轴法兰总成", sku: "MAT-204" },
      "SO-2026-03": { customer: "自动化配套客户 C", product: "不锈钢阀体组件", sku: "MAT-308" },
    },
  };

  const SAMPLE_PRESETS = {
    default: SAMPLE_PACKAGE,
    overload: {
      tables: {
        erp: [
          { order_id: "SO-OL-01", change_version: "V1", qty: 600, due_date: "2026-12-26", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-05T09:00:00", entered_at: "2026-12-05T09:10:00", released_at: "2026-12-05T11:00:00" },
          { order_id: "SO-OL-01", change_version: "V2", qty: 950, due_date: "2026-12-19", status: "proposed", countersign_plan: "no", countersign_sales: "no", quality_approval: "no", released_by: "", proposed_at: "2026-12-15T10:00:00", entered_at: "2026-12-15T10:05:00", released_at: "" },
          { order_id: "SO-OL-02", change_version: "V1", qty: 500, due_date: "2026-12-20", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-06T09:00:00", entered_at: "2026-12-06T09:10:00", released_at: "2026-12-06T10:00:00" },
        ],
        mes: [
          { schedule_id: "P-201", order_id: "SO-OL-01", planned_version: "V1", qty: 600, line_id: "1号线", status: "released", updated_at: "2026-12-05T12:00:00" },
          { schedule_id: "P-202", order_id: "SO-OL-02", planned_version: "V1", qty: 500, line_id: "1号线", status: "released", updated_at: "2026-12-06T12:00:00" },
        ],
        cap: [
          { line_id: "1号线", window_start: "2026-12-15", window_end: "2026-12-20", confirmed_capacity: 800, pending_overtime: 260 },
        ],
        wms: [
          { order_id: "SO-OL-01", sku: "DRV-900", batch_id: "B-201", available_qty: 100, wms_hold_status: "released", recorded_at: "2026-12-15T08:00:00" },
          { order_id: "SO-OL-02", sku: "DRV-902", batch_id: "B-202", available_qty: 80, wms_hold_status: "released", recorded_at: "2026-12-15T08:00:00" },
        ],
        qms: [
          { batch_id: "B-201", hold_status: "released", record_version: 1, effective_at: "2026-12-14T10:00:00", recorded_at: "2026-12-14T10:05:00", signed_by: "质检部" },
          { batch_id: "B-202", hold_status: "released", record_version: 1, effective_at: "2026-12-14T11:00:00", recorded_at: "2026-12-14T11:05:00", signed_by: "质检部" },
        ],
      },
      meta: {
        "SO-OL-01": { customer: "新能源装备客户 D", product: "大功率变频模块", sku: "DRV-900" },
        "SO-OL-02": { customer: "重工配套客户 E", product: "伺服控制器总成", sku: "DRV-902" },
      },
    },
    partial_hold: {
      tables: {
        erp: [
          { order_id: "SO-QH-01", change_version: "V1", qty: 700, due_date: "2026-12-22", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-08T09:00:00", entered_at: "2026-12-08T09:10:00", released_at: "2026-12-08T11:00:00" },
        ],
        mes: [
          { schedule_id: "P-301", order_id: "SO-QH-01", planned_version: "V1", qty: 700, line_id: "2号线", status: "released", updated_at: "2026-12-08T13:00:00" },
        ],
        cap: [
          { line_id: "2号线", window_start: "2026-12-15", window_end: "2026-12-22", confirmed_capacity: 450, pending_overtime: 0 },
        ],
        wms: [
          { order_id: "SO-QH-01", sku: "VAL-501", batch_id: "B-301A", available_qty: 180, wms_hold_status: "released", recorded_at: "2026-12-15T08:30:00" },
          { order_id: "SO-QH-01", sku: "VAL-501", batch_id: "B-301B", available_qty: 150, wms_hold_status: "released", recorded_at: "2026-12-15T08:30:00" },
        ],
        qms: [
          { batch_id: "B-301A", hold_status: "released", record_version: 1, effective_at: "2026-12-12T10:00:00", recorded_at: "2026-12-12T10:05:00", signed_by: "质检部" },
          { batch_id: "B-301B", hold_status: "rework_pending_inspection", record_version: 2, effective_at: "2026-12-14T16:00:00", recorded_at: "2026-12-14T16:05:00", signed_by: "" },
        ],
      },
      meta: {
        "SO-QH-01": { customer: "液压系统客户 F", product: "精密比例阀芯", sku: "VAL-501" },
      },
    },
    behind: {
      tables: {
        erp: [
          { order_id: "SO-BH-01", change_version: "V1", qty: 300, due_date: "2026-12-24", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-01T09:00:00", entered_at: "2026-12-01T09:10:00", released_at: "2026-12-01T11:00:00" },
          { order_id: "SO-BH-01", change_version: "V2", qty: 450, due_date: "2026-12-21", status: "released", countersign_plan: "yes", countersign_sales: "yes", quality_approval: "no", released_by: "计划部/销售部", proposed_at: "2026-12-10T09:00:00", entered_at: "2026-12-10T09:10:00", released_at: "2026-12-10T11:00:00" },
        ],
        mes: [
          { schedule_id: "P-401", order_id: "SO-BH-01", planned_version: "V1", qty: 300, line_id: "3号线", status: "released", updated_at: "2026-12-01T14:00:00" },
        ],
        cap: [
          { line_id: "3号线", window_start: "2026-12-15", window_end: "2026-12-21", confirmed_capacity: 400, pending_overtime: 80 },
        ],
        wms: [
          { order_id: "SO-BH-01", sku: "SHAFT-88", batch_id: "B-401", available_qty: 100, wms_hold_status: "released", recorded_at: "2026-12-15T08:30:00" },
        ],
        qms: [
          { batch_id: "B-401", hold_status: "released", record_version: 1, effective_at: "2026-12-11T10:00:00", recorded_at: "2026-12-11T10:05:00", signed_by: "质检部" },
        ],
      },
      meta: {
        "SO-BH-01": { customer: "机床制造客户 G", product: "高精度滚珠丝杠", sku: "SHAFT-88" },
      },
    },
  };

  function emptyTables() {
    return { erp: [], mes: [], cap: [], wms: [], qms: [] };
  }

  const state = {
    page: "orders",
    subtab: "detail", // detail | drafts | qa | confirm
    activeTable: "erp",
    statusFilter: "ALL",
    selectedOrder: null,
    tables: emptyTables(),
    importErrors: [],
    orderMeta: {},
    evaluations: new Map(),
    editedDrafts: {}, // `${orderId}:${pendingId}` -> text
    editedReplies: {}, // `${orderId}` -> text
    llmSummaries: {}, // `${orderId}` -> text
    qaHistory: {}, // `${orderId}` -> [{q, a, time, model, ms}]
    callLogs: [], // [{started_at, purpose, model, duration_ms, ok}]
    records: [],
    settings: { orgName: "", defaultUser: "" },
    apiBase: ".",
    backendHealth: { online: false, gateway: null, model: null },
    clientApi: { url: "https://api.deepseek.com/chat/completions", model: "deepseek-chat", key: "" },
    editingRowIdx: null,
    qaScope: "single",
    samplePreset: "default",
    pendingImport: null,
    quickOrderCtx: null,
  };

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function fmtNum(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return "—";
    return Number(n).toLocaleString("zh-CN");
  }

  function nowStr() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function todayDateStr() {
    return nowStr().slice(0, 10);
  }

  function toast(msg, ms = 3200) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.display = "none"; }, ms);
  }

  /* ---------------- 沟通内容业务风险温和提示校验 ---------------- */
  function checkDraftRisk(text, hasPendingOrStop) {
    const raw = (text || "").trim();
    if (!raw) return "内容不能为空";
    const negRe = /(不得|不能|无法|暂不|不作为|不要|未|尚未)[^。；，]{0,8}?(承诺|保证|放行|解冻|计入)/;
    if (hasPendingOrStop && /(承诺|保证)(按期|交期|交付|按时)|一定按期|确保按期/.test(raw) && !negRe.test(raw)) {
      return "当前订单仍有待确认事项，建议删去直接承诺交期的表述后再发送";
    }
    if (/(同意|批准|予以|解除)(放行|冻结)|准予放行|可以发货/.test(raw) && !negRe.test(raw)) {
      return "批次放行需由质检人员在质检记录中确认，沟通草稿中请勿直接下达放行决定";
    }
    if (/加班[^。；]{0,10}(已获批|已计入可用|算入可用产能)/.test(raw) && !negRe.test(raw)) {
      return "加班产能尚未完成审批，请勿在确认前直接表述为已获批可用产能";
    }
    return null;
  }

  function guardClientLlmText(text, ev, fallbackText) {
    const raw = String(text || "").trim();
    if (!raw) return fallbackText;
    const hasPendingOrStop = (ev.rr.pending || []).length > 0 || ev.rr.overall_status !== "OK";
    if (checkDraftRisk(raw, hasPendingOrStop)) return fallbackText;
    const scs = (ev.rr.capacity_check && ev.rr.capacity_check.scenarios) || [];
    const lastSc = scs.length ? scs[scs.length - 1] : null;
    const gap = lastSc ? (lastSc.gap || 0) : 0;
    const falseSatisfy = /(?<!不)(?<!未)(?<!无法)(?<!不能)(?:可以满足|能够满足|足以满足|完全满足|可满足客户)/;
    if (gap > 0 && falseSatisfy.test(raw)) return fallbackText;
    const mentionedGaps = [...raw.matchAll(/(?:短缺|缺口|还差|缺少|差额|缺货)[^\d。；，\n]{0,8}([\d,]+)\s*件/g)];
    if (mentionedGaps.some((m) => Number(m[1].replace(/,/g, "")) !== gap)) return fallbackText;
    return raw;
  }

  /* ---------------- 通用站内弹窗（替代原生 prompt/alert/confirm） ---------------- */
  let _dialogCb = null;
  function openDialog({ title = "请确认", html = "", okText = "确认", cancelText = "取消", showCancel = true, onOk = null }) {
    byId("dialogTitle").textContent = title;
    byId("dialogBody").innerHTML = html;
    byId("dialogOkBtn").textContent = okText;
    const cancelBtn = byId("dialogCancelBtn");
    cancelBtn.textContent = cancelText;
    cancelBtn.style.display = showCancel ? "" : "none";
    _dialogCb = onOk;
    byId("dialogModal").classList.add("open");
  }
  function closeDialog(confirmed) {
    const cb = _dialogCb;
    if (confirmed && cb) {
      const keepOpen = cb() === false;
      if (keepOpen) return;
    }
    _dialogCb = null;
    byId("dialogModal").classList.remove("open");
  }

  /* ---------------- 本地存储 ---------------- */
  function loadState() {
    try {
      const t = localStorage.getItem(STORE_KEYS.TABLES);
      if (t) state.tables = JSON.parse(t);
    } catch (_) { state.tables = emptyTables(); }
    try {
      const m = localStorage.getItem(STORE_KEYS.META);
      if (m) state.orderMeta = JSON.parse(m);
    } catch (_) { state.orderMeta = {}; }
    try {
      const r = localStorage.getItem(STORE_KEYS.RECORDS);
      if (r) state.records = JSON.parse(r);
    } catch (_) { state.records = []; }
    try {
      const s = localStorage.getItem(STORE_KEYS.SETTINGS);
      if (s) state.settings = { ...state.settings, ...JSON.parse(s) };
    } catch (_) {}
  }

  const byId = id => document.getElementById(id);
  const team = {enabled:false, rev:0, versions:{}, busy:false, hasMoreRecords:false, nextBeforeSeq:null};
  let sample = false, listPage = 0, confirmedCopy;
  const localKey = "oc_workspace_v4";
  const snapshot = () => JSON.stringify({tables:state.tables,orderMeta:state.orderMeta,
    records:state.records,versions:team.versions,rev:team.rev});
  function restore(data) {
    Object.assign(state, {tables:data.tables,orderMeta:data.orderMeta,records:data.records,
      editedDrafts:{},editedReplies:{},llmSummaries:{},qaHistory:{},importErrors:[],callLogs:[]});
    team.rev=data.rev;
    team.versions=data.versions;
    confirmedCopy=snapshot();
  }
  async function request(path, body, binary=false) {
    const res=await fetch('./api/'+path, {method:body===undefined?'GET':'POST',
      headers:{'X-OC':'1','Content-Type':binary?'application/octet-stream':'application/json'},
      signal:AbortSignal.timeout(18000),cache:'no-store',body:binary?body:JSON.stringify(body)});
    const value=await res.json().catch(()=>null);
    if (!res.ok || !value) throw Error(value?.detail || '服务不可用，请刷新核对');
    return value;
  }
  function message(text) { byId('syncText').textContent=text; }
  function environment() {
    const logo=state.settings.logo;
    if(typeof logo==='string'&&/^data:image\/(png|jpeg);base64,/.test(logo)){
      const img=new Image();img.src=logo;img.alt="企业标志";img.style.cssText="width:32px;height:32px;object-fit:contain";
      document.querySelector('.logo-icon').replaceChildren(img);
    }
    message(sample?'沙盒 · 关闭后丢弃示例更改':team.enabled?
      '企业库 · '+team.actor+' / '+team.dept+' · R'+team.rev:'本机工作区 · 仅此浏览器可见，请定期导出');
    byId('exitSample').hidden=!sample;
    if(byId('samplePresetSelect')){byId('samplePresetSelect').hidden=!sample;byId('samplePresetSelect').value=state.samplePreset;}
    byId('logoutBtn').hidden=!team.enabled;
    byId('staffPanel').hidden=sample||team.role!=='admin';
    if(byId('myPasswordPanel'))byId('myPasswordPanel').hidden=sample||!team.enabled;
    document.querySelectorAll('[onclick="App.clearAllData()"]').forEach(b=>b.hidden=team.enabled&&!sample&&team.role!=='admin');
  }
  async function start() {
    const gate=byId('authGate');
    try {
      if (!location.hostname.endsWith('.github.io') && location.protocol!=='file:') {
        const mode=await fetch('./api/mode',{cache:'no-store',signal:AbortSignal.timeout(8000)});
        if (mode.ok) team.enabled=(await mode.json()).enterprise===true;
        else if(mode.status!==404) throw Error('服务暂未就绪');
      }
      if(team.enabled){
        const data=await request('team/state');
        Object.assign(team,{actor:data.actor,role:data.role,dept:data.dept,hasMoreRecords:!!data.has_more_records,nextBeforeSeq:data.next_before_seq??null});
        restore(data);
        if(data.staff){
          byId('staffList').innerHTML=data.staff.map(([n,r,a])=>`<p>${esc(n)} · ${esc(r)} ${!a?`已停用 <button class="btn btn-sm" data-name="${esc(n)}" onclick="App.enableStaff(this.dataset.name)">启用</button>`:n===team.actor?'当前账号':`<button class="btn btn-sm" data-name="${esc(n)}" onclick="App.disableStaff(this.dataset.name)">停用</button> <button class="btn btn-sm" data-name="${esc(n)}" onclick="App.resetStaffPassword(this.dataset.name)">重置密码</button>`}</p>`).join('');
          byId('journal').textContent=data.journal.map(r=>r.join('  ')).join('\n');
        }
        byId('csvInput').accept='.csv,.xlsx';
      } else {
        const stored=localStorage.getItem(localKey);
        if(stored) {restore(JSON.parse(stored));confirmedCopy=stored;}
        else { loadState();team.versions=Object.fromEntries(getOrderIds().map(id=>[id,0]));confirmedCopy=snapshot(); }
      }
      const settings=localStorage.getItem(STORE_KEYS.SETTINGS);
      if(settings) state.settings=JSON.parse(settings);
      gate.hidden=true;
      document.querySelector('.layout').hidden=false;
      finishInit();
      environment();
      updateService();
    } catch(err) {
      byId('loginInfo').textContent=err.message;
      byId('loginFields').hidden=!team.enabled;
      gate.hidden=false;
    }
  }
  async function login(e) {
    e.preventDefault();
    try {await request('login',{name:byId('loginName').value,password:byId('loginPass').value});location.reload();}
    catch(err){byId('loginInfo').textContent=err.message;}
  }
  async function logout(){
    try {await request('logout',{});location.reload();}catch(err){toast(err.message);}
  }
  async function manage(body){
    try {await request('team/staff',body);location.reload();}catch(err){toast(err.message);}
  }
  async function updateService(){
    byId('serviceBadge').textContent='正在检查智能服务…';
    await checkBackendHealth();
    byId('serviceBadge').textContent=byId('llmStatusTag').textContent.split('（')[0]+' · 重试';
  }
  function beforeWrite() {
    if(team.busy){toast('正在保存，请稍候');return false;}
    if(team.enabled&&!sample&&!['sales','plan','admin'].includes(team.role)){
      toast('当前角色只可查看台账');return false;
    }
    return true;
  }
  function localSave(){
    if(!sample){
      const last=localStorage.getItem(localKey);
      if(last && last!==confirmedCopy) throw Error('另一窗口已更新，请刷新后重试');
      localStorage.setItem(localKey,snapshot());
    }
  }
  async function saveTables(){
    team.busy=true;
    message('正在保存…');
    try{
      if(team.enabled&&!sample){
        const res=await request('team/save',{rev:team.rev,tables:state.tables,orderMeta:state.orderMeta});
        team.rev=res.rev;team.versions=res.versions;
      }else{
        team.rev++;
        const old=JSON.parse(confirmedCopy);
        const relevant=(t,m,id)=>{
          const own=k=>t[k].filter(r=>r?.order_id===id);
          const lines=new Set(own('mes').map(r=>r.line_id)), batches=new Set(own('wms').map(r=>r.batch_id));
          return [own('erp'),own('mes'),own('wms'),t.cap.filter(r=>lines.has(r?.line_id)),t.qms.filter(r=>batches.has(r?.batch_id)),m[id]];
        };
        team.versions=Object.fromEntries(getOrderIds().map(id=>[id,
          JSON.stringify(relevant(old.tables,old.orderMeta,id))===JSON.stringify(relevant(state.tables,state.orderMeta,id))?
          old.versions[id]||team.rev:team.rev]));
        localSave();
      }
      restore(JSON.parse(snapshot()));
      listPage=Math.max(0,Math.floor(getOrderIds().indexOf(state.selectedOrder)/12));
      environment();
      return true;
    }catch(e){
      restore(JSON.parse(confirmedCopy));recompute();
      message('未确认保存，请刷新核对 · '+e.message);
      toast('未确认保存：'+e.message);return false;
    }finally{team.busy=false;}
  }
  function enterSample(){
    if(team.busy||sample)return;
    if(!confirm('进入独立示例沙盒？不会改写原台账，退出后丢弃演示改动。'))return;
    approvalFilter="all";state.statusFilter="ALL";state.samplePreset="default";
    if(byId("orderSearchBox"))byId("orderSearchBox").value="";
    sample=true;
    state.records=[];team.rev=0;team.versions={};state.tables=emptyTables();state.orderMeta={};
    confirmedCopy=snapshot();loadSampleData("default");
  }
  async function switchSamplePreset(key){
    if(!sample||!SAMPLE_PRESETS[key])return;
    state.samplePreset=key;
    approvalFilter="all";state.statusFilter="ALL";
    if(byId("orderSearchBox"))byId("orderSearchBox").value="";
    state.records=[];state.editedDrafts={};state.editedReplies={};state.llmSummaries={};state.qaHistory={};
    await loadSampleData(key);
  }
  function historyFor(id){
    return state.records.filter(r=>r.order_id===id&&r.version!=null&&r.version===team.versions[id]);
  }
  function timeline(id){
    const history=historyFor(id);
    const steps=['销售','计划','质检'];
    return `<div class="track"><b>${sample?'模拟会签':team.enabled?'部门会签':'本机确认'} · R${team.versions[id]||0}</b>
      ${team.enabled||sample?steps.map(s=>s+(history.some(r=>r.dept===s&&r.decision==='approve')?' ✓':'')).join(' → '):'仅记录在本机，不代表公司归档'}
      ${history.map(r=>`<p>${esc(r.confirmed_at)} · ${esc(r.reviewer)} · ${r.decision==='reject'?'退回':'通过'} · ${esc(r.note)}</p>`).join('')}</div>`;
  }
  let approvalFilter="all",exportItems=[];
  function exportFiltered(){
    const rows=exportItems.map(x=>[x.orderId,x.meta.customer,x.meta.product,x.meta.line,x.rr.version_check?.latest_version,
      x.rr.capacity_check?.scenarios?.at(-1)?.gap,STATUS_TEXT[x.rr.overall_status],team.versions[x.orderId]||0]);
    if(!rows.length)return toast("无匹配订单");
    downloadFile("筛选订单.csv",["订单,客户,产品,产线,最新版本,缺口,核对状态,数据版本",...rows.map(r=>r.map(v=>'"'+csvCell(v).replaceAll('"','""')+'"').join(','))].join("\r\n"));
  }
  function dashboard(items){
    const rows=items.map(x=>x.rr.capacity_check).filter(Boolean);
    const gap=rows.reduce((n,c)=>n+(c.scenarios?.at(-1)?.gap||0),0);
    const waiting=items.filter(x=>!getLatestRecord(x.orderId)).length;
    const today=state.tables.erp.filter(r=>r?.entered_at?.startsWith(todayDateStr()));
    const changes=Array.from({length:7},(_,i)=>{
      const day=new Date();day.setDate(day.getDate()-6+i);
      const label=day.toLocaleDateString('sv-SE');
      return [label,state.tables.erp.filter(r=>r?.entered_at?.startsWith(label)).length];
    });
    const max=Math.max(1,...changes.map(r=>r[1]));
    const capacity=rows.map(c=>{
      const s=c.scenarios?.at(-1);
      const rate=c.confirmed_capacity&&s?Math.max(0,Math.round(100*(s.qty-c.usable_inventory)/c.confirmed_capacity)):null;
      return Number.isFinite(rate)?rate:null;
    }).filter(x=>x!==null);
    return `<section class="pulse">
      <div><small>今日录入订单</small><strong>${new Set(today.map(r=>r.order_id)).size}</strong></div>
      <div><small>待完成会签</small><strong>${waiting}</strong></div>
      <div title="逐单最新版本缺口之和，不做跨订单产能分配"><small>已知缺口合计（件）</small><strong>${rows.some(c=>c.scenarios?.at(-1)?.gap!=null)?fmtNum(gap):'—'}</strong></div>
      <div title="单笔净需求与已确认产能之比，非车间整体利用率"><small>最高单笔负荷</small><strong>${capacity.length?Math.max(...capacity)+'%':'—'}</strong></div>
      <div><small>近 7 日变更单</small><div class="spark">${changes.map(([d,n])=>`<i title="${d} · ${n} 条" style="height:${3+29*n/max}px"></i>`).join('')}</div></div></section>`;
  }

  function renderLineLoadOverview(allItems) {
    const lineMap = new Map();
    for (const c of (state.tables.cap || [])) {
      if (!c || !c.line_id) continue;
      if (!lineMap.has(c.line_id)) lineMap.set(c.line_id, { line: c.line_id, cap: 0, ot: 0, demand: 0, stock: 0, orders: [] });
      const entry = lineMap.get(c.line_id);
      entry.cap += Number(c.confirmed_capacity || 0);
      entry.ot += Number(c.pending_overtime || 0);
    }
    for (const item of allItems) {
      const mesRows = (state.tables.mes || []).filter((m) => m && m.order_id === item.orderId);
      const lines = Array.from(new Set(mesRows.map((m) => m.line_id).filter(Boolean)));
      const scs = item.rr.capacity_check?.scenarios || [];
      const latestQty = scs.length ? Number(scs[scs.length - 1].qty || 0) : 0;
      const usableStock = Number(item.rr.capacity_check?.usable_inventory || 0);
      for (const lid of lines) {
        if (!lineMap.has(lid)) lineMap.set(lid, { line: lid, cap: 0, ot: 0, demand: 0, stock: 0, orders: [] });
        const entry = lineMap.get(lid);
        entry.demand += latestQty;
        entry.stock += usableStock;
        entry.orders.push(item.orderId);
      }
    }
    const entries = Array.from(lineMap.values()).filter((e) => e.orders.length > 0);
    if (!entries.length) return "";
    return `
      <div class="card line-load-card">
        <div class="card-header">
          <span class="card-title">跨订单产线总负荷总览</span>
          <span style="font-size:12px;color:var(--text-muted)">按产线汇总各订单最新净需求（需求 − 合格库存）对比已确认常规产能</span>
        </div>
        <div class="card-body">
          <div class="line-load-grid">
            ${entries.map((e) => {
              const netDemand = Math.max(0, e.demand - e.stock);
              const pct = e.cap > 0 ? Math.round((netDemand / e.cap) * 100) : (netDemand > 0 ? 999 : 0);
              const over = Math.max(0, netDemand - e.cap);
              const barColor = pct > 100 ? "#ef4444" : pct >= 85 ? "#f59e0b" : "#10b981";
              return `
                <div class="line-load-item">
                  <div class="line-load-head">
                    <span>${esc(e.line)} <small style="font-weight:400;color:var(--text-muted)">(${e.orders.length} 单)</small></span>
                    <span style="color:${barColor}">${e.cap > 0 ? pct + "%" : "缺产能"}${over > 0 ? ` · 超载 ${fmtNum(over)} 件` : ""}</span>
                  </div>
                  <div class="line-load-bar"><div class="line-load-fill" style="width:${Math.min(100, pct)}%;background:${barColor}"></div></div>
                  <div class="line-load-meta">
                    <span>净需求 ${fmtNum(netDemand)} / 产能 ${fmtNum(e.cap)} 件</span>
                    <span>${e.ot > 0 ? `待批加班 ${fmtNum(e.ot)}` : "无待批加班"}</span>
                  </div>
                </div>`;
            }).join("")}
          </div>
        </div>
      </div>
    `;
  }
  async function checkBackendHealth() {
    const tag = document.getElementById("llmStatusTag");
    const desc = document.getElementById("llmStatusDesc");
    const remote="https://panruiqi81-huaheng-order-system.ms.show";
    const bases=team.enabled||location.origin===remote?["."]:location.hostname.endsWith(".github.io")?[remote]:[".",remote];
    for (const base of bases) {
      try {
        const resp = await fetch(`${base}/api/health`,{signal:AbortSignal.timeout(4500)});
        if (!resp.ok) continue;
        const data = await resp.json();
        if (data && data.status === "ok" && data.gateway && data.gateway !== "fake") {
          state.apiBase = base;team.stream=data.verified_stream===true;
          state.backendHealth = {
            online: true,
            gateway: data.gateway,
            model: data.model,
          };
          if (data.gateway && data.gateway !== "fake") {
            tag.className = "tag tag-OK";
            tag.textContent = `在线智能服务已就绪 (${data.model})`;
            desc.textContent = `当前已连接大模型服务（${data.model}），可直接在订单页使用“智能生成解读与草稿”和“智能问答”。`;
          } else if (data.gateway === "fake") {
            tag.className = "tag tag-ATTENTION";
            tag.textContent = "本地测试通道运行中";
          } else {
            tag.className = "tag tag-MANUAL_REVIEW";
            tag.textContent = "未配置服务端模型密钥";
          }
          return;
        }
      } catch (_) {}
    }
    state.backendHealth = { online: false, gateway: null, model: null };
    if (state.clientApi.key) {
      tag.className = "tag tag-OK";
      tag.textContent = `直连模式已启用 (${state.clientApi.model})`;
    } else {
      tag.className = "tag tag-MANUAL_REVIEW";
      tag.textContent = "本地规则问答（模型暂不可用，仍可核对与拟稿）";
    }
  }

  /* ---------------- 订单发现与规则计算 ---------------- */
  function getOrderIds() {
    const ids = new Set();
    for (const k of ["erp", "mes", "wms"]) {
      for (const r of state.tables[k] || []) {
        if (r && r.order_id) ids.add(String(r.order_id).trim());
      }
    }
    return Array.from(ids).sort();
  }

  function normalizeTablesForEngine() {
    const ts = nowStr().replace(" ", "T");
    const today = ts.slice(0, 10);
    const norm = { erp: [], mes: [], cap: [], wms: [], qms: [] };

    norm.erp = (state.tables.erp || []).map((r) => {
      if (!r) return null;
      const st = r.status || "proposed";
      return {
        order_id: String(r.order_id || "").trim(),
        change_version: String(r.change_version || "V1").trim(),
        qty: Number(r.qty),
        due_date: String(r.due_date || today).trim(),
        status: st,
        proposed_at: r.proposed_at || ts,
        entered_at: r.entered_at || ts,
        countersign_plan: r.countersign_plan || (st === "proposed" ? "no" : "yes"),
        countersign_sales: r.countersign_sales || (st === "proposed" ? "no" : "yes"),
        quality_approval: r.quality_approval || "no",
        released_by: r.released_by || (st === "released" ? "已签发" : ""),
        released_at: r.released_at || (st === "released" ? ts : ""),
      };
    });

    norm.mes = (state.tables.mes || []).map((r) => !r ? null : ({
      schedule_id: String(r.schedule_id || "P-01").trim(),
      order_id: String(r.order_id || "").trim(),
      planned_version: String(r.planned_version || "V1").trim(),
      qty: Number(r.qty),
      line_id: String(r.line_id || "1号线").trim(),
      status: r.status || "released",
      updated_at: r.updated_at || ts,
    }));

    norm.cap = (state.tables.cap || []).map((r) => !r ? null : ({
      line_id: String(r.line_id || "1号线").trim(),
      window_start: r.window_start || today,
      window_end: r.window_end || today,
      confirmed_capacity: Number(r.confirmed_capacity || 0),
      pending_overtime: Number(r.pending_overtime || 0),
    }));

    norm.wms = (state.tables.wms || []).map((r) => !r ? null : ({
      order_id: String(r.order_id || "").trim(),
      sku: String(r.sku || "").trim(),
      batch_id: String(r.batch_id || "").trim(),
      available_qty: Number(r.available_qty || 0),
      wms_hold_status: r.wms_hold_status || "released",
      recorded_at: r.recorded_at || ts,
    }));

    norm.qms = (state.tables.qms || []).map((r) => !r ? null : ({
      batch_id: String(r.batch_id || "").trim(),
      hold_status: r.hold_status || "released",
      record_version: Number(r.record_version || 1),
      effective_at: r.effective_at || ts,
      recorded_at: r.recorded_at || ts,
      signed_by: String(r.signed_by ?? "").trim(),
    }));

    return { tables: norm, errors: [...state.importErrors] };
  }

  function buildCleanSummary(oid, rr) {
    if (state.llmSummaries[oid]) return state.llmSummaries[oid];
    if (rr.overall_status === "MANUAL_REVIEW") {
      const reasons = [...(rr.input_errors || []), ...(rr.manual_review_reasons || [])]
        .map((s) => s.replace(/ERP 快照|MES 快照|WMS 快照|产能快照/g, "数据表").replace(/，可用库存按 0 测算.*$/, ""));
      return `当前订单缺少部分关联信息（${reasons.join("；") || "请检查排产、产能或批次质检记录"}），补充完整后即可得出准确核对结论。`;
    }
    const ver = rr.version_check || {};
    const cap = rr.capacity_check || {};
    const scs = cap.scenarios || [];
    const lastSc = scs.length ? scs[scs.length - 1] : null;
    const parts = [];

    if (!ver.approved_version) {
      parts.push(`最新变更版本 ${ver.latest_version} 尚处于“${VER_STATUS_TEXT[ver.latest_status] || "待确认"}”状态，暂无正式签发版本`);
    } else if (ver.latest_version !== ver.approved_version) {
      parts.push(`当前生效版本为 ${ver.approved_version}，新申请的 ${ver.latest_version} 版本仍待内部会签确认`);
    } else {
      parts.push(`已正式签发最新版本 ${ver.approved_version}`);
    }

    const verConflicts = (ver.findings || []).filter((f) => f.level === "CONFLICT");
    if (verConflicts.length) {
      parts.push("车间现行排产版本与已签发版本不一致，需尽快确认排产切换安排");
    } else {
      parts.push("车间现行排产与当前生效版本一致");
    }

    if (lastSc && cap.confirmed_capacity !== null) {
      if (lastSc.gap > 0) {
        parts.push(`按 ${lastSc.version}（${fmtNum(lastSc.qty)} 件）测算：可用常规产能 ${fmtNum(cap.confirmed_capacity)} 件 + 合格库存 ${fmtNum(cap.usable_inventory)} 件 = ${fmtNum(lastSc.supply)} 件，尚有 ${fmtNum(lastSc.gap)} 件缺口${cap.pending_overtime > 0 ? `（另有 ${fmtNum(cap.pending_overtime)} 件加班产能待审批）` : ""}`);
      } else {
        parts.push(`按 ${lastSc.version}（${fmtNum(lastSc.qty)} 件）测算产能与合格库存充足`);
      }
    }

    if ((rr.quality_findings || []).some((f) => f.level === "HARD_STOP")) {
      const blockedList = Object.entries(rr.blocked_qty_by_batch || {}).map(([b, q]) => `${b}（${q} 件）`).join("、");
      parts.push(`关联批次 ${blockedList} 处于冻结或待复检状态，未计入可用库存`);
    }

    return parts.join("；") + "。";
  }

  function buildDefaultReply(oid, rr, meta) {
    if (Object.prototype.hasOwnProperty.call(state.editedReplies, oid)) return state.editedReplies[oid];
    const ver = rr.version_check || {};
    const prod = meta.product ? `（${meta.product}）` : "";
    if (rr.overall_status === "OK" && !(rr.pending || []).length) {
      return `您好，订单 ${oid}${prod} 已按 ${ver.approved_version} 版本安排生产，当前产线排期与在库合格物料均已到位，正按计划正常推进。`;
    }
    return `您好，您提交的订单 ${oid}${prod} 变更需求我们已收到。目前现场正在按现行生效版本（${ver.approved_version || "待核定"}）保障生产，新变更涉及的产线排期与物料批次正在内部加紧核实，确认后将第一时间向您同步具体方案。`;
  }

  function buildDefaultDraftText(oid, p, rr) {
    const key = `${oid}:${p.id}`;
    if (Object.prototype.hasOwnProperty.call(state.editedDrafts, key)) return state.editedDrafts[key];
    const cap = rr.capacity_check || {};
    const scs = cap.scenarios || [];
    const lastSc = scs.length ? scs[scs.length - 1] : null;

    if (p.owner.includes("质量")) {
      const batches = Object.keys(rr.blocked_qty_by_batch || {}).join("、") || "关联批次";
      return `订单 ${oid} 关联的库存批次 ${batches} 当前未处于合格放行状态（暂未计入可用库存），请质检部门核实最新检验情况并反馈处理意见。`;
    }
    if (p.owner.includes("工厂经理") || p.owner.includes("人事")) {
      return `订单 ${oid} 按变更需求测算存在产能缺口，产线申报有 ${cap.pending_overtime || 0} 件待审批加班产能，请确认是否安排加班及可执行班次。`;
    }
    if (p.owner.includes("向客户答复")) {
      return `订单 ${oid} 按新版本（${lastSc ? lastSc.qty : ""} 件）核算存在 ${lastSc ? lastSc.gap : ""} 件供给缺口，请销售与客户沟通协调分批交货或调整数量方案，并将确认结果回填。`;
    }
    return `订单 ${oid} 涉及“${p.item}”，请${p.owner.replace(/（.*?）/g, "")}尽快会签确认执行方案。`;
  }

  function recompute() {
    const snap = normalizeTablesForEngine();
    const orderIds = getOrderIds();
    state.evaluations.clear();

    for (const oid of orderIds) {
      const rr = ENGINE.evaluate(snap, oid);
      const wmsRow = (state.tables.wms || []).find((w) => w && w.order_id === oid);
      const mesRow = (state.tables.mes || []).find((m) => m && m.order_id === oid);
      const m = state.orderMeta[oid] || {};
      state.evaluations.set(oid, {
        orderId: oid,
        rr,
        meta: {
          customer: m.customer || "常规客户",
          product: m.product || (wmsRow && wmsRow.sku ? wmsRow.sku : "常规产品"),
          sku: m.sku || (wmsRow && wmsRow.sku) || "—",
          line: mesRow ? mesRow.line_id : "未排产",
        },
      });
    }

    if (!orderIds.length) {
      state.selectedOrder = null;
    } else if (!state.selectedOrder || !state.evaluations.has(state.selectedOrder)) {
      state.selectedOrder = orderIds[0];
    }

    document.getElementById("navOrderCount").textContent = String(orderIds.length);
    document.getElementById("navRecordCount").textContent = String(state.records.length);
    document.getElementById("brandTitleText").textContent = state.settings.orgName
      ? `${state.settings.orgName}`
      : "订单变更协同";
    document.getElementById("btnPrintTop").style.display = state.selectedOrder ? "inline-flex" : "none";

    renderOrdersPage();
    renderLedgerPage();
    renderRecords();
  }

  /* ---------------- 页面 1：订单核对主视图 ---------------- */
  function getLatestRecord(oid) {
    return historyFor(oid).find(r=>r.final!==false)||null;
  }

  function renderOrdersPage() {
    const rootEl = document.getElementById("ordersPageContainer");
    const allItems = Array.from(state.evaluations.values());

    if (!allItems.length) {
      rootEl.innerHTML = `
        <div class="empty-workspace">
          <div class="empty-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>
          </div>
          <h2 class="empty-title">开始核对订单变更</h2>
          <p class="empty-desc">直接新建一笔订单变更，或导入业务部门导出的 CSV 表格，自动比对排产版本、产线可用产能与库存批次状态，并生成跨部门确认草稿。</p>
          <div class="empty-actions">
            <button class="btn btn-primary" onclick="App.openNewOrderModal()">+ 新建订单</button>
            <button class="btn" onclick="App.go('ledger')">导入 CSV 表格</button>
            <button class="btn" onclick="App.loadSampleData()">进入示例沙盒</button>
          </div>
        </div>
      `;
      return;
    }

    const counts = {
      ALL: allItems.length,
      HARD_STOP: allItems.filter((x) => x.rr.overall_status === "HARD_STOP").length,
      CONFLICT: allItems.filter((x) => x.rr.overall_status === "CONFLICT").length,
      ATTENTION: allItems.filter((x) => x.rr.overall_status === "ATTENTION").length,
      OK: allItems.filter((x) => x.rr.overall_status === "OK").length,
    };

    const statsCards = [
      { key: "ALL", label: "全部订单", num: counts.ALL, color: "var(--text-main)" },
      { key: "ATTENTION", label: "待内部确认", num: counts.ATTENTION, color: "var(--warn-color)" },
      { key: "CONFLICT", label: "排产版本不一致", num: counts.CONFLICT, color: "var(--err-color)" },
      { key: "HARD_STOP", label: "存在冻结批次", num: counts.HARD_STOP, color: "var(--err-color)" },
      { key: "OK", label: "可正常执行", num: counts.OK, color: "var(--ok-color)" },
    ];

    const searchInputVal = document.getElementById("orderSearchBox")?.value || "";
    const q = searchInputVal.trim().toLowerCase();
    const filtered = allItems.filter((item) => {
      if (state.statusFilter !== "ALL" && item.rr.overall_status !== state.statusFilter) return false;
      const rec=getLatestRecord(item.orderId);
      if(approvalFilter!=='all'&&(rec?.decision||'pending')!==approvalFilter)return false;
      if (!q) return true;
      return `${item.orderId} ${item.meta.customer} ${item.meta.product} ${item.meta.sku} ${item.meta.line}`.toLowerCase().includes(q);
    });

    exportItems=filtered;
    listPage=Math.min(listPage,Math.max(0,Math.ceil(filtered.length/12)-1));
    const pageItems=filtered.slice(listPage*12,listPage*12+12);
    const cur=pageItems.find(r=>r.orderId===state.selectedOrder)||pageItems[0];
    if(!cur) {state.selectedOrder=null;byId("btnPrintTop").style.display="none";}
    else byId("btnPrintTop").style.display="inline-flex";
    if (cur && cur.orderId !== state.selectedOrder) state.selectedOrder = cur.orderId;

    const statsHtml = statsCards.map((s) => `
      <div class="stat-box ${state.statusFilter === s.key ? "selected" : ""}" onclick="App.setFilter('${s.key}')">
        <div class="stat-label">${esc(s.label)}</div>
        <div class="stat-num num" style="color:${s.color}">${s.num}</div>
      </div>
    `).join("");
    const listItemsHtml = renderOrderListItems(pageItems) + (filtered.length > 12
      ? `<div class="track"><button class="btn btn-sm" onclick="App.page(-1)" ${listPage ? "" : "disabled"}>上页</button> ${listPage + 1} / ${Math.ceil(filtered.length / 12)} <button class="btn btn-sm" onclick="App.page(1)" ${(listPage + 1) * 12 >= filtered.length ? "disabled" : ""}>下页</button></div>`
      : "");
    const detailHtml = cur
      ? renderOrderDetail(cur)
      : `<div class="card"><div class="card-body" style="color:var(--text-muted)">未找到匹配的订单</div></div>`;

    if (!byId("ordersBoardShell")) {
      rootEl.innerHTML = `
        <div id="ordersBoardShell">
          <div id="pulseDashboard">${dashboard(allItems)}</div>
          <div id="lineLoadOverview">${renderLineLoadOverview(allItems)}</div>
          <div class="stats-row" id="statsRowWrap">${statsHtml}</div>
          <div class="split-board">
            <div class="order-list-card">
              <div class="list-toolbar">
                <div class="list-toolbar-top">
                  <span id="orderListCount">订单列表 (${filtered.length})</span>
                  <button class="btn btn-sm" onclick="App.exportFiltered()">批量导出</button>
                </div>
                <select aria-label="会签状态" id="approvalFilterSelect" class="input" style="margin-bottom:8px" onchange="App.approval(this.value)">
                  ${Object.entries({all:'全部会签状态',pending:'待完成',approve:'已确认',reject:'已退回'}).map(([key,name])=>`<option value="${key}" ${approvalFilter===key?'selected':''}>${name}</option>`).join('')}
                </select>
                <input type="search" class="input" id="orderSearchBox" value="${esc(searchInputVal)}" placeholder="搜索订单号 / 客户 / 产品…" oninput="App.onSearchOrders(this.value)">
              </div>
              <div class="order-items" id="orderItemsWrap">${listItemsHtml}</div>
            </div>
            <div id="orderDetailPane">${detailHtml}</div>
          </div>
        </div>
      `;
    } else {
      byId("pulseDashboard").innerHTML = dashboard(allItems);
      byId("lineLoadOverview").innerHTML = renderLineLoadOverview(allItems);
      byId("statsRowWrap").innerHTML = statsHtml;
      byId("orderListCount").textContent = `订单列表 (${filtered.length})`;
      if (byId("approvalFilterSelect")) byId("approvalFilterSelect").value = approvalFilter;
      byId("orderItemsWrap").innerHTML = listItemsHtml;
      byId("orderDetailPane").innerHTML = detailHtml;
    }

    if (cur) renderPrintArea(cur);
  }

  function renderOrderListItems(filtered) {
    if (!filtered.length) {
      return `<div style="padding:24px 12px;text-align:center;color:var(--text-muted);font-size:13px">无匹配订单</div>`;
    }
    return filtered.map((item) => {
      const st = item.rr.overall_status;
      const ver = item.rr.version_check;
      const rec = getLatestRecord(item.orderId);
      const verInfo = ver ? `${ver.approved_version || "未签发"} → ${ver.latest_version || "—"}` : "待补充信息";
      const recBadge = rec
        ? `<span class="mini-tag ${rec.decision === "approve" ? "mt-done" : "mt-back"}">${rec.decision === "approve" ? "已确认" : "已退回"}</span>`
        : `<span class="mini-tag mt-wait">待确认</span>`;
      return `
        <div class="order-item ${item.orderId === state.selectedOrder ? "active" : ""}" data-id="${esc(item.orderId)}" onclick="App.pickOrder(this.dataset.id)">
          <div class="oi-head">
            <span class="oi-id code-font">${esc(item.orderId)}</span>
            <span class="tag tag-${esc(st)}">${esc(STATUS_TEXT[st] || st)}</span>
          </div>
          <div class="oi-sub">${esc(item.meta.customer)} · ${esc(item.meta.product)}</div>
          <div class="oi-foot">
            <span>版本 ${esc(verInfo)}</span>
            ${recBadge}
          </div>
        </div>
      `;
    }).join("");
  }

  function onSearchOrders() {
    listPage = 0;
    renderOrdersPage();
  }

  function setFilter(key) {
    listPage=0; state.statusFilter = state.statusFilter === key && key !== "ALL" ? "ALL" : key;
    renderOrdersPage();
  }

  function pickOrder(oid) {
    state.selectedOrder = oid;
    renderOrdersPage();
  }

  function setSubtab(tab) {
    state.subtab = tab;
    renderOrdersPage();
  }

  /* ---------------- 订单详情面板渲染 ---------------- */
  function renderOrderDetail(ev) {
    const { orderId, rr, meta } = ev;
    const st = rr.overall_status;
    const ver = rr.version_check;
    const cap = rr.capacity_check;
    const scs = cap ? (cap.scenarios || []) : [];
    const latestSc = scs.length ? scs[scs.length - 1] : null;
    const pendingCount = (rr.pending || []).length;
    const rec = getLatestRecord(orderId);

    let topBanner = "";
    if (st === "MANUAL_REVIEW") {
      topBanner = `
        <div class="notice-bar nb-info">
          <span>该订单尚未录齐排产计划、产能或批次质检信息，请补充完整后再执行确认。</span>
          <button class="btn btn-sm" onclick="App.go('ledger')">前往补充数据</button>
        </div>`;
    } else if (st === "HARD_STOP") {
      topBanner = `
        <div class="notice-bar nb-err">
          <span>该订单关联的库存批次存在质量冻结或返工待复检情况，冻结数量已自动从可用库存中扣除，需质检部门确认。</span>
        </div>`;
    } else if (st === "CONFLICT") {
      topBanner = `
        <div class="notice-bar nb-err">
          <span>车间当前生产的订单版本与已签发生效版本不一致，请计划与销售尽快确认排产调整方案。</span>
        </div>`;
    }

    return `
      <div class="card">
        <div class="card-body">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2 style="font-size:18px;font-weight:700" class="code-font">${esc(orderId)}</h2>
              <span class="tag tag-${esc(st)}">${esc(STATUS_TEXT[st] || st)}</span>
              ${rec ? `<span class="mini-tag ${rec.decision === "approve" ? "mt-done" : "mt-back"}">${rec.decision === "approve" ? `已由 ${esc(rec.reviewer)} 确认` : `已由 ${esc(rec.reviewer)} 退回`}</span>` : ""}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-sm" onclick="App.openQuickOrderModal('meta')">编辑信息</button>
              <button class="btn btn-sm" onclick="App.openQuickOrderModal('version')">+ 新增变更版本</button>
              ${ver && ver.latest_status && ver.latest_status !== "released" ? `<button class="btn btn-sm" onclick="App.advanceOrderStatus()">${ver.latest_status === "proposed" ? "推进为已会签" : "签发生效"}</button>` : ""}
              <button class="btn btn-sm" data-id="${esc(orderId)}" onclick="App.deleteOrder(this.dataset.id)">删除订单</button>
              <button class="btn btn-sm btn-primary" onclick="App.printSheet()">打印确认单</button>
            </div>
          </div>

          <div class="detail-top-grid">
            <div>
              <div class="dt-label">客户名称</div>
              <div class="dt-val">${esc(meta.customer)}</div>
            </div>
            <div>
              <div class="dt-label">产品 / 物料</div>
              <div class="dt-val">${esc(meta.product)}${meta.sku && meta.sku !== "—" && meta.sku !== meta.product ? ` (${esc(meta.sku)})` : ""}</div>
            </div>
            <div>
              <div class="dt-label">生产产线</div>
              <div class="dt-val">${esc(meta.line)}</div>
            </div>
            <div>
              <div class="dt-label">最新需求量 / 要求交期</div>
              <div class="dt-val">${latestSc ? `${fmtNum(latestSc.qty)} 件 · ${esc(latestSc.due_date)}` : (ver ? esc(ver.latest_version || "—") : "—")}</div>
            </div>
          </div>
        </div>
      </div>

      ${topBanner}

      <div class="tab-bar">
        <button class="tab-link ${state.subtab === "detail" ? "active" : ""}" onclick="App.setSubtab('detail')">核对详情</button>
        <button class="tab-link ${state.subtab === "drafts" ? "active" : ""}" onclick="App.setSubtab('drafts')">
          <span>待办与沟通草稿</span>
          ${pendingCount > 0 ? `<span class="mini-tag mt-back">${pendingCount}</span>` : ""}
        </button>
        <button class="tab-link ${state.subtab === "qa" ? "active" : ""}" onclick="App.setSubtab('qa')">智能问答</button>
        <button class="tab-link ${state.subtab === "confirm" ? "active" : ""}" onclick="App.setSubtab('confirm')">人工确认</button>
      </div>

      ${state.subtab === "detail" ? renderTabDetail(ev) : ""}
      ${state.subtab === "drafts" ? renderTabDrafts(ev) : ""}
      ${state.subtab === "qa" ? renderTabQa(ev) : ""}
      ${state.subtab === "confirm" ? renderTabConfirm(ev) : ""}
    `;
  }

  function renderCallLogDrawer() {
    if (!state.callLogs.length) return "";
    return `
      <details style="margin-top:12px;font-size:12px;color:var(--text-muted)">
        <summary style="cursor:pointer;user-select:none">查看模型服务调用记录 (${state.callLogs.length})</summary>
        <div class="table-scroll" style="margin-top:8px">
          <table class="clean-table">
            <thead><tr><th>请求时间</th><th>服务项</th><th>模型</th><th>耗时</th><th>状态</th></tr></thead>
            <tbody>
              ${state.callLogs.slice(0, 10).map((c) => `
                <tr>
                  <td class="code-font">${esc((c.started_at || "").replace("T", " ").slice(0, 19))}</td>
                  <td>${esc(c.purpose || "智能服务")}</td>
                  <td class="code-font">${esc(c.model || "—")}</td>
                  <td class="num">${esc(c.duration_ms)} ms</td>
                  <td>${c.ok ? '<span style="color:var(--ok-color)">成功</span>' : '<span style="color:var(--err-color)">失败</span>'}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </details>
    `;
  }

  function renderVersionDiffStrip(erpRows) {
    if (!erpRows || erpRows.length < 2) return "";
    const sorted = erpRows.slice().sort((a, b) => (ENGINE.versionNo(a.change_version) ?? 0) - (ENGINE.versionNo(b.change_version) ?? 0));
    const prev = sorted[sorted.length - 2];
    const curr = sorted[sorted.length - 1];
    const dq = Number(curr.qty || 0) - Number(prev.qty || 0);
    const pct = Number(prev.qty) > 0 ? ((dq / Number(prev.qty)) * 100).toFixed(1) : null;
    const qtyDeltaHtml = dq === 0
      ? `<span class="diff-delta diff-flat">无变化</span>`
      : `<span class="diff-delta ${dq > 0 ? "diff-up" : "diff-down"}">${dq > 0 ? "+" : ""}${fmtNum(dq)} 件${pct !== null ? ` (${dq > 0 ? "+" : ""}${pct}%)` : ""}</span>`;
    let dueDeltaHtml = `<span class="diff-delta diff-flat">交期不变</span>`;
    if (prev.due_date && curr.due_date && prev.due_date !== curr.due_date) {
      const days = Math.round((new Date(curr.due_date) - new Date(prev.due_date)) / 86400000);
      if (Number.isFinite(days) && days !== 0) {
        dueDeltaHtml = days < 0
          ? `<span class="diff-delta diff-up">提前 ${Math.abs(days)} 天</span>`
          : `<span class="diff-delta diff-down">延后 ${days} 天</span>`;
      }
    }
    return `
      <div class="diff-strip">
        <div class="diff-cell">
          <small>数量变更（${esc(prev.change_version)} → ${esc(curr.change_version)}）</small>
          <strong>${fmtNum(prev.qty)} → ${fmtNum(curr.qty)} 件${qtyDeltaHtml}</strong>
        </div>
        <div class="diff-cell">
          <small>交期变更</small>
          <strong>${esc(prev.due_date || "—")} → ${esc(curr.due_date || "—")}${dueDeltaHtml}</strong>
        </div>
        <div class="diff-cell">
          <small>审批状态变化</small>
          <strong>${esc(VER_STATUS_TEXT[prev.status] || prev.status)} → ${esc(VER_STATUS_TEXT[curr.status] || curr.status)}</strong>
        </div>
      </div>
    `;
  }

  /* ---- 子页 1：核对详情 ---- */
  function renderTabDetail(ev) {
    const { orderId, rr } = ev;
    const erpRows = (state.tables.erp || []).filter((r) => r && r.order_id === orderId);
    const mesRows = (state.tables.mes || []).filter((r) => r && r.order_id === orderId);
    const wmsRows = (state.tables.wms || []).filter((r) => r && r.order_id === orderId);
    const qmsRows = (state.tables.qms || []).filter(Boolean);

    const ver = rr.version_check;
    const cap = rr.capacity_check;
    const scs = cap ? (cap.scenarios || []) : [];
    const focusSc = scs.length ? scs[scs.length - 1] : null;

    let progressHtml = "";
    if (cap && focusSc && cap.confirmed_capacity !== null && focusSc.qty > 0) {
      const denom = Math.max(focusSc.qty, focusSc.supply || 0);
      const pPlan = Math.min(100, (cap.confirmed_capacity / denom) * 100).toFixed(1);
      const pStock = Math.min(100 - parseFloat(pPlan), ((cap.usable_inventory || 0) / denom) * 100).toFixed(1);
      const pShort = focusSc.gap > 0 ? Math.max(0, 100 - parseFloat(pPlan) - parseFloat(pStock)).toFixed(1) : 0;
      progressHtml = `
        <div class="cap-progress-box">
          <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:600">
            <span>版本 ${esc(focusSc.version)} 供需对比（需求 ${fmtNum(focusSc.qty)} 件 · 交期 ${esc(focusSc.due_date)}）</span>
            <span style="color:${focusSc.gap > 0 ? "var(--err-color)" : "var(--ok-color)"}">${focusSc.gap > 0 ? `缺口 ${fmtNum(focusSc.gap)} 件` : "产能与库存充足"}</span>
          </div>
          <div class="cap-track">
            <div class="cap-seg-plan" style="width:${pPlan}%"></div>
            <div class="cap-seg-stock" style="width:${pStock}%"></div>
            ${focusSc.gap > 0 ? `<div class="cap-seg-short" style="width:${pShort}%"></div>` : ""}
          </div>
          <div class="cap-legend">
            <span><i class="dot-sq" style="background:#2563eb"></i>可用常规产能：<b>${fmtNum(cap.confirmed_capacity)}</b> 件</span>
            <span><i class="dot-sq" style="background:#10b981"></i>合格在库数量：<b>${fmtNum(cap.usable_inventory)}</b> 件</span>
            ${focusSc.gap > 0 ? `<span style="color:var(--err-color)"><i class="dot-sq" style="background:#ef4444"></i>供给缺口：<b>${fmtNum(focusSc.gap)}</b> 件</span>` : ""}
            ${cap.pending_overtime > 0 ? `<span>待审批加班产能：<b>${fmtNum(cap.pending_overtime)}</b> 件（审批前未计入）</span>` : ""}
          </div>
        </div>
      `;
    }

    return `
      <div class="card">
        <div class="card-header">
          <span class="card-title">影响分析概要</span>
          ${rr.overall_status !== "MANUAL_REVIEW" ? `
            <button class="btn btn-sm btn-primary" id="btnSmartAnalyze" onclick="App.runSmartAnalysis()">
              <span>智能生成解读与沟通草稿</span>
            </button>` : ""}
        </div>
        <div class="card-body">
          <div class="summary-panel">${esc(buildCleanSummary(orderId, rr))}</div>
          ${renderCallLogDrawer()}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><span class="card-title">订单版本与车间排产比对</span></div>
        <div class="card-body">
          ${renderVersionDiffStrip(erpRows)}
          <div class="table-scroll">
            <table class="clean-table">
              <thead><tr><th>订单版本</th><th>订单数量</th><th>要求交期</th><th>当前状态</th><th>签发确认</th></tr></thead>
              <tbody>
                ${erpRows.length ? erpRows.map((r) => `
                  <tr>
                    <td class="code-font"><b>${esc(r.change_version)}</b> ${ver && ver.approved_version === r.change_version && r.status === "released" ? '<span class="mini-tag mt-done">当前生效</span>' : ""}</td>
                    <td class="num"><b>${fmtNum(r.qty)}</b> 件</td>
                    <td class="code-font">${esc(r.due_date)}</td>
                    <td>${esc(VER_STATUS_TEXT[r.status] || r.status)}</td>
                    <td>${esc(r.released_by || "—")}</td>
                  </tr>`).join("") : `<tr><td colspan="5" style="color:var(--text-muted)">暂无订单变更记录</td></tr>`}
              </tbody>
            </table>
          </div>

          <div class="table-scroll" style="margin-top:12px">
            <table class="clean-table">
              <thead><tr><th>排产单号</th><th>生产产线</th><th>当前生产版本</th><th>排产数量</th><th>版本比对结果</th></tr></thead>
              <tbody>
                ${mesRows.length ? mesRows.map((s) => {
                  const baseV = ver ? ENGINE.versionNo(ver.approved_version) : null;
                  const planV = ENGINE.versionNo(s.planned_version);
                  let tagHtml = `<span class="tag tag-MANUAL_REVIEW">待核实</span>`;
                  if (ver) {
                    if (!ver.approved_version) tagHtml = `<span class="tag tag-CONFLICT">订单尚无生效版本</span>`;
                    else if (planV === baseV) tagHtml = `<span class="tag tag-OK">与生效版本一致</span>`;
                    else if (planV < baseV) tagHtml = `<span class="tag tag-CONFLICT">仍在生产旧版本</span>`;
                    else tagHtml = `<span class="tag tag-CONFLICT">新版本尚未签发</span>`;
                  }
                  return `<tr>
                    <td class="code-font"><b>${esc(s.schedule_id)}</b></td>
                    <td>${esc(s.line_id)}</td>
                    <td class="code-font"><b>${esc(s.planned_version)}</b></td>
                    <td class="num">${fmtNum(s.qty)} 件</td>
                    <td>${tagHtml}</td>
                  </tr>`;
                }).join("") : `<tr><td colspan="5" style="color:var(--text-muted)">暂无车间排产记录</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><span class="card-title">产能与库存供需测算</span></div>
        <div class="card-body">
          ${progressHtml}
          <div class="table-scroll">
            <table class="clean-table">
              <thead><tr><th>版本</th><th>状态</th><th>要求交期</th><th>需求数量</th><th>可用常规产能</th><th>合格库存</th><th>合计供给</th><th>缺口数量</th><th>待批加班</th></tr></thead>
              <tbody>
                ${scs.length ? scs.map((sc) => `
                  <tr>
                    <td class="code-font"><b>${esc(sc.version)}</b></td>
                    <td>${esc(VER_STATUS_TEXT[sc.status] || sc.status)}</td>
                    <td class="code-font">${esc(sc.due_date)}</td>
                    <td class="num"><b>${fmtNum(sc.qty)}</b> 件</td>
                    <td class="num">${fmtNum(cap.confirmed_capacity)} 件</td>
                    <td class="num">${fmtNum(cap.usable_inventory)} 件</td>
                    <td class="num">${sc.supply !== undefined ? fmtNum(sc.supply) + " 件" : "—"}</td>
                    <td class="num" style="font-weight:700;color:${sc.gap > 0 ? "var(--err-color)" : "var(--ok-color)"}">${sc.gap !== null ? fmtNum(sc.gap) + " 件" : "待补充"}</td>
                    <td class="num">${fmtNum(cap.pending_overtime || 0)} 件</td>
                  </tr>`).join("") : `<tr><td colspan="9" style="color:var(--text-muted)">请先补充产线产能数据</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><span class="card-title">关联库存批次与质检状态</span></div>
        <div class="card-body">
          <div class="table-scroll">
            <table class="clean-table">
              <thead><tr><th>批次号</th><th>物料编码</th><th>在库数量</th><th>质检状态</th><th>质检确认</th><th>可计入供给数量</th></tr></thead>
              <tbody>
                ${wmsRows.length ? wmsRows.map((w) => {
                  const qList = qmsRows.filter((q) => q.batch_id === w.batch_id).sort((a, b) => (a.record_version - b.record_version));
                  const q = qList.length ? qList[qList.length - 1] : null;
                  const blocked = Object.prototype.hasOwnProperty.call(rr.blocked_qty_by_batch || {}, w.batch_id);
                  const usableQty = blocked ? 0 : w.available_qty;
                  let qBadge = `<span class="tag tag-OK">检验合格</span>`;
                  if (!q) qBadge = `<span class="tag tag-MANUAL_REVIEW">缺少质检记录</span>`;
                  else if (q.hold_status === "held") qBadge = `<span class="tag tag-HARD_STOP">质量冻结</span>`;
                  else if (q.hold_status === "rework_pending_inspection") qBadge = `<span class="tag tag-HARD_STOP">返工待复检</span>`;
                  else if (!q.signed_by) qBadge = `<span class="tag tag-HARD_STOP">放行未填写确认人</span>`;

                  return `<tr>
                    <td class="code-font"><b>${esc(w.batch_id)}</b></td>
                    <td class="code-font">${esc(w.sku || "—")}</td>
                    <td class="num">${fmtNum(w.available_qty)} 件</td>
                    <td>${qBadge}</td>
                    <td>${q && q.signed_by ? esc(q.signed_by) : "—"}</td>
                    <td class="num" style="font-weight:700;color:${blocked ? "var(--err-color)" : "var(--ok-color)"}">${fmtNum(usableQty)} 件</td>
                  </tr>`;
                }).join("") : `<tr><td colspan="6" style="color:var(--text-muted)">暂无关联库存批次记录</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  /* ---- 子页 2：待办与沟通草稿 ---- */
  function renderTabDrafts(ev) {
    const { orderId, rr, meta } = ev;
    const pendings = rr.pending || [];
    const hasPendingOrStop = pendings.length > 0 || ["HARD_STOP", "CONFLICT", "MANUAL_REVIEW"].includes(rr.overall_status);
    const replyText = buildDefaultReply(orderId, rr, meta);
    const replyTip = checkDraftRisk(replyText, hasPendingOrStop);

    return `
      <div class="card">
        <div class="card-header">
          <span class="card-title">客户沟通参考回复</span>
          <div style="display:flex;gap:8px">
            ${rr.overall_status !== "MANUAL_REVIEW" ? `<button class="btn btn-sm" id="btnSmartDrafts" onclick="App.runSmartAnalysis()">智能重新拟稿</button>` : ""}
            <button class="btn btn-sm btn-primary" onclick="App.copyCustomerReply()">复制回复内容</button>
          </div>
        </div>
        <div class="card-body">
          <textarea class="textarea" rows="3" oninput="App.onReplyInput(this.value)">${esc(replyText)}</textarea>
          <div id="replyRiskBox">${replyTip ? `<div class="soft-tip">${esc(replyTip)}</div>` : ""}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <span class="card-title">内部待确认事项 (${pendings.length})</span>
          ${pendings.length ? `<button class="btn btn-sm btn-primary" onclick="App.copyAllDrafts()">一键复制全部待办</button>` : ""}
        </div>
        <div class="card-body">
          ${pendings.length ? pendings.map((p) => {
            const txt = buildDefaultDraftText(orderId, p, rr);
            const tip = checkDraftRisk(txt, true);
            return `
              <div class="draft-item">
                <div class="draft-item-head">
                  <div>
                    <b>${esc(p.item)}</b>
                    <span style="color:var(--text-muted);font-size:12.5px;margin-left:8px">对接部门：${esc(p.owner)}</span>
                  </div>
                  <button class="btn btn-sm" onclick="App.copySingleDraft('${esc(p.id)}')">复制</button>
                </div>
                <textarea class="textarea" rows="2" oninput="App.onDraftInput('${esc(p.id)}', this.value)">${esc(txt)}</textarea>
                <div id="draftRisk-${esc(p.id)}">${tip ? `<div class="soft-tip">${esc(tip)}</div>` : ""}</div>
              </div>
            `;
          }).join("") : `<div style="color:var(--ok-color);font-size:13.5px">当前订单各项排产与物料均已对齐，无待确认阻塞项。</div>`}
        </div>
      </div>
    `;
  }

  function onReplyInput(val) {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    state.editedReplies[ev.orderId] = val;
    const hasPending = (ev.rr.pending || []).length > 0 || ev.rr.overall_status !== "OK";
    const tip = checkDraftRisk(val, hasPending);
    const box = document.getElementById("replyRiskBox");
    if (box) box.innerHTML = tip ? `<div class="soft-tip">${esc(tip)}</div>` : "";
  }

  function onDraftInput(pid, val) {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    state.editedDrafts[`${ev.orderId}:${pid}`] = val;
    const tip = checkDraftRisk(val, true);
    const box = document.getElementById(`draftRisk-${pid}`);
    if (box) box.innerHTML = tip ? `<div class="soft-tip">${esc(tip)}</div>` : "";
  }

  function copyToClipboard(text, msg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast(msg)).catch(() => fallbackCopy(text, msg));
    } else {
      fallbackCopy(text, msg);
    }
  }

  function fallbackCopy(text, msg) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    toast(msg);
  }

  function copyCustomerReply() {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    const txt = buildDefaultReply(ev.orderId, ev.rr, ev.meta);
    const hasPending = (ev.rr.pending || []).length > 0 || ev.rr.overall_status !== "OK";
    const tip = checkDraftRisk(txt, hasPending);
    if (tip) { toast(tip, 4200); return; }
    copyToClipboard(txt, "已复制客户沟通回复");
  }

  function copySingleDraft(pid) {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    const p = (ev.rr.pending || []).find((x) => x.id === pid);
    if (!p) return;
    const txt = buildDefaultDraftText(ev.orderId, p, ev.rr);
    const tip = checkDraftRisk(txt, true);
    if (tip) { toast(tip, 4200); return; }
    copyToClipboard(`【${p.owner}】${txt}`, "已复制沟通草稿");
  }

  function copyAllDrafts() {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    const pendings = ev.rr.pending || [];
    for (const p of pendings) {
      const tip = checkDraftRisk(buildDefaultDraftText(ev.orderId, p, ev.rr), true);
      if (tip) { toast(tip, 4200); return; }
    }
    const text = pendings.map((p, i) => `${i + 1}. 【${p.owner}】${buildDefaultDraftText(ev.orderId, p, ev.rr)}`).join("\n");
    copyToClipboard(`订单 ${ev.orderId} 待确认事项：\n${text}`, "已复制全部待办事项");
  }

  /* ---- 子页 3：智能问答（真实大模型调用 + 防幻觉 + 调用记录折叠面板） ---- */
  function renderTabQa(ev) {
    const list = state.qaHistory[ev.orderId] || [];
    const totalOrders = state.evaluations.size;
    return `
      <div class="card">
        <div class="card-header">
          <span class="card-title">订单业务问答助手</span>
          <span style="font-size:12.5px;color:var(--text-muted)">${state.qaScope === "all" ? `跨订单汇总（共 ${totalOrders} 单）` : `依据：${esc(ev.orderId)} · R${team.versions[ev.orderId]||0}`} · 支持多轮追问</span>
        </div>
        <div class="card-body">
          <div class="qa-scope-bar">
            <div class="qa-scope-pills" role="group" aria-label="问答范围">
              <button class="qa-scope-pill ${state.qaScope === "single" ? "active" : ""}" onclick="App.setQaScope('single')">仅当前订单</button>
              <button class="qa-scope-pill ${state.qaScope === "all" ? "active" : ""}" onclick="App.setQaScope('all')">汇总全部订单 (${totalOrders})</button>
            </div>
            ${list.length ? `<button class="btn btn-sm" onclick="App.clearQaHistory()">清空本单对话</button>` : ""}
          </div>
          <div class="quick-chips">
            <button class="chip-btn" onclick="App.fillQuestion('当前订单如果按新版本交货，产能和库存还差多少件？加班能算进去吗？')">按新版本交货还差多少件？</button>
            <button class="chip-btn" onclick="App.fillQuestion('这笔订单目前有哪些事项需要其他部门确认？')">有哪些事项待部门确认？</button>
            <button class="chip-btn" onclick="App.fillQuestion('如果客户现在催问交期，应该怎么回复比较稳妥？')">客户催问交期怎么回复？</button>
            ${state.qaScope === "all"
              ? `<button class="chip-btn" onclick="App.fillQuestion('目前所有订单中，哪几笔缺口最大、需要最优先处理？')">所有订单哪笔最紧急？</button>`
              : `<button class="chip-btn" onclick="App.fillQuestion('这笔订单的物流运费单价和承运快递公司是什么？')">查询未收录信息（运费/承运商）</button>`}
          </div>

          <div class="qa-history" id="qaHistoryBox">
            ${list.length ? list.map((item, idx) => `
              <div class="qa-turn">
                <div class="qa-q">问：${esc(item.q)}</div>
                <div class="qa-a">${esc(item.a)}</div>
                <div class="qa-turn-actions">
                  <span style="font-size:11.5px;color:var(--text-light)">${esc(item.time)} · ${esc(item.model || "智能助手")} · 耗时 ${esc(item.ms)} ms</span>
                  <div style="display:flex;gap:6px">
                    <button class="btn btn-sm" onclick="App.copyQaAnswer(${idx})">复制</button>
                    <button class="btn btn-sm" onclick="App.adoptQaAsReply(${idx})">设为客户回复</button>
                  </div>
                </div>
              </div>
            `).join("") : `<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:13px;background:var(--bg-subtle);border-radius:var(--radius-md)">输入问题或点击上方快捷提问，助手将结合当前订单排产、产能与库存数据为您解答，并支持多轮追问。</div>`}
          </div>

          <div style="display:flex;gap:8px">
            <input type="text" class="input" id="qaInput" placeholder="输入关于当前订单版本、产能缺口、库存批次或跨单汇总的问题…" onkeydown="if(event.key==='Enter')App.submitQuestion()">
            <button class="btn btn-primary" id="btnAskQa" onclick="App.submitQuestion()">发送提问</button>
          </div>
          <div id="qaErrorTip" style="margin-top:8px"></div>
          ${renderCallLogDrawer()}
        </div>
      </div>
    `;
  }
  function setQaScope(scope) {
    state.qaScope = scope === "all" ? "all" : "single";
    renderOrdersPage();
  }
  function clearQaHistory() {
    if (!state.selectedOrder) return;
    state.qaHistory[state.selectedOrder] = [];
    renderOrdersPage();
    toast("已清空当前订单对话记录");
  }
  function copyQaAnswer(idx) {
    const item = (state.qaHistory[state.selectedOrder] || [])[idx];
    if (item) copyToClipboard(item.a, "已复制答复内容");
  }
  function adoptQaAsReply(idx) {
    const ev = state.evaluations.get(state.selectedOrder);
    const item = (state.qaHistory[state.selectedOrder] || [])[idx];
    if (!ev || !item) return;
    const hasPending = (ev.rr.pending || []).length > 0 || ev.rr.overall_status !== "OK";
    const tip = checkDraftRisk(item.a, hasPending);
    if (tip) { toast(tip, 4200); return; }
    state.editedReplies[ev.orderId] = item.a;
    state.subtab = "drafts";
    renderOrdersPage();
    toast("已将答复填入客户沟通回复草稿");
  }

  function fillQuestion(q) {
    const inp = document.getElementById("qaInput");
    if (inp) {
      inp.value = q;
      inp.focus();
    }
  }

  async function callClientDirectLlm(systemPrompt, userPrompt, purpose) {
    const t0 = performance.now();
    const started = new Date().toISOString();
    const resp = await fetch(state.clientApi.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + state.clientApi.key },
      body: JSON.stringify({
        model: state.clientApi.model,
        messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userPrompt }],
        temperature: 0.2,
      }),
    });
    if (!resp.ok) throw new Error(`接口返回状态 ${resp.status}`);
    const data = await resp.json();
    const text = (data.choices?.[0]?.message?.content || "").trim();
    const ms = Math.round(performance.now() - t0);
    const callRec = { started_at: started, purpose, model: state.clientApi.model, duration_ms: ms, ok: true };
    state.callLogs.unshift(callRec);
    return { text, call: callRec };
  }

  function orderRows(t,id){
    const data={};
    for(const k of ['erp','wms','mes'])data[k]=t[k].filter(r=>r?.order_id===id);
    data.cap=t.cap.filter(r=>data.mes.some(m=>m.line_id===r?.line_id));
    data.qms=t.qms.filter(r=>data.wms.some(m=>m.batch_id===r?.batch_id));
    return [data];
  }
  async function runSmartAnalysis() {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    const btn1 = document.getElementById("btnSmartAnalyze");
    const btn2 = document.getElementById("btnSmartDrafts");
    [btn1, btn2].forEach((b) => { if (b) { b.disabled = true; b.innerHTML = '<span class="spinner"></span> 正在生成…'; } });

    try {
      const norm = normalizeTablesForEngine();
      const [only]=orderRows(norm.tables,ev.orderId);
      norm.tables=only;
      if (state.backendHealth.online && (team.enabled || sample || confirm("将当前订单及相关台账发送至在线模型？请先脱敏。取消使用本地规则。"))) {
        const resp = await fetch(`${state.apiBase}/api/workspace/analyze`, {
          method: "POST",signal:AbortSignal.timeout(45000),
          headers: { "Content-Type": "application/json","X-OC":"1" },
          body: JSON.stringify({ order_id: ev.orderId, order_meta: ev.meta, tables: norm.tables, errors: norm.errors }),
        });
        const j = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(j.detail || `请求失败 (${resp.status})`);
        if(state.evaluations.get(ev.orderId)!==ev)return;
        if (j.summary) state.llmSummaries[ev.orderId] = j.summary;
        if (j.customer_reply) state.editedReplies[ev.orderId] = j.customer_reply;
        if (Array.isArray(j.drafts)) {
          for (const d of j.drafts) {
            if (d.pending_id && d.text) state.editedDrafts[`${ev.orderId}:${d.pending_id}`] = d.text;
          }
        }
        if (Array.isArray(j.calls)) {
          for (const c of j.calls) state.callLogs.unshift(c);
        }
        toast(j.llm_used ? `已通过 ${j.model} 生成最新解读与沟通草稿` : (j.gateway_warning || "已更新标准解读与草稿"));
      } else if (state.clientApi.key) {
        const sys = "你是企业订单协同专员。根据给定的订单核算JSON，输出简洁自然的 JSON：{\"summary\":\"...\",\"customer_reply\":\"...\",\"drafts\":[{\"pending_id\":\"P1\",\"text\":\"...\"}]}。严禁编造数字，有待确认项时不得承诺按期交货。";
        const usr = `订单 ${ev.orderId} 核对结果：${JSON.stringify(ev.rr)}`;
        const { text } = await callClientDirectLlm(sys, usr, "智能解读与沟通拟稿");
        const sIdx = text.indexOf("{"), eIdx = text.lastIndexOf("}");
        if (sIdx >= 0 && eIdx > sIdx) {
          const parsed = JSON.parse(text.slice(sIdx, eIdx + 1));
          const fbSum = buildCleanSummary(ev.orderId, ev.rr);
          const fbRep = buildDefaultReply(ev.orderId, ev.rr, ev.meta);
          if (parsed.summary) state.llmSummaries[ev.orderId] = guardClientLlmText(parsed.summary, ev, fbSum);
          if (parsed.customer_reply) state.editedReplies[ev.orderId] = guardClientLlmText(parsed.customer_reply, ev, fbRep);
          if (Array.isArray(parsed.drafts)) {
            parsed.drafts.forEach((d) => {
              const p = (ev.rr.pending || []).find((x) => x.id === d.pending_id);
              if (p && d.text) state.editedDrafts[`${ev.orderId}:${d.pending_id}`] = guardClientLlmText(d.text, ev, buildDefaultDraftText(ev.orderId, p, ev.rr));
            });
          }
        }
        toast("已生成智能解读与沟通草稿");
      } else {
        toast("AI 暂不可用，已保留规则核算和标准沟通稿，请打开沟通草稿查看");
      }
    } catch (err) {
      state.backendHealth.online=false;
      byId("serviceBadge").textContent="在线服务暂不可用 · 重试";
      toast("在线生成失败，仍可使用标准沟通草稿",4500);
    } finally {
      renderOrdersPage();
    }
  }

  async function readAnswer(resp,ev) {
    if(!team.stream||!resp.ok)return resp.json().catch(()=>({}));
    let answer='',tail='',done,stage='';
    const stream=resp.body.pipeThrough(new TextDecoderStream()).getReader();
    const preview=document.createElement('div');
    preview.className='qa-stage-box';
    preview.innerHTML='<span class="spinner"></span> 正在连接智能服务…';
    byId('qaHistoryBox')?.append(preview);
    try {
      while(true){
        const chunk=await stream.read();
        if(chunk.done)break;
        const lines=(tail+chunk.value).split('\n');
        tail=lines.pop();
        for(const line of lines){
          if(!line.trim())continue;
          const event=JSON.parse(line);
          if(event.error)throw Error(event.error);
          if(event.stage)stage=event.stage;
          if(event.part)answer+=event.part;
          if(event.done)done=event.done;
        }
        if(state.evaluations.get(ev.orderId)===ev){
          if(answer){preview.className='qa-turn';preview.textContent=answer;}
          else if(stage){preview.innerHTML=`<span class="spinner"></span> ${esc(stage)}`;}
        }
      }
      if(!done||!answer)throw Error('回答未完整接收');
      return {...done,answer};
    } finally {preview.remove();}
  }

  async function submitQuestion() {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    const inp = document.getElementById("qaInput");
    const errBox = document.getElementById("qaErrorTip");
    const btn = document.getElementById("btnAskQa");
    const raw = (inp?.value || "").trim();

    if (!raw) {
      if (errBox) errBox.innerHTML = `<div class="soft-tip">请输入需要咨询的问题</div>`;
      return;
    }
    if (raw.length > 1000) {
      if (errBox) errBox.innerHTML = `<div class="soft-tip">输入内容过长（最多 1000 字，当前 ${raw.length} 字），请精简后再提交</div>`;
      return;
    }
    if (!/[\u4e00-\u9fffA-Za-z0-9]/.test(raw)) {
      if (errBox) errBox.innerHTML = `<div class="soft-tip">未能识别有效文字，请输入与订单版本、排产产能或库存批次相关的具体问题</div>`;
      return;
    }
    if (errBox) errBox.innerHTML = "";

    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> 思考中…'; }

    try {
      const norm = normalizeTablesForEngine();
      if (state.qaScope !== "all") {
        const [only] = orderRows(norm.tables, ev.orderId);
        norm.tables = only;
      }
      const recentHistory = (state.qaHistory[ev.orderId] || []).slice(-5).map((h) => ({ q: h.q, a: h.a }));
      let answer = "", modelName = "", duration = 0;

      if (state.backendHealth.online && (team.enabled || sample || confirm("将当前订单及相关台账发送至在线模型？请先脱敏。取消使用本地规则。"))) {
        const resp = await fetch(`${state.apiBase}/api/workspace/${team.stream?"ask-stream":"ask"}`, {
          method: "POST",signal:AbortSignal.timeout(45000),
          headers: { "Content-Type": "application/json","X-OC":"1" },
          body: JSON.stringify({ question: raw, order_id: ev.orderId, order_meta: ev.meta, tables: norm.tables, errors: norm.errors, history: recentHistory, scope: state.qaScope }),
        });
        const j = await readAnswer(resp,ev);
        if (!resp.ok) throw new Error(j.detail || `请求失败 (${resp.status})`);
        answer = j.answer;if(!answer)throw Error("未收到回答");
        if (j.call) {
          modelName = j.call.model;
          duration = j.call.duration_ms;
          state.callLogs.unshift(j.call);
        }
      } else if (state.clientApi.key) {
        const sys = "你是企业订单变更核对助手。只根据给定订单与台账数据作答；若用户问及数据中不存在的内容（如运费、价格、天气或未录入订单），必须明确回答“当前录入的订单与台账数据中未包含该信息，无法给出结论”，严禁猜测编造。";
        const histTxt = recentHistory.length ? "\n近期对话：\n" + recentHistory.map((h) => `问：${h.q}\n答：${h.a}`).join("\n") : "";
        const usr = `当前订单：${ev.orderId}\n核对数据：${JSON.stringify(ev.rr)}${histTxt}\n用户提问：${raw}`;
        const res = await callClientDirectLlm(sys, usr, "订单业务问答");
        answer = guardClientLlmText(res.text, ev, buildCleanSummary(ev.orderId, ev.rr) + " 交期与放行决定须以内部正式会签为准。");
        modelName = res.call.model;
        duration = res.call.duration_ms;
      } else {
        modelName="本地规则 · 非模型回答";
        if (state.qaScope === "all" && /所有|全部|哪个|哪笔|汇总|最大|紧急|排名/.test(raw)) {
          const ranked = Array.from(state.evaluations.values()).map((x) => {
            const scs = x.rr.capacity_check?.scenarios || [];
            const g = scs.length ? (scs[scs.length - 1].gap || 0) : 0;
            return { id: x.orderId, st: STATUS_TEXT[x.rr.overall_status] || x.rr.overall_status, g, p: (x.rr.pending || []).length };
          }).sort((a, b) => b.g - a.g || b.p - a.p);
          answer = `【全库汇总】共 ${ranked.length} 笔订单，按缺口与待办优先级排序：` + ranked.map((r) => `${r.id}（${r.st}，缺口 ${fmtNum(r.g)} 件，待办 ${r.p} 项）`).join("；") + "。";
        } else {
          answer=/运费|价格|承运|行情/.test(raw)?"台账未收录该信息，无法给出结论。":/客户|催问/.test(raw)?buildDefaultReply(ev.orderId,ev.rr,ev.meta):
            /待办|确认事项|部门/.test(raw)?(ev.rr.pending||[]).map(p=>p.item).join("；")||"暂无待办":
            /产能|缺口|库存|加班|版本/.test(raw)?buildCleanSummary(ev.orderId,ev.rr)+" 待批加班不计入已确认产能。":"本地规则只支持产能、版本、待办、回复及跨单汇总查询。";
        }
      }

      if(state.evaluations.get(ev.orderId)!==ev)return;
      if (!state.qaHistory[ev.orderId]) state.qaHistory[ev.orderId] = [];
      state.qaHistory[ev.orderId].push({
        q: raw,
        a: answer,
        time: nowStr(),
        model: modelName,
        ms: duration,
      });
      renderOrdersPage();
    } catch (err) {
      if(state.backendHealth.online&&!state.clientApi.key&&state.evaluations.get(ev.orderId)===ev){
        state.backendHealth.online=false;
        byId("serviceBadge").textContent="本地规则问答 · 重试";
        return submitQuestion();
      }
      if (btn) { btn.disabled = false; btn.textContent = "发送提问"; }
      const box = document.getElementById("qaErrorTip");
      if (box) box.innerHTML = `<div class="soft-tip">${esc(err.message)}</div>`;
    }
  }

  /* ---- 子页 4：人工确认 ---- */
  function renderTabConfirm(ev) {
    const { orderId, rr, meta } = ev;
    const isIncomplete = ["MANUAL_REVIEW","HARD_STOP"].includes(rr.overall_status);
    const hasPending = (rr.pending || []).length > 0 || rr.overall_status !== "OK";
    const risks = [];
    const rTip = checkDraftRisk(buildDefaultReply(orderId, rr, meta), hasPending);
    if (rTip) risks.push(`客户回复草稿：${rTip}`);
    for (const p of rr.pending || []) {
      const dTip = checkDraftRisk(buildDefaultDraftText(orderId, p, rr), true);
      if (dTip) risks.push(`待办事项（${p.item}）：${dTip}`);
    }

    const rec = getLatestRecord(orderId);

    return `
      <div class="card">
        <div class="card-header">
          <span class="card-title">人工审核确认</span>
          ${rec ? `<span class="mini-tag ${rec.decision === "approve" ? "mt-done" : "mt-back"}">最近状态：${rec.decision === "approve" ? "已确认通过" : "已退回修改"}（${esc(rec.confirmed_at)}）</span>` : ""}
        </div>
        <div class="card-body">
          ${isIncomplete ? `<div class="notice-bar nb-info"><span>当前订单关联的排产或库存质检信息尚未录齐，请先补充数据后再确认通过。</span></div>` : ""}
          ${timeline(orderId)}${risks.length ? `<div class="notice-bar nb-warn"><span>${risks.map(esc).join("；")}</span></div>` : ""}

          <div class="form-2col" style="margin-bottom:14px">
            <div class="field">
              <label>确认人姓名 *</label>
              <input type="text" class="input" id="cfmUser" ${team.enabled&&!sample?"readonly":""} value="${esc(sample?"演示人员":team.enabled?team.actor:state.settings.defaultUser || "")}" placeholder="请输入您的姓名">
            </div>
            <div class="field">
              <label>所属部门 / 岗位</label>
              <input type="text" class="input" id="cfmDept" ${team.enabled||sample?"readonly":""} value="${esc(sample?(['销售','计划','质检'][historyFor(orderId).length]||'已完成'):team.enabled?team.dept:"")}" placeholder="例如：生产计划部 / 销售部">
            </div>
            <div class="field" style="grid-column: 1 / -1">
              <label>确认意见 / 备注说明</label>
              <input type="text" class="input" id="cfmNote" placeholder="选填，例如：已与车间核实排产，按待办清单推进会签">
            </div>
          </div>

          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <button class="btn btn-ok" ${isIncomplete || risks.length ? "disabled" : ""} onclick="App.submitConfirm('approve')">${sample?"模拟当前部门签字":team.enabled?"提交本部门会签":"本机确认"}</button>
            <button class="btn btn-danger-outline" onclick="App.submitConfirm('reject')">退回修改</button>
          </div>
        </div>
      </div>
    `;
  }

  async function submitConfirm(decision) {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    const reviewer = (document.getElementById("cfmUser")?.value || "").trim();
    const dept = (document.getElementById("cfmDept")?.value || "").trim() || "业务部门";
    const note = (document.getElementById("cfmNote")?.value || "").trim();

    if (!reviewer) {
      toast("请填写确认人姓名");
      return;
    }
    if (decision === "approve" && ev.rr.overall_status === "MANUAL_REVIEW") {
      toast("当前订单信息尚不完整，请补充后再确认通过");
      return;
    }

    const payload = {
      order_id: ev.orderId,
      customer: ev.meta.customer,
      product: ev.meta.product,
      overall_status: ev.rr.overall_status,
      reviewer,
      dept,
      decision,
      note,
      confirmed_at: nowStr(),
    };

    if(team.busy)return;
    if(decision==='approve'&&document.querySelector('[onclick*="submitConfirm"][disabled]'))return toast("请先处理核对提示");
    if(decision==='reject'&&!note)return toast('请填写退回原因');
    if(decision==='approve'&&ev.rr.overall_status==='HARD_STOP')return toast('请先处理冻结批次');
    team.busy=true;
    try{
      let record={...payload,version:team.versions[ev.orderId]||0,rev:team.rev,final:true};
      if(sample){
        if(getLatestRecord(ev.orderId))return toast('当前版本已处理，请修改台账后再提交');
        record.final=decision==='reject'||historyFor(ev.orderId).length===2;
      }
      if(team.enabled&&!sample){
        record=await request('team/confirm',record);
        if(record.order_id!==ev.orderId||record.version!==team.versions[ev.orderId])throw Error('未收到匹配回执');
      }
      state.records.unshift(record);
      if(!team.enabled||sample)localSave();
      confirmedCopy=snapshot();recompute();
      toast(sample?'仅在沙盒中模拟确认':!team.enabled?'已在本机记录，未上传':decision==='reject'?'已退回':record.final?'服务器已归档':'本部门已签，等待下一部门');
    }catch(e){restore(JSON.parse(confirmedCopy));recompute();message('未确认归档 · '+e.message);toast(e.message);}
    finally{team.busy=false;}
  }

  async function deleteOrder(oid) {
    if(!beforeWrite())return;
    if(!confirm("确认删除？请先导出所需数据。"))return;
    for (const k of ["erp", "mes", "wms"]) {
      state.tables[k] = (state.tables[k] || []).filter((r) => !r || r.order_id !== oid);
    }
    delete state.orderMeta[oid];
    if(!await saveTables())return;
    recompute();
    toast(`已移除订单 ${oid}`);
  }

  /* ---------------- 页面 2：数据台账与 CSV 导入导出 ---------------- */
  function renderLedgerPage() {
    for (const k of Object.keys(TABLE_DEFS)) {
      const cntEl = document.getElementById(`cnt-${k}`);
      if (cntEl) cntEl.textContent = String((state.tables[k] || []).length);
    }
    document.querySelectorAll("#ledgerTabBar .tab-link").forEach((b) => {
      b.classList.toggle("active", b.dataset.tbl === state.activeTable);
    });

    const noticeBox = document.getElementById("importNoticeBox");
    if (state.importErrors.length) {
      noticeBox.innerHTML = `
        <div class="notice-bar nb-err" style="margin-bottom:0">
          <span>表格导入格式提示：${state.importErrors.map(esc).join("；")}</span>
          <button class="btn btn-sm" onclick="App.clearImportErrors()">清除异常行</button>
        </div>`;
    } else {
      noticeBox.innerHTML = "";
    }

    const def = TABLE_DEFS[state.activeTable];
    document.getElementById("ledgerTableHint").textContent = `${def.title}：${def.hint}`;
    const allRows = state.tables[state.activeTable] || [];
    const lq = (document.getElementById("ledgerSearch")?.value || "").trim().toLowerCase();
    const rows = allRows.map((r, idx) => ({ r, idx })).filter(({ r }) => {
      if (!lq) return true;
      if (!r) return "格式有误".includes(lq);
      return def.cols.some((c) => {
        const v = r[c.key] ?? "";
        const disp = c.enumLabels ? (c.enumLabels[v] || v) : v;
        return `${v} ${disp}`.toLowerCase().includes(lq);
      });
    });

    document.getElementById("ledgerTableWrap").innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th>序号</th>
            ${def.cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${rows.length ? rows.map(({ r, idx }) => {
            if (!r) {
              return `<tr style="background:#fef2f2"><td>${idx + 1}</td><td colspan="${def.cols.length}" style="color:var(--err-color)">格式有误的记录行</td><td><button class="btn btn-sm btn-danger-outline" onclick="App.removeRow(${idx})">删除</button></td></tr>`;
            }
            return `<tr>
              <td style="color:var(--text-muted)">${idx + 1}</td>
              ${def.cols.map((c) => {
                const v = r[c.key] ?? "";
                const disp = c.enumLabels ? (c.enumLabels[v] || v) : v;
                return `<td>${esc(disp)}</td>`;
              }).join("")}
              <td style="white-space:nowrap">
                <button class="btn btn-sm" onclick="App.openRowModal(${idx})">编辑</button>
                <button class="btn btn-sm btn-danger-outline" onclick="App.removeRow(${idx})">删除</button>
              </td>
            </tr>`;
          }).join("") : `<tr><td colspan="${def.cols.length + 2}" style="text-align:center;padding:24px;color:var(--text-muted)">暂无数据，可点击右上角“+ 添加记录”或上方导入 CSV 表格</td></tr>`}
        </tbody>
      </table>
    `;
  }

  function switchTable(key) {
    state.activeTable = key;
    renderLedgerPage();
  }

  async function clearImportErrors() {
    if(!beforeWrite())return;
    for (const k of Object.keys(state.tables)) {
      state.tables[k] = (state.tables[k] || []).filter(Boolean);
    }
    state.importErrors = [];
    if(!await saveTables())return;
    recompute();
    toast("已清理格式有误的记录行");
  }

  async function removeRow(idx) {
    if(!beforeWrite())return;
    if(!confirm("确认删除？请先导出所需数据。"))return;
    state.tables[state.activeTable].splice(idx, 1);
    if(!await saveTables())return;
    recompute();
  }

  function openRowModal(idx) {
    state.editingRowIdx = idx;
    const def = TABLE_DEFS[state.activeTable];
    const row = idx >= 0 ? (state.tables[state.activeTable][idx] || {}) : {};
    document.getElementById("rowModalTitle").textContent = `${idx >= 0 ? "编辑" : "添加"} — ${def.title}`;
    document.getElementById("rowModalBody").innerHTML = `
      <div class="form-2col">
        ${def.cols.map((c) => {
          const val = row[c.key] ?? "";
          if (c.enum) {
            return `<div class="field">
              <label>${esc(c.label)}${c.req ? " *" : ""}</label>
              <select class="select" id="rm_${c.key}">
                ${c.enum.map((opt) => `<option value="${esc(opt)}" ${val === opt ? "selected" : ""}>${esc((c.enumLabels && c.enumLabels[opt]) || opt)}</option>`).join("")}
              </select>
            </div>`;
          }
          return `<div class="field">
            <label>${esc(c.label)}${c.req ? " *" : ""}</label>
            <input type="${c.type === "int" ? "number" : "text"}" class="input" id="rm_${c.key}" value="${esc(val)}">
          </div>`;
        }).join("")}
      </div>
    `;
    document.getElementById("rowModal").classList.add("open");
  }

  function closeRowModal() {
    document.getElementById("rowModal").classList.remove("open");
    state.editingRowIdx = null;
  }

  async function saveRowModal() {
    if(!beforeWrite())return;
    const def = TABLE_DEFS[state.activeTable];
    const obj = state.editingRowIdx >= 0 ? { ...(state.tables[state.activeTable][state.editingRowIdx] || {}) } : {};

    for (const c of def.cols) {
      const raw = (document.getElementById(`rm_${c.key}`)?.value || "").trim();
      if (c.req && raw === "") {
        toast(`请填写“${c.label}”`);
        return;
      }
      if (c.type === "int") {
        if (!/^\d+$/.test(raw)) {
          toast(`“${c.label}”需填写非负整数`);
          return;
        }
        obj[c.key] = parseInt(raw, 10);
      } else {
        obj[c.key] = raw;
      }
    }

    if (state.editingRowIdx >= 0) state.tables[state.activeTable][state.editingRowIdx] = obj;
    else state.tables[state.activeTable].push(obj);

    closeRowModal();
    if(!await saveTables())return;
    recompute();
    toast("数据已保存");
  }

  /* CSV 解析与编码识别 */
  function parseCsv(text) {
    const clean = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const rows = [];
    let row = [], cur = "", q = false;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (q) {
        if (ch === '"' && clean[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else {
        if (ch === '"') q = true;
        else if (ch === ",") { row.push(cur.trim()); cur = ""; }
        else if (ch === "\n") {
          row.push(cur.trim());
          if (row.some((x) => x !== "")) rows.push(row);
          row = []; cur = "";
        } else cur += ch;
      }
    }
    row.push(cur.trim());
    if (row.some((x) => x !== "")) rows.push(row);
    return rows;
  }

  async function readFileSmart(file) {
    const buf = await file.arrayBuffer();
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch (_) {
      try { return new TextDecoder("gb18030").decode(buf); }
      catch (e) { return new TextDecoder().decode(buf); }
    }
  }

  function matchTableByHeaders(filename, headers) {
    const h = new Set(headers.map((x) => x.toLowerCase()));
    if (h.has("change_version") || h.has("版本号")) return "erp";
    if (h.has("schedule_id") || h.has("planned_version") || h.has("排产单号")) return "mes";
    if (h.has("confirmed_capacity") || h.has("可用常规产能(件)")) return "cap";
    if (h.has("available_qty") || h.has("在库数量(件)")) return "wms";
    if (h.has("record_version") || h.has("质检结论")) return "qms";
    const fn = filename.toLowerCase();
    for (const k of ["erp", "mes", "cap", "wms", "qms"]) if (fn.includes(k)) return k;
    if (fn.includes("order")) return "erp";
    if (fn.includes("schedule")) return "mes";
    if (fn.includes("inventory")) return "wms";
    if (fn.includes("quality")) return "qms";
    return null;
  }

  async function handleFiles(files) {
    if (!files || !files.length) return;
    const errs = [];
    if(!beforeWrite())return;
    const prior=team.rev;
    const loadedNames = [], preview=[], staged={};
    byId('csvInput').value='';
    const keys={erp:['order_id','change_version'],mes:['order_id','schedule_id'],cap:['line_id','window_start','window_end'],wms:['order_id','batch_id','sku'],qms:['batch_id','record_version']};

    for (const f of files) {
      let mat;
      try{
        if(f.size>5000000)throw Error('文件过大，最多 5 MB');
        if(/\.xlsx$/i.test(f.name)){
          if(!team.enabled||sample)throw Error('本机模式请将 Excel 另存为 CSV');
          mat=await request('team/excel',f,true);
        }else mat=parseCsv(await readFileSmart(f));
      }catch(e){errs.push(f.name+' '+e.message);continue;}
      if (!mat.length) { errs.push(`${f.name} 内容为空`); continue; }

      const rawHeaders = mat[0];
      const tkey = matchTableByHeaders(f.name, rawHeaders);
      if (!tkey) { errs.push(`${f.name} 表头未能匹配，请对照模板列名`); continue; }

      const def = TABLE_DEFS[tkey];
      // 支持英文标准列名与中文列名双重映射
      const labelToKey = {};
      def.cols.forEach((c) => { labelToKey[c.key] = c.key; labelToKey[c.label] = c.key; });
      const mappedHeaders = rawHeaders.map((h) => labelToKey[h] || h);

      const missing = def.cols.filter((c) => c.req && !mappedHeaders.includes(c.key)).map((c) => c.label);
      if (missing.length) {
        errs.push(`${f.name} 缺少必填列：${missing.join("、")}`);
        continue;
      }

      if(staged[tkey]||new Set(mappedHeaders).size!==mappedHeaders.length||mat.length<2){errs.push(f.name+' 重复表、重复列或空表');continue;}
      const seen=new Set();
      const outRows = [];
      for (let i = 1; i < mat.length; i++) {
        const line = mat[i];
        const obj = {};
        let bad = false;
        mappedHeaders.forEach((k, idx) => { obj[k] = line[idx] ?? ""; });

        for (const c of def.cols) {
          let v = String(obj[c.key] ?? "").trim();
          if (c.enumLabels) {
            for (const [ek, elab] of Object.entries(c.enumLabels)) {
              if (v === elab) v = ek;
            }
          }
          if (c.req && v === "") {
            errs.push(`${def.title} 第 ${i} 行缺少“${c.label}”`);
            bad = true;
          } else if (c.type === "int") {
            if (!/^\d+$/.test(v)) {
              errs.push(`${def.title} 第 ${i} 行“${c.label}”不是有效整数（${v}）`);
              bad = true;
            } else {
              obj[c.key] = parseInt(v, 10);
            }
          } else if (c.enum && v && !c.enum.includes(v)) {
            errs.push(`${def.title} 第 ${i} 行“${c.label}”取值无法识别（${v}）`);
            bad = true;
          } else {
            obj[c.key] = v;
          }
        }
        const key=JSON.stringify(keys[tkey].map(k=>obj[k]));
        if(seen.has(key))errs.push(def.title+' 文件第 '+(i+1)+' 行业务主键重复');
        seen.add(key);
        outRows.push(bad ? null : obj);
      }

      staged[tkey]=outRows;
      preview.push(def.title+'：原 '+state.tables[tkey].length+' 行 → '+outRows.length+' 行\n'+mat.slice(1,3).map(row=>row.join(' · ').slice(0,110)).join('\n'));
      loadedNames.push(def.title);
    }
    if (errs.length) {
      byId("importPreviewBody").innerHTML = `
        <div class="import-err-list">
          <b>检测到 ${errs.length} 处格式或主键问题，整批未写入，请修正后重新导入：</b>
          <ul style="margin:6px 0 0 18px">${errs.slice(0, 20).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>
          ${errs.length > 20 ? `<div style="margin-top:6px">…另有 ${errs.length - 20} 条错误</div>` : ""}
        </div>`;
      byId("importModeSwitch").style.display = "none";
      byId("btnConfirmImport").style.display = "none";
      state.pendingImport = null;
      byId("importPreviewModal").classList.add("open");
      return;
    }
    if (!loadedNames.length || prior !== team.rev || !beforeWrite()) return toast("请重新导入");
    state.pendingImport = { staged, keys, loadedNames, prior };
    const blocksHtml = Object.entries(staged).map(([tk, outRows]) => {
      const def = TABLE_DEFS[tk];
      return `
        <div class="import-preview-block">
          <h4>${esc(def.title)}：原 ${state.tables[tk].length} 行 → 待导入 ${outRows.length} 行</h4>
          <div class="table-scroll">
            <table class="clean-table">
              <thead><tr>${def.cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>
              <tbody>
                ${outRows.slice(0, 4).map((r) => `<tr>${def.cols.map((c) => `<td>${esc(c.enumLabels ? (c.enumLabels[r[c.key]] || r[c.key]) : (r[c.key] ?? ""))}</td>`).join("")}</tr>`).join("")}
                ${outRows.length > 4 ? `<tr><td colspan="${def.cols.length}" style="color:var(--text-muted)">…共 ${outRows.length} 行</td></tr>` : ""}
              </tbody>
            </table>
          </div>
        </div>`;
    }).join("");
    byId("importPreviewBody").innerHTML = blocksHtml;
    byId("importModeSwitch").style.display = "flex";
    byId("btnConfirmImport").style.display = "";
    byId("importPreviewModal").classList.add("open");
  }

  function downloadFile(name, text, mime = "text/csv;charset=utf-8") {
    const bom = mime.startsWith("text/csv") ? "\uFEFF" : "";
    const blob = new Blob([bom + text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function csvCell(v) {
    const text=String(v??'');
    return /^[\s]*[=+@-]/.test(text)?"'"+text:text;
  }
  function buildCsvString(def, rows) {
    const head = def.cols.map((c) => c.key).join(",");
    const lines = rows.filter(Boolean).map((r) =>
      def.cols.map((c) => {
        const s = csvCell(r[c.key]);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      }).join(",")
    );
    return [head, ...lines].join("\r\n");
  }

  function downloadTemplates() {
    let d = 0;
    for (const [k, def] of Object.entries(TABLE_DEFS)) {
      setTimeout(() => downloadFile(def.filename, buildCsvString(def, (SAMPLE_PACKAGE.tables[k] || []).slice(0, 1))), d);
      d += 160;
    }
    toast("已下载 CSV 导入模板（可直接用 Excel 编辑后导入）");
  }

  function exportAllCsv() {
    let d = 0;
    for (const [k, def] of Object.entries(TABLE_DEFS)) {
      setTimeout(() => downloadFile(def.filename, buildCsvString(def, state.tables[k] || [])), d);
      d += 160;
    }
    toast("已导出当前台账 CSV 文件");
  }

  function closeImportPreview() {
    state.pendingImport = null;
    byId("importPreviewModal").classList.remove("open");
  }

  async function confirmImportPreview() {
    const ctx = state.pendingImport;
    if (!ctx) return closeImportPreview();
    if (ctx.prior !== team.rev || !beforeWrite()) { closeImportPreview(); return toast("台账已更新，请重新导入"); }
    const mode = document.querySelector('input[name="importMode"]:checked')?.value || "replace";
    for (const [tk, incoming] of Object.entries(ctx.staged)) {
      if (mode === "merge") {
        const keyCols = ctx.keys[tk] || [];
        const existing = (state.tables[tk] || []).slice();
        const indexMap = new Map();
        existing.forEach((row, i) => {
          if (row) indexMap.set(JSON.stringify(keyCols.map((k) => row[k])), i);
        });
        for (const row of incoming) {
          const k = JSON.stringify(keyCols.map((kc) => row[kc]));
          if (indexMap.has(k)) existing[indexMap.get(k)] = row;
          else existing.push(row);
        }
        state.tables[tk] = existing;
      } else {
        state.tables[tk] = incoming;
      }
    }
    state.importErrors = [];
    closeImportPreview();
    if (!await saveTables()) return;
    recompute();
    toast(`已${mode === "merge" ? "增量合并" : "替换"}导入：${ctx.loadedNames.join("、")}`);
  }

  function buildZipBlob(entries) {
    const enc = new TextEncoder();
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[i] = c >>> 0;
    }
    const crc32 = (bytes) => {
      let c = 0xffffffff;
      for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const locals = [], centrals = [];
    let offset = 0;
    for (const { name, content } of entries) {
      const nameBytes = enc.encode(name);
      const dataBytes = enc.encode("﻿" + content);
      const crc = crc32(dataBytes);
      const lh = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(lh);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, dataBytes.length, true);
      lv.setUint32(22, dataBytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      new Uint8Array(lh, 30).set(nameBytes);
      locals.push(new Uint8Array(lh), dataBytes);

      const ch = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(ch);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, dataBytes.length, true);
      cv.setUint32(24, dataBytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(ch, 46).set(nameBytes);
      centrals.push(new Uint8Array(ch));
      offset += 30 + nameBytes.length + dataBytes.length;
    }
    const cdSize = centrals.reduce((s, a) => s + a.length, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    return new Blob([...locals, ...centrals, new Uint8Array(eocd)], { type: "application/zip" });
  }

  function exportAllZip() {
    const entries = Object.entries(TABLE_DEFS).map(([k, def]) => ({
      name: def.filename,
      content: buildCsvString(def, state.tables[k] || []),
    }));
    const blob = buildZipBlob(entries);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `订单变更台账-${todayDateStr()}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("已打包下载全部 5 张台账 (.zip)");
  }

  async function loadSampleData(presetKey = "default") {
    if(!beforeWrite())return;
    const pkg = SAMPLE_PRESETS[presetKey] || SAMPLE_PACKAGE;
    state.tables = JSON.parse(JSON.stringify(pkg.tables));
    state.orderMeta = JSON.parse(JSON.stringify(pkg.meta));
    state.importErrors = [];
    const firstId = Object.keys(pkg.meta)[0] || null;
    state.selectedOrder = firstId;
    if(!await saveTables())return;
    recompute();
    go("orders");
    toast(`已载入示例场景（${Object.keys(pkg.meta).length} 笔订单）`);
  }

  async function clearAllData() {
    if(!beforeWrite())return;
    if(!confirm("确认删除？请先导出所需数据。"))return;
    state.tables = emptyTables();
    state.orderMeta = {};
    state.importErrors = [];
    state.selectedOrder = null;
    state.editedDrafts = {};
    state.editedReplies = {};
    state.llmSummaries = {};
    if(!await saveTables())return;
    recompute();
    toast("已清空全部订单与台账数据");
  }

  /* ---------------- 新建订单弹窗 ---------------- */
  function openNewOrderModal() {
    const dueEl = document.getElementById("fmDueDate");
    if (dueEl && !dueEl.value) {
      const nextWeek = new Date(Date.now() + 7 * 86400000);
      dueEl.value = nextWeek.toISOString().slice(0, 10);
    }
    const nextIdx = String(getOrderIds().length + 1).padStart(2, "0");
    const idEl = document.getElementById("fmOrderId");
    if (idEl && !idEl.value) {
      idEl.value = `SO-${todayDateStr().replace(/-/g, "")}-${nextIdx}`;
    }
    const usedScheds = new Set((state.tables.mes || []).map((r) => r?.schedule_id));
    const schedEl = document.getElementById("fmSchedId");
    if (schedEl && usedScheds.has(schedEl.value.trim())) schedEl.value = `P-${nextIdx}`;
    const usedBatches = new Set((state.tables.qms || []).map((r) => r?.batch_id));
    const batchEl = document.getElementById("fmBatchId");
    if (batchEl && usedBatches.has(batchEl.value.trim())) batchEl.value = `B-${nextIdx}`;
    document.getElementById("newOrderModal").classList.add("open");
  }

  function closeNewOrderModal() {
    document.getElementById("newOrderModal").classList.remove("open");
  }

  async function submitNewOrder() {
    if(!beforeWrite())return;
    const oid = document.getElementById("fmOrderId").value.trim();
    const customer = document.getElementById("fmCustomer").value.trim();
    const product = document.getElementById("fmProduct").value.trim();
    const sku = document.getElementById("fmSku").value.trim();
    const oldVer = document.getElementById("fmOldVer").value.trim();
    const oldQtyRaw = document.getElementById("fmOldQty").value.trim();
    const newVer = document.getElementById("fmNewVer").value.trim();
    const newQtyRaw = document.getElementById("fmNewQty").value.trim();
    const newStatus = document.getElementById("fmNewStatus").value;
    const dueDate = document.getElementById("fmDueDate").value;
    const schedId = document.getElementById("fmSchedId").value.trim();
    const lineId = document.getElementById("fmLineId").value.trim();
    const planVer = document.getElementById("fmPlanVer").value.trim();
    const capVal = parseInt(document.getElementById("fmCap").value, 10);
    const otVal = parseInt(document.getElementById("fmOvertime").value, 10);
    const batchId = document.getElementById("fmBatchId").value.trim();
    const stockVal = parseInt(document.getElementById("fmStockQty").value, 10);
    const qmsStatus = document.getElementById("fmQmsStatus").value;
    const qmsSigner = document.getElementById("fmQmsSigner").value.trim();

    if (!oid) { toast("请填写订单编号"); return; }
    if(getOrderIds().includes(oid))return toast('编号已存在，请在台账修改版本，避免覆盖');
    if (oid.length > 64) { toast("订单编号过长（不超过 64 个字符）"); return; }
    if (!newVer || !/^\d+$/.test(newQtyRaw) || parseInt(newQtyRaw, 10) <= 0) {
      toast("请填写有效的新变更版本号与大于 0 的整数申请数量");
      return;
    }
    if (!dueDate) { toast("请选择要求交货日期"); return; }

    const oldQty = /^\d+$/.test(oldQtyRaw) ? parseInt(oldQtyRaw, 10) : 0;
    const newQty = parseInt(newQtyRaw, 10);
    const ts = nowStr().replace(" ", "T");

    state.tables.erp = (state.tables.erp || []).filter((r) => !r || r.order_id !== oid);
    state.tables.mes = (state.tables.mes || []).filter((r) => !r || r.order_id !== oid);
    state.tables.wms = (state.tables.wms || []).filter((r) => !r || r.order_id !== oid);

    if (oldQty > 0 && oldVer && oldVer !== newVer) {
      state.tables.erp.push({
        order_id: oid, change_version: oldVer, qty: oldQty, due_date: dueDate,
        status: "released", released_by: "已签发", proposed_at: ts, entered_at: ts, released_at: ts,
      });
    }
    state.tables.erp.push({
      order_id: oid, change_version: newVer, qty: newQty, due_date: dueDate,
      status: newStatus, released_by: newStatus === "released" ? "已签发" : "",
      proposed_at: ts, entered_at: ts, released_at: newStatus === "released" ? ts : "",
    });

    if (schedId && lineId && planVer) {
      const sQty = (planVer === oldVer && oldQty > 0) ? oldQty : newQty;
      state.tables.mes.push({
        schedule_id: schedId, order_id: oid, line_id: lineId, planned_version: planVer, qty: sQty, updated_at: ts,
      });
      if (!Number.isNaN(capVal) && capVal >= 0) {
        const existingCap = (state.tables.cap || []).find((c) => c && c.line_id === lineId);
        if (!existingCap) {
          state.tables.cap.push({
            line_id: lineId, window_start: todayDateStr(), window_end: dueDate,
            confirmed_capacity: capVal, pending_overtime: (!Number.isNaN(otVal) && otVal >= 0) ? otVal : 0,
          });
        }
      }
    }

    if (batchId && !Number.isNaN(stockVal) && stockVal > 0) {
      const existingBatchUsedByOther = (state.tables.wms || []).some((w) => w && w.batch_id === batchId && w.order_id !== oid);
      if (existingBatchUsedByOther) {
        toast(`批次号 ${batchId} 已被其他订单使用，请更换新批次号以免覆盖质检记录`, 4200);
        restore(JSON.parse(confirmedCopy));
        return;
      }
      state.tables.wms.push({
        order_id: oid, sku: sku || "默认物料", batch_id: batchId,
        available_qty: stockVal, wms_hold_status: qmsStatus === "held" ? "held" : "released", recorded_at: ts,
      });
      if (!(state.tables.qms || []).some((q) => q && q.batch_id === batchId)) {
        state.tables.qms.push({
          batch_id: batchId, hold_status: qmsStatus, record_version: 1,
          signed_by: qmsStatus === "released" ? (qmsSigner || "质检已确认") : "", effective_at: ts, recorded_at: ts,
        });
      }
    }

    state.orderMeta[oid] = {
      customer: customer || "常规客户",
      product: product || sku || "订单产品",
      sku: sku || "—",
    };

    approvalFilter="all";
    if(byId("orderSearchBox"))byId("orderSearchBox").value="";
    state.selectedOrder = oid;
    state.statusFilter = "ALL";
    state.subtab = "detail";
    document.getElementById("fmOrderId").value = "";
    closeNewOrderModal();
    if(!await saveTables())return;
    recompute();
    go("orders");
    toast(`订单 ${oid} 已保存并完成核对`);
  }

  /* ---------------- 订单内快捷编辑与版本推进 ---------------- */
  function openQuickOrderModal(mode) {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) return;
    if (!beforeWrite()) return;
    state.quickOrderCtx = { mode, orderId: ev.orderId };
    if (mode === "meta") {
      byId("quickOrderTitle").textContent = `编辑订单信息 — ${ev.orderId}`;
      byId("quickOrderBody").innerHTML = `
        <div class="form-2col">
          <div class="field"><label>客户名称</label><input class="input" id="qoCustomer" value="${esc(ev.meta.customer)}"></div>
          <div class="field"><label>产品名称</label><input class="input" id="qoProduct" value="${esc(ev.meta.product)}"></div>
          <div class="field"><label>物料编码 (SKU)</label><input class="input" id="qoSku" value="${esc(ev.meta.sku === "—" ? "" : ev.meta.sku)}"></div>
        </div>`;
    } else {
      const erpRows = (state.tables.erp || []).filter((r) => r && r.order_id === ev.orderId)
        .sort((a, b) => (ENGINE.versionNo(a.change_version) ?? 0) - (ENGINE.versionNo(b.change_version) ?? 0));
      const latest = erpRows[erpRows.length - 1] || {};
      const nextNo = (ENGINE.versionNo(latest.change_version) ?? 0) + 1;
      byId("quickOrderTitle").textContent = `新增变更版本 — ${ev.orderId}`;
      byId("quickOrderBody").innerHTML = `
        <div class="form-2col">
          <div class="field"><label>新版本号 *</label><input class="input" id="qoVer" value="V${nextNo}"></div>
          <div class="field"><label>申请数量(件) *</label><input type="number" min="1" class="input" id="qoQty" value="${esc(latest.qty || 1000)}"></div>
          <div class="field"><label>要求交期 *</label><input type="date" class="input" id="qoDue" value="${esc(latest.due_date || todayDateStr())}"></div>
          <div class="field"><label>审批状态 *</label>
            <select class="select" id="qoStatus">
              <option value="proposed">客户刚提出（待内部会签）</option>
              <option value="countersigned">部门已会签（待正式签发）</option>
              <option value="released">已正式签发生效</option>
            </select>
          </div>
        </div>`;
    }
    byId("quickOrderModal").classList.add("open");
  }

  function closeQuickOrderModal() {
    state.quickOrderCtx = null;
    byId("quickOrderModal").classList.remove("open");
  }

  async function saveQuickOrderModal() {
    const ctx = state.quickOrderCtx;
    if (!ctx || !beforeWrite()) return;
    if (ctx.mode === "meta") {
      state.orderMeta[ctx.orderId] = {
        customer: (byId("qoCustomer")?.value || "").trim() || "常规客户",
        product: (byId("qoProduct")?.value || "").trim() || "常规产品",
        sku: (byId("qoSku")?.value || "").trim() || "—",
      };
    } else {
      const ver = (byId("qoVer")?.value || "").trim();
      const qtyRaw = (byId("qoQty")?.value || "").trim();
      const due = (byId("qoDue")?.value || "").trim();
      const st = byId("qoStatus")?.value || "proposed";
      if (!ver || !/^\d+$/.test(qtyRaw) || parseInt(qtyRaw, 10) <= 0 || !due) {
        return toast("请填写完整的新版本号、正整数数量与交期");
      }
      if ((state.tables.erp || []).some((r) => r && r.order_id === ctx.orderId && r.change_version === ver)) {
        return toast(`版本号 ${ver} 已存在，请使用新的版本号`);
      }
      const ts = nowStr().replace(" ", "T");
      state.tables.erp.push({
        order_id: ctx.orderId, change_version: ver, qty: parseInt(qtyRaw, 10), due_date: due,
        status: st, released_by: st === "released" ? (team.actor || state.settings.defaultUser || "已签发") : "",
        proposed_at: ts, entered_at: ts, released_at: st === "released" ? ts : "",
      });
    }
    closeQuickOrderModal();
    if (!await saveTables()) return;
    recompute();
    toast(ctx.mode === "meta" ? "订单信息已更新" : "新变更版本已保存并完成核对");
  }

  async function advanceOrderStatus() {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev || !beforeWrite()) return;
    const erpRows = (state.tables.erp || []).filter((r) => r && r.order_id === ev.orderId)
      .sort((a, b) => (ENGINE.versionNo(a.change_version) ?? 0) - (ENGINE.versionNo(b.change_version) ?? 0));
    const latest = erpRows[erpRows.length - 1];
    if (!latest || latest.status === "released") return;
    const nextStatus = latest.status === "proposed" ? "countersigned" : "released";
    const ts = nowStr().replace(" ", "T");
    latest.status = nextStatus;
    latest.countersign_plan = "yes";
    latest.countersign_sales = "yes";
    if (nextStatus === "released") {
      latest.released_by = team.actor || state.settings.defaultUser || "内部签发";
      latest.released_at = ts;
    }
    if (!await saveTables()) return;
    recompute();
    toast(`订单 ${ev.orderId} ${latest.change_version} 已推进为“${VER_STATUS_TEXT[nextStatus]}”`);
  }

  /* ---------------- 页面 3：确认记录 ---------------- */
  function renderRecords() {
    const q = (document.getElementById("recordSearch")?.value || "").trim().toLowerCase();
    const df = document.getElementById("recordDecisionFilter")?.value || "all";
    const list = state.records.filter((r) => {
      if (df === "approve" && (r.decision !== "approve" || r.final === false)) return false;
      if (df === "reject" && r.decision !== "reject") return false;
      if (df === "step" && r.final !== false) return false;
      if (!q) return true;
      return `${r.order_id} ${r.reviewer} ${r.dept} ${r.customer}`.toLowerCase().includes(q);
    });
    const pager = byId("recordsPager");
    if (pager) {
      pager.innerHTML = (team.enabled && !sample && team.hasMoreRecords)
        ? `<button class="btn btn-sm" onclick="App.loadMoreRecords()">加载更多历史记录</button>`
        : "";
    }
    const wrap = document.getElementById("recordsTableWrap");
    if (!list.length) {
      wrap.innerHTML = `<div style="padding:28px;text-align:center;color:var(--text-muted)">暂无匹配的确认记录</div>`;
      return;
    }
    wrap.innerHTML = `
      <table class="clean-table">
        <thead><tr><th>确认时间</th><th>订单编号</th><th>客户 / 产品</th><th>核对状态</th><th>处理结果</th><th>确认人 / 部门</th><th>备注</th></tr></thead>
        <tbody>
          ${list.map((r) => `
            <tr>
              <td class="code-font">${esc(r.confirmed_at)}</td>
              <td class="code-font"><b>${esc(r.order_id)}</b> · R${esc(r.version??'历史')}</td>
              <td>${esc(r.customer || "")} · ${esc(r.product || "")}</td>
              <td><span class="tag tag-${esc(r.overall_status)}">${esc(STATUS_TEXT[r.overall_status] || r.overall_status)}</span></td>
              <td><span class="mini-tag ${r.decision === "approve" ? "mt-done" : "mt-back"}">${r.final===false?"部门已签":r.decision === "approve" ? "确认通过" : "退回修改"}</span></td>
              <td><b>${esc(r.reviewer)}</b>（${esc(r.dept)}）</td>
              <td>${esc(r.note || "—")}</td>
            </tr>`).join("")}
        </tbody>
      </table>
    `;
  }

  function exportRecordsCsv() {
    if (!state.records.length) { toast("暂无记录可导出"); return; }
    const cols = ["confirmed_at","version","final", "order_id", "customer", "product", "decision", "reviewer", "dept", "note"];
    const header = "确认时间,数据版本,是否终态,订单编号,客户,产品,结果,确认人,部门,备注";
    const lines = state.records.map((r) => cols.map((k) => `"${csvCell(r[k]).replace(/"/g, '""')}"`).join(","));
    downloadFile(`订单变更确认记录-${todayDateStr()}.csv`, [header, ...lines].join("\r\n"));
  }

  async function loadMoreRecords() {
    if (!team.enabled || !team.hasMoreRecords || !team.nextBeforeSeq) return;
    try {
      const res = await request(`team/decisions?limit=200&before_seq=${encodeURIComponent(team.nextBeforeSeq)}`);
      if (Array.isArray(res.records) && res.records.length) {
        state.records.push(...res.records);
      }
      team.hasMoreRecords = !!res.has_more;
      team.nextBeforeSeq = res.next_before_seq ?? null;
      byId("navRecordCount").textContent = String(state.records.length);
      renderRecords();
      toast(`已加载 ${res.records?.length || 0} 条更早的确认记录`);
    } catch (err) {
      toast(err.message);
    }
  }

  async function changeMyPassword() {
    const oldPw = byId("myOldPw")?.value || "";
    const newPw = byId("myNewPw")?.value || "";
    const confirmPw = byId("myConfirmPw")?.value || "";
    if (!oldPw || !newPw) return toast("请填写原密码与新密码");
    if (newPw.length < 12 || newPw.length > 256) return toast("新密码须为 12 至 256 个字符");
    if (newPw !== confirmPw) return toast("两次输入的新密码不一致");
    try {
      await request("team/password", { old_password: oldPw, new_password: newPw });
      byId("myOldPw").value = "";
      byId("myNewPw").value = "";
      byId("myConfirmPw").value = "";
      toast("密码已更新，其他设备会话已自动注销");
    } catch (err) {
      toast(err.message);
    }
  }

  /* ---------------- 页面 4：系统设置 ---------------- */
  function saveBasicSettings() {
    state.settings.orgName = document.getElementById("setOrgName").value.trim();
    state.settings.defaultUser = document.getElementById("setDefaultUser").value.trim();
    try { localStorage.setItem(STORE_KEYS.SETTINGS, JSON.stringify(state.settings)); } catch (_) {return toast("设置未保存，请检查浏览器存储");}
    recompute();
    toast("设置已保存");
  }

  function saveClientApiConfig() {
    state.clientApi = {
      url: document.getElementById("setApiUrl").value.trim() || "https://api.deepseek.com/chat/completions",
      model: document.getElementById("setApiModel").value.trim() || "deepseek-chat",
      key: document.getElementById("setApiKey").value.trim(),
    };
    checkBackendHealth();
    toast(state.clientApi.key ? "自定义模型接口已启用" : "未填写密钥");
  }

  function clearClientApiConfig() {
    state.clientApi.key = "";
    document.getElementById("setApiKey").value = "";
    checkBackendHealth();
    toast("已切回默认服务端配置");
  }

  /* ---------------- 打印确认单 ---------------- */
  function renderPrintArea(ev) {
    const el = document.getElementById("printArea");
    if (!el || !ev) return;
    const { orderId, rr, meta } = ev;
    const ver = rr.version_check || {};
    const cap = rr.capacity_check || {};
    const rec = getLatestRecord(orderId);
    const titlePrefix = state.settings.orgName ? `${state.settings.orgName} · ` : "";

    el.innerHTML = `
      <div class="ps-title">${esc(titlePrefix)}订单变更核对与协同确认单</div>
      <div class="ps-meta">${sample?"示例沙盒":team.enabled?"企业库":"本机记录"} · R${team.versions[orderId]||0} ｜ 订单编号：${esc(orderId)} ｜ 打印时间：${esc(nowStr())}</div>

      <div class="ps-block">
        <h3>一、订单基本信息</h3>
        <table class="ps-table">
          <tbody>
            <tr><th style="width:16%">订单编号</th><td style="width:34%">${esc(orderId)}</td><th style="width:16%">核对状态</th><td style="width:34%"><b>${esc(STATUS_TEXT[rr.overall_status] || rr.overall_status)}</b></td></tr>
            <tr><th>客户名称</th><td>${esc(meta.customer)}</td><th>产品 / 物料</th><td>${esc(meta.product)} (${esc(meta.sku)})</td></tr>
            <tr><th>生产产线</th><td>${esc(meta.line)}</td><th>版本状态</th><td>生效版本：${esc(ver.approved_version || "无")} ／ 最新版本：${esc(ver.latest_version || "—")}</td></tr>
            <tr><th>常规可用产能</th><td>${fmtNum(cap.confirmed_capacity)} 件</td><th>合格可用库存</th><td>${fmtNum(cap.usable_inventory)} 件（待批加班：${fmtNum(cap.pending_overtime || 0)} 件）</td></tr>
          </tbody>
        </table>
      </div>

      <div class="ps-block">
        <h3>二、核对分析概要</h3>
        <div style="border:1px solid #374151;padding:8px 10px">${esc(buildCleanSummary(orderId, rr))}</div>
      </div>

      <div class="ps-block">
        <h3>三、待协同确认事项</h3>
        <table class="ps-table">
          <thead><tr><th style="width:28%">事项</th><th style="width:24%">负责部门</th><th>沟通说明</th></tr></thead>
          <tbody>
            ${(rr.pending || []).length ? rr.pending.map((p) => `
              <tr><td>${esc(p.item)}</td><td>${esc(p.owner)}</td><td>${esc(buildDefaultDraftText(orderId, p, rr))}</td></tr>
            `).join("") : `<tr><td colspan="3">各项数据已对齐，无待确认阻塞项。</td></tr>`}
          </tbody>
        </table>
      </div>

      ${rec ? `<div style="margin-top:8px;font-size:11.5px">系统确认记录：${esc(rec.reviewer)}（${esc(rec.dept)}）于 ${esc(rec.confirmed_at)} ${rec.decision === "approve" ? "确认通过" : "退回修改"}。备注：${esc(rec.note || "无")}</div>` : ""}

      <div class="ps-signs">
        <div class="ps-sign-cell"><div><b>生产计划确认</b></div><div>签字：_____________ 日期：_______</div></div>
        <div class="ps-sign-cell"><div><b>销售业务确认</b></div><div>签字：_____________ 日期：_______</div></div>
        <div class="ps-sign-cell"><div><b>质量管理确认</b></div><div>签字：_____________ 日期：_______</div></div>
      </div>
    `;
  }

  function printSheet() {
    const ev = state.evaluations.get(state.selectedOrder);
    if (!ev) { toast("请先选择或新建一笔订单"); return; }
    renderPrintArea(ev);
    window.print();
  }

  /* ---------------- 导航与初始化 ---------------- */
  function go(page) {
    state.page = page;
    const titles = { orders: "订单核对", ledger: "数据台账", records: "确认记录", settings: "系统设置" };
    document.getElementById("pageTitle").textContent = titles[page] || "订单核对";
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.page === page));
    document.querySelectorAll(".page-view").forEach((v) => v.classList.toggle("active", v.id === `page-${page}`));
  }

  function bindDropzone() {
    const dz = document.getElementById("csvDropzone");
    if (!dz) return;
    ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("dragover"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("dragover"); }));
    dz.addEventListener("drop", (e) => { if (e.dataTransfer?.files) handleFiles(Array.from(e.dataTransfer.files)); });
  }

  function finishInit() {
    document.getElementById("setOrgName").value = state.settings.orgName || "";
    document.getElementById("setDefaultUser").value = state.settings.defaultUser || "";
    bindDropzone();
    recompute();
  }

  root.App = {
    go,
    setFilter,
    onSearchOrders,
    pickOrder,
    setSubtab,
    onReplyInput,
    onDraftInput,
    copyCustomerReply,
    copySingleDraft,
    copyAllDrafts,
    fillQuestion,
    runSmartAnalysis,
    submitQuestion,
    submitConfirm,
    deleteOrder,
    switchTable,
    clearImportErrors,
    removeRow,
    openRowModal,
    closeRowModal,
    saveRowModal,
    handleFiles:files=>handleFiles(Array.from(files)),
    downloadTemplates,
    exportAllCsv,
    loadSampleData:enterSample, login, logout, updateService,
    exportFiltered,
    logo:file=>{
      if(!file||file.size>120000||!['image/png','image/jpeg'].includes(file.type))return toast('请选择不超过 120 KB 的 PNG 或 JPG');
      const reader=new FileReader();reader.onload=()=>{state.settings.logo=reader.result;saveBasicSettings();environment()};reader.readAsDataURL(file);
    },
    approval:value=>{approvalFilter=value;listPage=0;renderOrdersPage();},
    page:n=>{listPage=Math.max(0,listPage+n);renderOrdersPage();},
    disableStaff:name=>openDialog({title:'停用账号',html:`<p>确认停用账号 <b>${esc(name)}</b> 并立即注销其所有活跃会话？</p>`,okText:'确认停用',onOk:()=>{manage({name,disable:true});}}),
    enableStaff:name=>openDialog({title:'启用账号',html:`<p>确认重新启用账号 <b>${esc(name)}</b>？</p>`,okText:'确认启用',onOk:()=>{manage({name,enable:true});}}),
    resetStaffPassword:name=>openDialog({
      title:`重置密码 — ${name}`,
      html:`<div class="field"><label>新密码（12 至 256 位）</label><input type="password" class="input" id="dlgResetPw" autocomplete="new-password" placeholder="请输入至少 12 位新密码"></div>`,
      okText:'保存新密码',
      onOk:()=>{
        const p=byId('dlgResetPw')?.value||'';
        if(p.length<12||p.length>256){toast('密码须为 12 至 256 个字符');return false;}
        manage({name,reset_password:true,password:p});
      },
    }),
    newStaff:()=>manage({name:byId('staffName').value,password:byId('staffPw').value,role:byId('staffRole').value}),
    switchSamplePreset,
    setQaScope,
    clearQaHistory,
    copyQaAnswer,
    adoptQaAsReply,
    openQuickOrderModal,
    closeQuickOrderModal,
    saveQuickOrderModal,
    advanceOrderStatus,
    closeImportPreview,
    confirmImportPreview,
    exportAllZip,
    loadMoreRecords,
    changeMyPassword,
    closeDialog,
    
    clearAllData,
    openNewOrderModal,
    closeNewOrderModal,
    submitNewOrder,
    renderRecords,
    exportRecordsCsv,
    saveBasicSettings,
    saveClientApiConfig,
    clearClientApiConfig,
    printSheet,
  };

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (byId("dialogModal")?.classList.contains("open")) closeDialog(false);
    else if (byId("importPreviewModal")?.classList.contains("open")) closeImportPreview();
    else if (byId("quickOrderModal")?.classList.contains("open")) closeQuickOrderModal();
    else if (byId("rowModal")?.classList.contains("open")) closeRowModal();
    else if (byId("newOrderModal")?.classList.contains("open")) closeNewOrderModal();
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})(typeof globalThis !== "undefined" ? globalThis : this);
