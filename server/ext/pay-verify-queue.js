'use strict';
/*
 * QFRemote 密钥销售 AI 自动审核升级 V2（方案 B）· B 线
 * 服务端持久化任务队列 pay-verify-queue
 * ================================================================
 * 只在沙箱工作，绝不碰生产。文件：pay-verify-queue.json（0600，
 * tmp+rename 原子落盘）。写操作先落盘再回执，进程崩溃不丢任务。
 *
 * 任务字段：
 *   { queueId, orderId, channel, amountCents, proofRef, state,
 *     attempts, createdAt, deadlineAt, history[] }
 * state：PROOF_SUBMITTED（刚入队）→ AWAITING_VISUAL（机械预检过，
 * 等视觉预审 decide→PROOF_MATCHED）/ NEEDS_HUMAN（机械预检不过，
 * 订单本就在 pendingReview 人工队列，队列只记录）→ PROOF_MATCHED
 * → PAYMENT_VERIFIED → DONE；未命中且超 ledgerSec → ESCALATED
 * （＋orders.markPaymentUnverified＋notify）；PAYMENT_UNVERIFIED
 * 为订单侧的等人工确认态，任务侧与之对应、可被 retryUnverified 重跑。
 *
 * 时间目标（产品服务目标，非性能承诺；阈值可注入覆盖）：
 * 默认 { receiptSec:10, preReviewSec:30, ledgerSec:60, escalateSec:120 }
 *   0–10s 入队回执；10–30s 机械预检；30–60s 查台账命中发钥；
 *   60–120s 未确认转异常队列＋通知；超 2 分钟买家看真实状态。
 * tick(now) 为同步单步，测试直接调；生产由 server 定时调。
 *
 * 依赖约定：orders 入参按 A 线接口契约（getRaw / view /
 * markPaymentVerified / markPaymentUnverified / issueKeyIfVerified /
 * findOrderByTx / reviewHints）。任一方法缺失时对应步骤静默降级
 * （只记 history，不抛错、不丢任务），由集成测试覆盖。
 * 发钥唯一入口是 orders.issueKeyIfVerified；本模块绝不直接调
 * lic.grantPurchase。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_THRESHOLDS = { receiptSec: 10, preReviewSec: 30, ledgerSec: 60, escalateSec: 120 };
const PLAN_CENTS = [200, 600, 990, 1800];
const STALE_MS = 24 * 3600 * 1000; // 活动态超 24 小时→ESCALATED

function createPayVerifyQueue(opts) {
  const o = opts || {};
  if (!o.dir) throw new Error('pay-verify-queue: dir is required');
  if (!o.orders) throw new Error('pay-verify-queue: orders is required');
  if (!o.ledger) throw new Error('pay-verify-queue: ledger is required');
  const dir = o.dir;
  const orders = o.orders;
  const ledger = o.ledger;
  const log = o.log || (() => {});
  const notify = o.notify || (() => {});
  const nowFn = o.nowFn || null;
  const thresholds = Object.assign({}, DEFAULT_THRESHOLDS, o.thresholds || {});
  const now = () => (nowFn ? nowFn() : Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'pay-verify-queue.json');

  let store = { version: 1, tasks: {} };
  (function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e && e.code === 'ENOENT') { save(); return; } // 首启：先落空表再回执
      throw new Error('pay-verify-queue: 队列表文件不可读: ' + String(e && e.message || e));
    }
    let v = null;
    try { v = JSON.parse(raw); } catch (e) {
      throw new Error('pay-verify-queue: 队列表文件解析失败，拒绝以空表启动: ' + String(e && e.message || e));
    }
    if (!v || typeof v !== 'object' || !v.tasks || typeof v.tasks !== 'object' || Array.isArray(v.tasks)) {
      throw new Error('pay-verify-queue: 队列表文件形状非法（tasks 不是对象），拒绝以空表启动');
    }
    store = v;
  })();

  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 1), { mode: 0o600 });
    try { const fd = fs.openSync(tmp, 'r'); try { fs.fsyncSync(fd); } catch (e) {} fs.closeSync(fd); } catch (e) {}
    fs.renameSync(tmp, file);
    try { const dfd = fs.openSync(dir, 'r'); try { fs.fsyncSync(dfd); } catch (e) {} fs.closeSync(dfd); } catch (e) {}
  }

  function pushHist(task, ev) {
    if (!Array.isArray(task.history)) task.history = [];
    if (task.history[task.history.length - 1] !== ev) task.history.push(ev);
  }
  function safeLog(e) { try { log(e); } catch (e2) {} }
  function safeNotify(e) { try { notify(e); } catch (e2) {} }
  function getRaw(orderId) {
    try { return (typeof orders.getRaw === 'function') ? orders.getRaw(orderId) : null; } catch (e) { return null; }
  }
  function payeeHint(raw) {
    try {
      if (typeof orders.reviewHints === 'function') {
        const h = orders.reviewHints(raw);
        return h && h.payeeHint ? String(h.payeeHint) : null;
      }
    } catch (e) {}
    return null;
  }
  function orderAmountCents(raw, fallback) {
    if (raw && Number.isSafeInteger(raw.amountCents)) return raw.amountCents;
    if (raw && Number.isFinite(raw.amount)) return Math.round(raw.amount * 100);
    return fallback;
  }

  // S02: the durable order is the source of truth for missed queue delivery.
  function reconcileOrders(t) {
    if (typeof orders.listAllOrders !== 'function') return;
    for (const raw of orders.listAllOrders()) {
      if (raw.status === 'reviewing' && raw.orderNo && !raw.keyId) {
        enqueue(raw, Number.isFinite(raw.submittedAt) ? raw.submittedAt : t);
      }
    }
  }
  reconcileOrders(now());

  // ---- 启动重载恢复：活动态任务不丢；超 24 小时→ESCALATED ----
  (function recover() {
    const t = now();
    let changed = false;
    for (const task of Object.values(store.tasks)) {
      if (task.state === 'DONE') continue;
      const order = getRaw(task.orderId);
      if (order && (order.keyId || ['completed','cancelled','rejected'].includes(order.status))) { task.state='DONE'; changed=true; continue; }
      if (order && order.paymentVerified === true) { task.state='PAYMENT_VERIFIED'; changed=true; continue; }
      if (t - task.createdAt > STALE_MS && task.state !== 'ESCALATED') {
        task.state = 'ESCALATED';
        pushHist(task, 'recovered_expired');
        changed = true;
        const raw = getRaw(task.orderId);
        if (raw && raw.status !== 'cancelled' && typeof orders.markPaymentUnverified === 'function') {
          try { orders.markPaymentUnverified(task.orderId, 'queue_recovered_expired', t); } catch (e) {}
        }
        safeNotify({ type: 'escalated', orderId: task.orderId, queueId: task.queueId, reason: 'recovered_expired' });
        safeLog({ ev: 'pay-verify-recovered-expired', queueId: task.queueId, orderId: task.orderId });
        continue;
      }
      task.attempts = (task.attempts || 0) + 1;
      pushHist(task, 'recovered');
      changed = true;
    }
    if (changed) save();
  })();

  // 每单一个活动任务；重复调返回已有（不建第二条）。
  function enqueue(order, nowMs) {
    const t = Number.isFinite(nowMs) ? nowMs : now();
    const src = order || {};
    const orderId = src.id || src.orderId;
    if (!orderId) return { ok: false, code: 'VALIDATION', msg: 'order id 不能为空。' };
    const existed = Object.values(store.tasks).find((x) => x.orderId === orderId) || null;
    if (existed) return { ok: true, task: existed, duplicated: true };
    const amountCents = orderAmountCents(src, null);
    const task = {
      queueId: 'qv_' + crypto.randomBytes(8).toString('hex'),
      orderId,
      channel: src.method || src.channel || null,
      amountCents,
      proofRef: src.shotFile || src.proofRef || null,
      state: 'PROOF_SUBMITTED',
      attempts: 0,
      createdAt: t,
      deadlineAt: t + thresholds.escalateSec * 1000,
      history: ['enqueued'],
    };
    store.tasks[task.queueId] = task;
    save();
    safeLog({ ev: 'pay-verify-enqueued', queueId: task.queueId, orderId });
    return { ok: true, task, duplicated: false };
  }

  function getTask(orderId) {
    return Object.values(store.tasks).find((x) => x.orderId === orderId) || null;
  }
  function listTasks() {
    return Object.values(store.tasks).slice().sort((a, b) => a.createdAt - b.createdAt);
  }

  // ---- ① 机械预检（PROOF_SUBMITTED 且龄 ≥ receiptSec 时跑一次） ----
  // 可从订单本身核对的项：金额＝套餐价（整数分）、渠道枚举、orderNo
  // 格式＋去重；payee 基准取自 config 的 shotPayReview（经
  // orders.reviewHints），有 OCR 提取（order.proof/extraction）时才
  // 比对，无提取时不拿 payee 卡单、留给视觉预审。
  function runPrecheck(task, raw, t) {
    const fails = [];
    const amountCents = orderAmountCents(raw, task.amountCents);
    if (task.amountCents != null && amountCents != null) task.amountCents = amountCents;
    if (!Number.isSafeInteger(amountCents) || PLAN_CENTS.indexOf(amountCents) < 0) fails.push('amount_not_plan');
    else if (raw && Number.isFinite(raw.amount) && Math.round(raw.amount * 100) !== amountCents) fails.push('amount_mismatch');
    if (task.channel !== 'wechat' && task.channel !== 'alipay') fails.push('bad_channel');
    const orderNo = raw ? String(raw.orderNo || '') : '';
    if (!orderNo || orderNo.length < 6 || orderNo.length > 64) fails.push('bad_order_no');
    else if (typeof orders.findOrderByTx === 'function') {
      try {
        const found = orders.findOrderByTx(task.channel, amountCents, orderNo);
        if (found && found.id !== task.orderId) fails.push('duplicate_tx');
      } catch (e) {}
    }
    const baseline = payeeHint(raw);
    const proof = (raw && (raw.proof || raw.extraction)) || null;
    if (baseline && proof && proof.payee && String(proof.payee) !== baseline) fails.push('payee_mismatch');
    task.attempts = (task.attempts || 0) + 1;
    if (!fails.length) {
      task.state = 'AWAITING_VISUAL';
      pushHist(task, 'precheck_pass');
      safeLog({ ev: 'pay-verify-precheck-pass', queueId: task.queueId, orderId: task.orderId });
    } else {
      task.state = 'NEEDS_HUMAN';
      pushHist(task, 'precheck_fail:' + fails.join(','));
      safeLog({ ev: 'pay-verify-precheck-fail', queueId: task.queueId, orderId: task.orderId, reasons: fails });
      safeNotify({ type: 'needs_human', orderId: task.orderId, queueId: task.queueId, reasons: fails });
    }
    return fails;
  }

  // ---- ② 台账匹配＋发钥（一轮 tick 内同步完成） ----
  // 命中：occupy → markPaymentVerified → issueKeyIfVerified → DONE。
  // 未命中且龄 ＞ ledgerSec → ESCALATED ＋ markPaymentUnverified ＋ notify。
  // 未命中且龄未到 → 留待下轮。allowEscalate=false 时（retryUnverified
  // 路径）未命中不升级、只记 history。
  function attemptLedgerMatch(task, raw, t, allowEscalate) {
    task.attempts = (task.attempts || 0) + 1;
    // 协调人修复（C 线 e2e 阻塞发现，P0）：匹配窗口下界须为订单创建时间
    // createdAt，不是提交时间 submittedAt——真实付款必然发生在提交截图之前，
    // paidAt < submittedAt 是常态；用 submittedAt 会把所有真实到账挡在门外
    // （实施方案 §5 口径：paidAt 在订单创建时间之后、24 小时窗口内）。
    const afterTs = (raw && (raw.createdAt || raw.submittedAt)) || task.createdAt;
    let rec = null;
    try {
      rec = ledger.findMatch({
        channel: task.channel, payee: payeeHint(raw),
        amountCents: task.amountCents, providerTxId: raw ? raw.orderNo : null,
        afterTs: afterTs - 5 * 60 * 1000, beforeTs: afterTs + 24 * 3600 * 1000, orderId: task.orderId,
      });
    } catch (e) { rec = null; }
    if (!rec) {
      const ageSec = (t - task.createdAt) / 1000;
      if (allowEscalate && ageSec > thresholds.ledgerSec) {
        task.state = 'ESCALATED';
        pushHist(task, 'escalated_no_ledger');
        if (typeof orders.markPaymentUnverified === 'function') {
          try { orders.markPaymentUnverified(task.orderId, 'ledger_not_found', t); } catch (e) {}
        }
        safeLog({ ev: 'pay-verify-escalated', queueId: task.queueId, orderId: task.orderId, reason: 'ledger_not_found' });
        safeNotify({ type: 'escalated', orderId: task.orderId, queueId: task.queueId, reason: 'ledger_not_found' });
        return { ok: true, matched: false, escalated: true };
      }
      pushHist(task, 'ledger_miss');
      return { ok: true, matched: false, escalated: false };
    }
    let occ = null;
    try { occ = ledger.occupy(rec.id, task.orderId); } catch (e) { occ = null; }
    if (!occ || !occ.ok) {
      pushHist(task, 'ledger_occupied_by_other');
      const ageSec = (t - task.createdAt) / 1000;
      if (allowEscalate && ageSec > thresholds.ledgerSec) {
        task.state = 'ESCALATED';
        if (typeof orders.markPaymentUnverified === 'function') {
          try { orders.markPaymentUnverified(task.orderId, 'ledger_occupied', t); } catch (e) {}
        }
        safeNotify({ type: 'escalated', orderId: task.orderId, queueId: task.queueId, reason: 'ledger_occupied' });
        return { ok: true, matched: false, escalated: true };
      }
      return { ok: true, matched: false, escalated: false };
    }
    if (typeof orders.markPaymentVerified === 'function') {
      try {
        const mv = orders.markPaymentVerified(task.orderId, rec.id, 'pay-verify-queue', t);
        if (mv && mv.ok === false) { pushHist(task, 'mark_verified_failed:' + (mv.code || 'UNKNOWN')); return { ok: false, matched: true, code: mv.code || 'UNKNOWN' }; }
      } catch (e) { pushHist(task, 'mark_verified_error'); return { ok: false, matched: true, code: 'MARK_VERIFIED_ERROR' }; }
    }
    task.state = 'PAYMENT_VERIFIED';
    pushHist(task, 'payment_verified');
    const iss = attemptIssue(task, raw, t);
    return { ok: !!iss.ok, matched: true, issued: !!iss.ok, code: iss.code || null };
  }

  // ---- ③ PAYMENT_VERIFIED 但未发钥 → 补调 issueKeyIfVerified ----
  // （崩溃夹在核验与发钥之间的恢复；已发过则 issue 侧幂等返回原钥。）
  function attemptIssue(task, raw, t) {
    task.attempts = (task.attempts || 0) + 1;
    if (typeof orders.issueKeyIfVerified !== 'function') {
      pushHist(task, 'issue_unavailable');
      return { ok: false, code: 'ISSUE_UNAVAILABLE' };
    }
    let iss = null;
    try { iss = orders.issueKeyIfVerified(task.orderId, 'pay-verify-queue', t); } catch (e) {
      pushHist(task, 'issue_error');
      return { ok: false, code: 'ISSUE_ERROR' };
    }
    if (iss && iss.ok) {
      task.state = 'DONE';
      pushHist(task, 'issued');
      safeLog({ ev: 'pay-verify-issued', queueId: task.queueId, orderId: task.orderId, keyId: iss.keyId || null, duplicated: !!iss.duplicated });
      return { ok: true, keyId: iss.keyId || null, duplicated: !!iss.duplicated };
    }
    pushHist(task, 'issue_failed:' + ((iss && iss.code) || 'UNKNOWN'));
    return { ok: false, code: (iss && iss.code) || 'UNKNOWN' };
  }

  // 同步单步：按任务当前态（先以订单 payState 同步）各走一步。
  function tick(nowMs) {
    const t = Number.isFinite(nowMs) ? nowMs : now();
    reconcileOrders(t);
    let changed = 0;
    for (const task of Object.values(store.tasks)) {
      if (task.state === 'DONE' || task.state === 'ESCALATED') continue;
      const before = JSON.stringify(task);
      const raw = getRaw(task.orderId);
      if (!raw) { pushHist(task, 'order_missing'); if (JSON.stringify(task) !== before) changed++; continue; }
      if (raw.keyId) { task.state = 'DONE'; pushHist(task, 'issued'); if (JSON.stringify(task) !== before) changed++; continue; }
      if (raw.status === 'cancelled') { pushHist(task, 'order_cancelled'); if (JSON.stringify(task) !== before) changed++; continue; }
      // 以订单 payState 同步任务态（视觉预审/核验由 decide 与 worker 写订单侧）。
      const ps = raw.payState;
      if (ps === 'PROOF_MATCHED' && (task.state === 'PROOF_SUBMITTED' || task.state === 'AWAITING_VISUAL' || task.state === 'NEEDS_HUMAN')) {
        task.state = 'PROOF_MATCHED'; pushHist(task, 'proof_matched');
      } else if (ps === 'PAYMENT_VERIFIED' && task.state !== 'DONE') {
        task.state = 'PAYMENT_VERIFIED'; pushHist(task, 'payment_verified');
      } else if (ps === 'PAYMENT_UNVERIFIED' && (task.state === 'PROOF_MATCHED' || task.state === 'AWAITING_VISUAL' || task.state === 'PROOF_SUBMITTED')) {
        task.state = 'PAYMENT_UNVERIFIED'; pushHist(task, 'payment_unverified');
      } else if (ps === 'KEY_ISSUED' || ps === 'COMPLETED') {
        task.state = 'DONE'; pushHist(task, 'issued');
      }
      if (task.state === 'PROOF_SUBMITTED') {
        const ageSec = (t - task.createdAt) / 1000;
        if (ageSec >= thresholds.receiptSec) runPrecheck(task, raw, t);
      } else if (task.state === 'PROOF_MATCHED') {
        attemptLedgerMatch(task, raw, t, true);
      } else if (task.state === 'PAYMENT_VERIFIED') {
        attemptIssue(task, raw, t);
      }
      if (JSON.stringify(task) !== before) changed++;
    }
    if (changed) save();
    return { ok: true, changed };
  }

  // 台账新到后重跑 PAYMENT_UNVERIFIED / PROOF_MATCHED 的单（按订单
  // payState 选单，不按任务态——ESCALATED 的单也在此列）。命中则
  // 核验＋发钥；未命中不升级，留待 tick 按龄处理。
  function retryUnverified(nowMs) {
    const t = Number.isFinite(nowMs) ? nowMs : now();
    const results = [];
    let issued = 0;
    for (const task of Object.values(store.tasks)) {
      if (task.state === 'DONE') continue;
      const raw = getRaw(task.orderId);
      if (!raw || raw.status === 'cancelled') continue;
      if (raw.payState !== 'PROOF_MATCHED' && raw.payState !== 'PAYMENT_UNVERIFIED') continue;
      if (task.state === 'PROOF_SUBMITTED' || task.state === 'AWAITING_VISUAL' || task.state === 'NEEDS_HUMAN') {
        task.state = 'PROOF_MATCHED'; pushHist(task, 'proof_matched');
      } else if (task.state === 'PAYMENT_VERIFIED') {
        const iss = attemptIssue(task, raw, t);
        results.push({ orderId: task.orderId, matched: true, issued: !!iss.ok });
        if (iss.ok) issued++;
        continue;
      }
      const r = attemptLedgerMatch(task, raw, t, false);
      results.push({ orderId: task.orderId, matched: !!r.matched, issued: !!r.issued });
      if (r.issued) issued++;
    }
    if (results.length) save();
    return { ok: true, retried: results.length, issued, results };
  }

  let timer = null;
  function startWorker(intervalMs) {
    if (timer) return { ok: true, running: true };
    const iv = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 5000;
    timer = setInterval(() => {
      try { tick(); } catch (e) { safeLog({ ev: 'pay-verify-tick-error', err: String(e && e.message || e) }); }
    }, iv);
    if (timer && timer.unref) timer.unref();
    return { ok: true, running: true };
  }
  function stopWorker() {
    if (timer) { clearInterval(timer); timer = null; }
    return { ok: true, running: false };
  }

  return {
    filePath: file,
    thresholds,
    enqueue, tick, startWorker, stopWorker, getTask, retryUnverified, listTasks,
  };
}

module.exports = { createPayVerifyQueue };
