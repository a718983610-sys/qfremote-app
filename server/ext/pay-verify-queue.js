'use strict';
// 到账核验队列（V2 方案 B）：待核销订单轮询匹配台账。
// 只做「匹配标记」，不做裁定——订单裁定仍走助手一审/站长二审通道。
// 匹配成功：台账 markMatched＋订单记录 payVerified 标记（一号一钥）。
// 持续不匹配：按 tries 指数退避，达到阈值经 notify 进助手待审事件（异常单），
// 订单本身留在队列继续重试。enqueue 按单去重；retryUnverified 立即跑一轮。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const NOTIFY_AFTER_TRIES = 40;

function createPayVerifyQueue({ dir, orders, ledger, log = () => {}, notify = () => {}, clock = Date.now }) {
  if (!orders || typeof orders.getRaw !== 'function' || !ledger || typeof ledger.findUnmatched !== 'function') {
    throw new TypeError('pay-verify-queue requires orders and ledger instances');
  }
  const file = path.join(dir, 'pay-verify-queue.json');
  let items = {}; // queueId -> {queueId, orderId, enqueuedAt, lastTryAt, tries, nextAt, notified}
  function load() { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && j.items) items = j.items; } catch (e) { items = {}; } }
  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ items }));
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (e) {}
  }
  load();

  let workerTimer = null;
  let running = false;

  function enqueue(o, now) {
    if (!o || typeof o.id !== 'string') return { ok: false, code: 'VALIDATION' };
    if (o.status !== 'reviewing' || !o.stage) return { ok: false, code: 'BAD_STATE' }; // 只在审核中核验
    const exist = Object.values(items).find((it) => it.orderId === o.id);
    if (exist) { exist.lastTryAt = null; exist.nextAt = now != null ? now : clock(); exist.tries = exist.tries; save(); return { ok: true, exists: true, queueId: exist.queueId }; }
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
    const cand = (typeof o.orderNo === 'string' && o.orderNo) && Number.isFinite(o.amount) && ['wechat', 'alipay'].includes(o.method)
      ? ledger.byOrderNo(o.method, o.orderNo) || ledger.findUnmatched(o.method, o.amount, now)
      : null;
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
    if (!matched) { it.tries += 1; it.lastTryAt = now; it.nextAt = now + 30000; save(); return; }
    o.payVerified = { at: now, ledgerEntryId: cand.id, amount: cand.amount, method: cand.method };
    removeItem(it);
    log({ ev: 'pay-verify-matched', orderId: o.id, ledgerId: cand.id, amount: cand.amount });
  }

  function tick(now, opts) {
    if (running) return; // 单飞：轮询与立即重试不并发
    running = true;
    try {
      const at = now != null ? now : clock();
      const force = !!(opts && opts.force);
      for (const it of Object.values(items)) if (force || it.nextAt <= at) tryOne(it, at);
    } finally { running = false; }
  }

  function retryUnverified(now) { tick(now, { force: true }); }

  function startWorker(intervalMs) {
    if (workerTimer) return;
    workerTimer = setInterval(() => tick(), intervalMs);
    if (workerTimer.unref) workerTimer.unref();
    log({ ev: 'pay-verify-worker-started', intervalMs });
  }

  function stopWorker() { if (workerTimer) { clearInterval(workerTimer); workerTimer = null; } }

  return Object.freeze({ enqueue, retryUnverified, startWorker, stopWorker, _file: file, _items: () => Object.values(items).map((x) => ({ ...x })), _tick: tick });
}

module.exports = { createPayVerifyQueue };
