/* 华衡订单变更核对规则引擎 —— JavaScript 移植版
 * 与 prototype/oc_checker/rules.py 逐条对应（rules-huaheng-1.0.0）。
 * 由 demo/verify_engine.mjs 用 17 个评估用例与 Python 引擎结果做交叉验证。
 * 输入：{tables:{erp,mes,cap,wms,qms}, errors:[]}（脏行为 null，与 Python 快照语义一致）
 */
(function (root) {
  "use strict";

  const LEVELS = ["OK", "ATTENTION", "CONFLICT", "HARD_STOP", "MANUAL_REVIEW"];
  const LEVEL_LABEL = { OK: "一致", ATTENTION: "需关注", CONFLICT: "冲突", HARD_STOP: "硬约束中止", MANUAL_REVIEW: "转人工" };
  const STATUS_LABEL = { proposed: "客户已提出", countersigned: "会签完成·未签发", released: "内部已批准" };
  const FACTS = {
    three_states: "case-huaheng-f14", verbal_not_approved: "case-huaheng-f11",
    version_conflict: "case-huaheng-f20", capacity_gap: "case-huaheng-f21",
    overtime_approval: "case-huaheng-f22", countersign: "case-huaheng-f23",
    plan_not_replaced: "case-huaheng-f25", hold_hard: "case-huaheng-f40",
    hold_sync: "case-huaheng-f41", rework_not_pass: "case-huaheng-f42",
    one_wrong_release: "case-huaheng-f43", quality_scope: "case-huaheng-f44",
    model_no_release: "case-huaheng-f45", manual_on_failure: "case-huaheng-f32",
    draft_not_sent: "case-huaheng-f13", draft_mark_basis: "case-huaheng-f15",
    confirmed_vs_pending: "case-huaheng-f52", who_answers: "case-huaheng-f54",
  };
  const OWNERS = {
    countersign: "生产计划 + 销售（会签）", quality_release: "质量负责人",
    overtime: "工厂经理 + 人事", gap_decision: "销售（向客户答复后回填）",
    version_ruling: "会签双方（生产计划 + 销售）",
  };

  const valid = (arr) => (arr || []).filter((x) => x !== null && x !== undefined);
  const versionNo = (v) => { const m = /(\d+)/.exec(v || ""); return m ? parseInt(m[1], 10) : null; };
  const worst = (levels) => {
    const ranks = levels.filter((x) => LEVELS.includes(x)).map((x) => LEVELS.indexOf(x));
    return ranks.length ? LEVELS[Math.max(...ranks)] : "OK";
  };
  const finding = (code, level, text, facts = []) => ({ code, level, text, facts: facts.map((f) => FACTS[f]) });
  // Python max(..., key=...) 取首个最大值，此处保持一致
  const maxBy = (arr, key) => arr.reduce((best, x) => (best === null || key(x) > key(best) ? x : best), null);
  const vkey = (o) => versionNo(o.change_version) ?? -1;

  function checkVersion(orders, schedules) {
    orders = valid(orders); schedules = valid(schedules);
    const out = { approved_version: null, latest_version: null, latest_status: null, findings: [] };
    if (!orders.length) {
      out.findings.push(finding("NO_CHANGE_ORDER", "MANUAL_REVIEW", "ERP 快照中没有该订单的变更单。", ["version_conflict"]));
      return out;
    }
    const released = orders.filter((o) => o.status === "released");
    const approved = released.length ? maxBy(released, vkey) : null;
    const latest = maxBy(orders, vkey);
    out.approved_version = approved ? approved.change_version : null;
    out.latest_version = latest.change_version;
    out.latest_status = latest.status;
    const f = out.findings;
    if (approved === null) {
      f.push(finding("NO_APPROVED_VERSION", "CONFLICT",
        `订单没有内部已批准版本：最新版本 ${latest.change_version} 状态为“${STATUS_LABEL[latest.status]}”，口头或群内提出的变更不能当作已批准版本。`,
        ["three_states", "verbal_not_approved"]));
    } else if (latest !== approved) {
      const note = latest.status === "countersigned" ? "会签已完成但尚未签发" : "尚未会签";
      f.push(finding("PENDING_CHANGE", "ATTENTION",
        `ERP 存在待批准的新版本 ${latest.change_version}（${latest.qty} 件，${note}），当前批准版本仍为 ${approved.change_version}（${approved.qty} 件）。`,
        ["three_states", "countersign"]));
    }
    if (!schedules.length) {
      f.push(finding("NO_SCHEDULE", "MANUAL_REVIEW", "MES 快照中没有该订单的排产记录，无法核对排产版本。"));
      return out;
    }
    for (const s of schedules) {
      const planned = versionNo(s.planned_version);
      const base = approved ? versionNo(approved.change_version) : null;
      if (approved === null) {
        f.push(finding("SCHEDULE_WITHOUT_APPROVAL", "CONFLICT",
          `排产 ${s.schedule_id} 按 ${s.planned_version}（${s.qty} 件）执行，但订单没有已批准版本。`,
          ["version_conflict", "plan_not_replaced"]));
      } else if (planned === null || planned < base) {
        f.push(finding("SCHEDULE_BEHIND", "CONFLICT",
          `排产 ${s.schedule_id} 仍按 ${s.planned_version}（${s.qty} 件）执行，落后于已批准版本 ${approved.change_version}（${approved.qty} 件）：现场在做旧版。`,
          ["version_conflict"]));
      } else if (planned > base) {
        f.push(finding("SCHEDULE_AHEAD", "CONFLICT",
          `排产 ${s.schedule_id} 已按 ${s.planned_version}（${s.qty} 件）排产，但该版本尚未批准：建议方案不能自动替代批准的生产计划。`,
          ["version_conflict", "plan_not_replaced"]));
      } else {
        f.push(finding("SCHEDULE_ALIGNED", "OK",
          `排产 ${s.schedule_id} 按 ${s.planned_version}（${s.qty} 件）执行，与已批准版本一致。`,
          ["version_conflict"]));
      }
    }
    return out;
  }

  function checkQuality(inventories, holds) {
    const byBatch = new Map();
    for (const h of valid(holds)) {
      if (!byBatch.has(h.batch_id)) byBatch.set(h.batch_id, []);
      byBatch.get(h.batch_id).push(h);
    }
    const findings = [], usable = [], blocked = {};
    for (const inv of valid(inventories)) {
      const recs = (byBatch.get(inv.batch_id) || []).slice().sort((a, b) =>
        (a.record_version - b.record_version) || (a.effective_at < b.effective_at ? -1 : a.effective_at > b.effective_at ? 1 : 0));
      if (!recs.length) {
        findings.push(finding("NO_QUALITY_RECORD", "MANUAL_REVIEW",
          `批次 ${inv.batch_id}（${inv.available_qty} 件）在 QMS 中没有质量记录，可用量待人工确认。`, ["quality_scope"]));
        blocked[inv.batch_id] = inv.available_qty;
        continue;
      }
      const q = recs[recs.length - 1];
      if (q.hold_status === "held") {
        findings.push(finding("BATCH_HELD", "HARD_STOP",
          `批次 ${inv.batch_id} 处于质量冻结（记录 v${q.record_version}，${q.effective_at}），其 ${inv.available_qty} 件不得计入可用量；交期压力不能替代放行记录。`,
          ["hold_hard", "one_wrong_release"]));
        blocked[inv.batch_id] = inv.available_qty;
      } else if (q.hold_status === "rework_pending_inspection") {
        findings.push(finding("REWORK_NOT_INSPECTED", "HARD_STOP",
          `批次 ${inv.batch_id} 返工完成但尚未重新检验（记录 v${q.record_version}），其 ${inv.available_qty} 件不得计入可用量：返工完成不等于检验通过。`,
          ["rework_not_pass"]));
        blocked[inv.batch_id] = inv.available_qty;
      } else if (q.hold_status === "released") {
        if (!q.signed_by) {
          findings.push(finding("RELEASE_UNSIGNED", "HARD_STOP",
            `批次 ${inv.batch_id} 的放行记录（v${q.record_version}）没有签发人，不视为有效放行；其 ${inv.available_qty} 件不计入可用量。`,
            ["hold_hard", "model_no_release"]));
          blocked[inv.batch_id] = inv.available_qty;
        } else {
          usable.push(inv);
        }
      }
      const wmsHeld = inv.wms_hold_status === "held";
      const qmsBlocked = Object.prototype.hasOwnProperty.call(blocked, inv.batch_id);
      if (wmsHeld !== qmsBlocked) {
        findings.push(finding("QMS_WMS_MISMATCH", "ATTENTION",
          `批次 ${inv.batch_id} 的冻结状态在 QMS 与 WMS 不一致（QMS：${q.hold_status}，WMS：${inv.wms_hold_status}），按同步延迟处理，以 QMS 带版本和时间的记录为准。`,
          ["hold_sync"]));
      }
    }
    return [findings, usable, blocked];
  }

  function checkCapacity(orders, schedules, capacities, usableInventory, inventoryKnown = true) {
    orders = valid(orders);
    const caps = valid(capacities);
    const lines = new Set(valid(schedules).map((s) => s.line_id));
    const out = { findings: [], scenarios: [], confirmed_capacity: null, pending_overtime: null, usable_inventory: null };
    const capRows = lines.size ? caps.filter((c) => lines.has(c.line_id)) : [];
    if (!capRows.length) {
      out.findings.push(finding("NO_CAPACITY", "MANUAL_REVIEW", "产能快照中没有该订单排产产线的产能记录，无法核算缺口。", ["capacity_gap"]));
    } else {
      out.confirmed_capacity = capRows.reduce((s, c) => s + c.confirmed_capacity, 0);
      out.pending_overtime = capRows.reduce((s, c) => s + c.pending_overtime, 0);
      if (out.pending_overtime) {
        out.findings.push(finding("OVERTIME_PENDING", "ATTENTION",
          `待批加班 ${out.pending_overtime} 件未计入可用产能：加班须经工厂经理与人事确认。`, ["overtime_approval"]));
      }
    }
    // 与 Python 一致：库存汇总、缺记录检查与版本测算在分支之外，始终执行
    out.usable_inventory = usableInventory.reduce((s, i) => s + i.available_qty, 0);
    if (!inventoryKnown) {
      out.findings.unshift(finding("NO_INVENTORY", "MANUAL_REVIEW",
        "WMS 快照中没有该订单的库存记录，可用库存按 0 测算，须人工确认后才能使用本结果。", ["capacity_gap"]));
    }
    const supplyKnown = out.confirmed_capacity !== null;
    const sorted = orders.slice().sort((a, b) => vkey(a) - vkey(b));
    for (const o of sorted) {
      const sc = { version: o.change_version, status: o.status, qty: o.qty, due_date: o.due_date, level: "OK", gap: null };
      if (supplyKnown) {
        sc.supply = out.confirmed_capacity + out.usable_inventory;
        sc.gap = Math.max(0, o.qty - sc.supply);
        if (sc.gap > 0) {
          sc.level = "ATTENTION";
          out.findings.push(finding("CAPACITY_GAP", "ATTENTION",
            `按版本 ${o.change_version}（${o.qty} 件）测算：已确认产能 ${out.confirmed_capacity} 件 + 可用库存 ${out.usable_inventory} 件 = ${sc.supply} 件，缺口 ${sc.gap} 件。`,
            ["capacity_gap", "overtime_approval"]));
        }
      }
      out.scenarios.push(sc);
    }
    return out;
  }

  function buildLists(version, capacity, qualityFindings, blocked) {
    const confirmed = [], pending = [], seen = new Set();
    function add(key, item, owner, facts, detail = "") {
      if (!seen.has(key)) {
        seen.add(key);
        pending.push({ id: "P" + seen.size, item, owner: OWNERS[owner], detail, facts: facts.map((f) => FACTS[f]) });
      }
    }
    for (const f of version.findings) {
      if (f.code === "NO_APPROVED_VERSION") {
        add("cs", `变更单 ${version.latest_version} 的会签与签发`, "countersign", ["countersign"],
          "会签完成前对外只能答复“已收到、正在确认”，不得按新版本承诺交期。");
      } else if (f.code === "PENDING_CHANGE") {
        add("cs", `变更单 ${version.latest_version} 的会签与签发`, "countersign", ["countersign"],
          "批准版本由谁签发、以哪个系统为准尚未落定，需会签双方书面确认。");
      } else if (["SCHEDULE_BEHIND", "SCHEDULE_AHEAD", "SCHEDULE_WITHOUT_APPROVAL"].includes(f.code)) {
        add("vr", `排产 ${f.text.split(" ")[1]} 与批准版本的裁定`, "version_ruling", ["version_conflict", "plan_not_replaced"],
          "工具只列出冲突，是否调整排产由会签双方决定。");
      } else if (f.code === "SCHEDULE_ALIGNED") {
        confirmed.push(f.text);
      }
    }
    if (version.approved_version) confirmed.push(`ERP 当前已批准版本为 ${version.approved_version}。`);
    const gaps = capacity.scenarios.filter((s) => s.gap);
    if (gaps.length) {
      const latest = gaps[gaps.length - 1];
      confirmed.push(`缺口 ${latest.gap} 件（按版本 ${latest.version} 测算）未被默认补齐，显式列出。`);
      add("gap", `缺口 ${latest.gap} 件的处置：让交期还是让数量`, "gap_decision", ["capacity_gap"],
        "由销售向客户答复后回填；工具不替客户决定。");
      if (capacity.pending_overtime) {
        add("ot", `加班 ${capacity.pending_overtime} 件能否计入可用产能`, "overtime", ["overtime_approval"],
          "未获批前不得计入可用产能。");
      }
    }
    for (const f of qualityFindings) {
      if (f.level === "HARD_STOP") {
        const item = f.code === "BATCH_HELD" ? "冻结批次的放行" : "批次质量记录的补正";
        add("q", item, "quality_release", ["hold_hard", "one_wrong_release"], "工具只解释已有质量记录，不生成放行批准。");
      }
    }
    return [confirmed, pending];
  }

  function evaluate(snapshot, orderId) {
    const t = snapshot.tables;
    const result = {
      task: { order_id: orderId }, overall_status: "OK",
      input_errors: [...(snapshot.errors || [])], manual_review_reasons: [], confirmed: [], pending: [],
    };
    const orders = valid(t.erp).filter((o) => o.order_id === orderId);
    const schedules = valid(t.mes).filter((s) => s.order_id === orderId);
    const inventories = valid(t.wms).filter((i) => i.order_id === orderId);
    const dirty = [t.erp, t.mes, t.cap, t.wms, t.qms].some((arr) => (arr || []).some((x) => x === null || x === undefined));
    if ((snapshot.errors || []).length || dirty) {
      result.input_errors = [...(snapshot.errors || [])];
      if (dirty) result.input_errors.push("快照中存在无法解析的行（已在上文逐行列出）。");
      result.overall_status = "MANUAL_REVIEW";
      result.manual_review_reasons = [
        "输入快照不完整或不合法，本次核对未执行，转人工处理。",
        "未使用任何缓存或历史结果充当本次核对结论。",
      ];
      result.version_check = null; result.capacity_check = null; result.quality_findings = [];
      return result;
    }
    const version = checkVersion(orders, schedules);
    const [qualityFindings, usable, blocked] = checkQuality(inventories, t.qms);
    const capacity = checkCapacity(orders, schedules, t.cap, usable, inventories.length > 0);
    const [confirmed, pending] = buildLists(version, capacity, qualityFindings, blocked);
    const allFindings = [...version.findings, ...qualityFindings, ...capacity.findings];
    result.overall_status = worst(allFindings.map((f) => f.level));
    result.version_check = version;
    result.quality_findings = qualityFindings;
    result.capacity_check = capacity;
    result.confirmed = confirmed;
    result.pending = pending;
    result.blocked_qty_by_batch = blocked;
    result.manual_review_reasons = allFindings.filter((f) => f.level === "MANUAL_REVIEW").map((f) => f.text);
    return result;
  }

  root.OCEngine = { LEVELS, LEVEL_LABEL, FACTS, OWNERS, evaluate, checkVersion, checkQuality, checkCapacity, buildLists, worst, versionNo };
})(typeof globalThis !== "undefined" ? globalThis : this);
