'use strict';
// 到账核验队列（V2 方案 B）：待核销订单轮询匹配台账。
// 只做「匹配标记」，不做裁定——订单裁定仍走助手一审/站长二审通道。
// 匹配成功：台账 markMatched＋订单记录 payVerified 标记（一号一钥）。
// 持续不匹配：按 tries 指数退避，达到阈值经 notify 进助手待审事件（异常单），
// 订单本身留在队列继续重试。enqueue 按单去重；retryUnverified 立即跑一轮。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exactReceipt } = require('./pay-ledger');

const NOTIFY_AFTER_TRIES = 40;

function createPayVerifyQueue({ dir, orders, ledger, log = () => {}, notify = () => {}, clock = Date.now }) {
  if (!orders || typeof orders.getRaw !== 'function' || !ledger || typeof ledger.byOrderNo !== 'function' || typeof ledger.reload !== 'function') {
    throw new TypeError('pay-verify-queue requires orders and ledger instances');
  }
  const file = path.join(dir, 'pay-verify-queue.json');
  let items = {}; // queueId -> {queueId, orderId, enqueuedAt, lastTryAt, tries, nextAt, notified}
  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!j || !j.items || typeof j.items !== 'object' || Array.isArray(j.items) ||
          !Object.entries(j.items).every(([key, it]) => it && it.queueId === key && typeof it.orderId === 'string' &&
            it.orderId && Number.isSafeInteger(it.tries) && it.tries >= 0 && Number.isFinite(it.nextAt))) {
        throw new Error('invalid-queue');
      }
      items = j.items;
      return true;
    } catch (e) {
      if (e.code === 'ENOENT') { items = {}; return true; }
      log({ ev: 'pay-verify-queue-read-failed', code: e.code || 'INVALID_QUEUE' });
      return false; // 不以空队列覆盖坏文件，人工修复后重启
    }
  }
  let ready = load();
  function save() {
    const tmp = file + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify({ items }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      ready = load(); // 丢弃未提交的内存变更；已核销的台账可以安全重试
      throw e;
    }
  }

  let workerTimer = null;
  let running = false;

  function enqueue(o, now) {
    if (!ready) return { ok: false, code: 'PAY_QUEUE_UNAVAILABLE' };
    if (!o || typeof o.id !== 'string') return { ok: false, code: 'VALIDATION' };
    if (o.status !== 'reviewing' || !o.stage) return { ok: false, code: 'BAD_STATE' }; // 只在审核中核验
    const exist = Object.values(items).find((it) => it.orderId === o.id);
    if (exist) { exist.lastTryAt = null; exist.nextAt = now != null ? now : clock(); save(); return { ok: true, exists: true, queueId: exist.queueId }; }
    const it = {
      queueId: 'pvq_' + crypto.randomBytes(8).toString('hex'),
      orderId: o.id, enqueuedAt: now != null ? now : clock(), lastTryAt: null,
      tries: 0, nextAt: now != null ? now : clock(), notified: false,
    };
    items[it.queueId] = it; save();
    log({ ev: 'pay-verify-enqueue', orderId: o.id, queueId: it.queueId });
    return { ok: true, queueId: it.queueId };
  }

  function removeItem(it) { delete items[it.queueId]; save(); }

  // 单条尝试：订单须在审且金额方式齐全 → 找未核销台账 → 命中即标记。
  function tryOne(it, now) {
    const o = orders.getRaw(it.orderId);
    if (!o) { removeItem(it); log({ ev: 'pay-verify-dropped', queueId: it.queueId, orderId: it.orderId, reason: 'order-missing' }); return; }
    if (o.status !== 'reviewing' || !o.stage) { removeItem(it); log({ ev: 'pay-verify-dropped', queueId: it.queueId, orderId: it.orderId, reason: 'not-reviewing' }); return; }
    const cand = exactReceipt(ledger, o);
    if (!cand) {
      it.tries += 1; it.lastTryAt = now;
      it.nextAt = now + Math.min(5 * 60 * 1000, 5000 * Math.pow(2, Math.min(it.tries, 6)));
      if (it.tries >= NOTIFY_AFTER_TRIES && !it.notified) {
        it.notified = true;
        try { notify({ orderId: o.id, queueId: it.queueId, reason: 'unmatched-after-' + it.tries }); } catch (e) {}
      }
      save();
      return;
    }
    const matched = ledger.markMatched(cand.id, o.id, now);
    if (!matched) { it.tries += 1; it.lastTryAt = now; it.nextAt = now + 30000; save(); return false; }
    // 仅为当前进程的兼容缓存；买家查单以已落盘的同单台账为准。
    o.payVerified = { at: cand.matchedAt ?? now, ledgerEntryId: cand.id, amount: cand.amount, method: cand.method };
    removeItem(it);
    log({ ev: 'pay-verify-matched', orderId: o.id, ledgerId: cand.id, amount: cand.amount });
  }

  function tick(now, opts) {
    if (!ready || running) return false; // 单飞：轮询与立即重试不并发
    running = true;
    try {
      const at = now != null ? now : clock();
      const force = !!(opts && opts.force);
      const due = Object.values(items).filter((it) => force || it.nextAt <= at);
      if (!due.length) return true;
      // 上游订单或台账无法读取时保留队列，不得把不可用当作「订单不存在」。
      if ((orders.healthy && !orders.healthy()) || !ledger.reload()) return false;
      let ok = true;
      for (const it of due) if (tryOne(it, at) === false) ok = false;
      return ok;
    } finally { running = false; }
  }

  function retryUnverified(now) { return tick(now, { force: true }); }

  function startWorker(intervalMs) {
    if (workerTimer) return;
    workerTimer = setInterval(() => {
      try { tick(); } catch (e) { log({ ev: 'pay-verify-tick-failed', code: e.code || 'IO' }); }
    }, intervalMs);
    if (workerTimer.unref) workerTimer.unref();
    log({ ev: 'pay-verify-worker-started', intervalMs });
  }

  function stopWorker() { if (workerTimer) { clearInterval(workerTimer); workerTimer = null; } }

  function pending(orderId) { return ready && Object.values(items).some((it) => it.orderId === orderId); }

  return Object.freeze({ enqueue, pending, retryUnverified, startWorker, stopWorker, _file: file, _items: () => Object.values(items).map((x) => ({ ...x })), _tick: tick });
}

module.exports = { createPayVerifyQueue };
