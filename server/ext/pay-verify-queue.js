'use strict';
// 到账核验队列（V2 方案 B，2026-12-13 补入仓）：提交付款凭证 → 入队，
// worker 周期对账（台账订单号+金额命中 → 自动二审通过完成发钥）；
// 多次未命中转助手事件提醒（notify），订单仍在队列重试，不丢单。
// 队列按 orderId 去重；终态订单在轮询时自动出队。
const fs = require('fs');
const path = require('path');

function createPayVerifyQueue({ dir, orders, ledger, log, notify }) {
  const file = path.join(dir, 'pay-verify-queue.json');
  const lg = log || (() => {});
  const ESCALATE_TRIES = 60; // worker 5s 间隔下 ≈5 分钟未命中即提醒站长，订单继续重试
  function load() {
    try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v.items) ? v.items : []; }
    catch (e) { return []; }
  }
  function save(items) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ items })); }
    catch (e) { try { lg({ ev: 'pay-queue-save-failed', err: String(e && e.message) }); } catch (e2) {} }
  }
  function enqueue(o, now) {
    if (!o || !o.id) return { ok: false };
    const items = load();
    if (items.some((i) => i.orderId === o.id)) return { ok: true, queued: false };
    items.push({ orderId: o.id, username: o.username, enqueuedAt: now, tries: 0, lastError: null, escalated: false });
    save(items);
    try { lg({ ev: 'pay-queue-enqueued', orderId: o.id }); } catch (e) {}
    return { ok: true, queued: true };
  }
  function remove(orderId) {
    const items = load().filter((i) => i.orderId !== orderId);
    save(items);
  }
  function stateOf(orderId) { return load().find((x) => x.orderId === orderId) || null; }
  // 轮询对账：命中 → orders.decide('approve', 'pay-verify', {expectStage:2}) →
  // noteProofMatched 落标记 → 出队；未命中累计 tries，到阈值转人工提醒。
  function retryUnverified(now) {
    const items = load();
    if (!items.length) return { ok: true, processed: 0, matched: 0, escalated: 0, pending: 0 };
    let processed = 0, matched = 0, escalated = 0;
    const keep = [];
    for (const it of items) {
      const o = orders.getRaw(it.orderId);
      if (!o || o.status === 'cancelled' || o.status === 'rejected' || o.status === 'completed') continue; // 终态/不存在：出队
      processed++;
      if (o.status === 'reviewing' && o.stage === 2 && !o.review2) {
        const m = ledger.findMatches(o);
        if (m) {
          const d = orders.decide(o.id, 'approve', 'pay-verify', now, { expectStage: 2 });
          if (d.ok) {
            matched++;
            try { orders.noteProofMatched(o.id, now); } catch (e) {}
            try { lg({ ev: 'pay-queue-matched', orderId: o.id, matchLevel: m.matchLevel }); } catch (e) {}
            continue; // 已核验完成：出队
          }
          it.tries++; it.lastError = d.code || 'DECIDE_FAILED';
        } else { it.tries++; it.lastError = 'NO_MATCH'; }
      } else { it.tries++; it.lastError = 'NOT_STAGE2'; }
      if (it.tries >= ESCALATE_TRIES && !it.escalated) {
        it.escalated = true; escalated++;
        try { if (notify) notify({ orderId: o.id, reason: 'pay-verify-unmatched', queueId: it.orderId, tries: it.tries }); } catch (e) {}
      }
      keep.push(it);
    }
    save(keep);
    try { lg({ ev: 'pay-queue-retry', processed, matched, escalated, pending: keep.length }); } catch (e) {}
    return { ok: true, processed, matched, escalated, pending: keep.length };
  }
  let worker = null;
  function startWorker(intervalMs) {
    if (worker) return worker;
    worker = setInterval(() => { try { retryUnverified(Date.now()); } catch (e) {} }, Math.max(1000, Number(intervalMs) || 5000));
    if (worker.unref) worker.unref();
    return worker;
  }
  function stopWorker() { if (worker) { clearInterval(worker); worker = null; } }
  return { enqueue, remove, stateOf, retryUnverified, startWorker, stopWorker, _file: file };
}
module.exports = { createPayVerifyQueue };
