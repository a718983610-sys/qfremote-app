'use strict';
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPayLedger } = require('./pay-ledger');
const { createPayVerifyQueue } = require('./pay-verify-queue');
const { payVerifyRouteHandlers } = require('./pay-verify-routes');
const { createInstantReview } = require('./instant-review');
const { createShotRetention } = require('./pay-shot-retention');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-payv-'));
  let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

  // ===== pay-ledger =====
  const ledger = createPayLedger({ dir });
  const a1 = ledger.add({ method: 'wechat', orderNo: 'WX-001', amount: 9.9 }, 'admin', 1000);
  ok(a1.ok && a1.entry.id, 'ledger add');
  const a1b = ledger.add({ method: 'wechat', orderNo: 'WX-001', amount: 9.9 }, 'admin', 2000);
  ok(a1b.ok && a1b.exists && a1b.entry.id === a1.entry.id, 'ledger dedupe same no');
  ok(ledger.add({ method: 'alipay', orderNo: 'WX-001', amount: 9.9 }, 'admin', 2000).ok, 'same no diff method ok');
  ok(!ledger.add({ method: 'wechat', orderNo: '', amount: 9.9 }, 'x', 1).ok, 'ledger empty no rejected');
  ok(!ledger.add({ method: 'wechat', orderNo: 'X-1', amount: -1 }, 'x', 1).ok, 'ledger bad amount rejected');
  ok(!ledger.add({ method: 'paypal', orderNo: 'X-2', amount: 1 }, 'x', 1).ok, 'ledger bad method rejected');
  const u = ledger.findUnmatched('wechat', 9.9, 5000);
  ok(u && u.orderNo === 'WX-001', 'findUnmatched');
  ok(ledger.markMatched(u.id, 'pay_aaa', 6000), 'mark matched');
  ok(!ledger.markMatched(u.id, 'pay_bbb', 7000), 'one entry one order');
  ok(ledger.byOrderNo('wechat', 'WX-001').matchedOrderId === 'pay_aaa', 'matched persisted');
  const l2 = createPayLedger({ dir }); // 新实例同一文件
  ok(l2.byOrderNo('wechat', 'WX-001') && l2.byOrderNo('wechat', 'WX-001').matchedOrderId === 'pay_aaa', 'cross-instance file shared');
  ok(l2.add({ method: 'alipay', orderNo: 'ZFB-1', amount: 2 }, 'admin', 8000).ok, 'cross-instance add');
  ok(ledger.reload() && ledger.byOrderNo('alipay', 'ZFB-1'), 'reload sees other instance write');
  ok(ledger.markMatched(l2.byOrderNo('alipay', 'ZFB-1').id, null, 9000) && ledger.byOrderNo('alipay', 'ZFB-1').matchedOrderId === null, 'rollback null clear');

  // ===== pay-verify-queue =====
  {
    const fakeOrders = {
      orders: { pay_a: { id: 'pay_a', status: 'reviewing', stage: 2, method: 'wechat', orderNo: 'WX-Q', amount: 9.9 } },
      getRaw: (id) => fakeOrders.orders[id] || null,
    };
    const l = createPayLedger({ dir });
    const notified = [];
    const q = createPayVerifyQueue({ dir, orders: fakeOrders, ledger: l, notify: (e) => notified.push(e) });
    ok(q.enqueue(fakeOrders.orders.pay_a, 1000).ok, 'enqueue');
    q.retryUnverified(2000);
    ok(!fakeOrders.orders.pay_a.payVerified, 'no match yet');
    ok(q._items().length === 1 && q._items()[0].tries === 1, 'tried once, kept');
    l.add({ method: 'wechat', orderNo: 'WX-Q', amount: 9.9 }, 'admin', 3000);
    q.retryUnverified(4000);
    ok(!!fakeOrders.orders.pay_a.payVerified, 'matched after ledger add');
    ok(q._items().length === 0, 'item removed on match');
    ok(l.byOrderNo('wechat', 'WX-Q').matchedOrderId === 'pay_a', 'ledger marked by queue');
    // 非审核中订单：入队拒绝 / 已在队则丢弃
    fakeOrders.orders.pay_b = { id: 'pay_b', status: 'pending_pay', stage: null, method: 'wechat', orderNo: 'WX-002', amount: 2 };
    ok(!q.enqueue(fakeOrders.orders.pay_b, 5000).ok, 'not-reviewing refused');
  }
  // 持续不匹配 → 指数退避 → 阈值后 notify 一次
  {
    let fakeNow = 0;
    const fakeOrders = { orders: { pay_c: { id: 'pay_c', status: 'reviewing', stage: 1, method: 'alipay', orderNo: 'NOPE-1', amount: 6 } }, getRaw: (id) => fakeOrders.orders[id] || null };
    const l = createPayLedger({ dir });
    const notified = [];
    const q = createPayVerifyQueue({ dir, orders: fakeOrders, ledger: l, notify: (e) => notified.push(e), clock: () => fakeNow });
    q.enqueue(fakeOrders.orders.pay_c, 0);
    for (let i = 0; i < 45; i++) { fakeNow += 400000; q._tick(); }
    ok(notified.length === 1 && notified[0].orderId === 'pay_c', 'notify once after threshold');
    ok(q._items()[0].tries >= 40, 'kept retrying');
  }

  // ===== pay-verify-routes =====
  {
    const fakeOrders = { orders: { pay_r: { id: 'pay_r', username: 'bob', status: 'reviewing', stage: 2, method: 'wechat', orderNo: 'WX-R', amount: 9.9, submittedAt: 1 } }, getRaw: (id) => fakeOrders.orders[id] || null };
    const l = createPayLedger({ dir });
    const retried = [];
    const q = { retryUnverified: (now) => retried.push(now) };
    const responses = [];
    const sendJson = (res, code, obj) => { responses.push({ code, obj }); return obj; };
    const h = payVerifyRouteHandlers({ orders: fakeOrders, ledger: l, queue: q, sendJson, isAdmin: (a) => a && a.user === 'admin@qf.local' });
    h.getPayStatus({}, {}, { id: 'pay_r' }, null, { user: 'bob' });
    ok(responses.at(-1).code === 200 && responses.at(-1).obj.msg === '到账核验中', 'buyer own status');
    h.getPayStatus({}, {}, { id: 'pay_r' }, null, { user: 'eve' });
    ok(responses.at(-1).code === 404, 'stranger 404');
    h.confirmReceipt({}, {}, {}, { orderId: 'pay_r' }, { user: 'bob' });
    ok(responses.at(-1).code === 403, 'non-admin confirm 403');
    h.confirmReceipt({}, {}, {}, { orderId: 'pay_r', orderNo: 'WX-R' }, { user: 'admin@qf.local' });
    ok(responses.at(-1).code === 200 && responses.at(-1).obj.entryId, 'admin confirm adds entry');
    ok(retried.length >= 1, 'confirm triggers retry');
    h.importBill({}, {}, {}, { csvText: '金额,商户单号,收支类型\n9.9,WX-R,收入\n', method: 'wechat' }, { user: 'admin@qf.local' });
    ok(responses.at(-1).code === 200 && responses.at(-1).obj.imported === 0, 'dup entry counted as skipped');
    h.importBill({}, {}, {}, { csvText: '金额,商户单号,收支类型\n2,WX-NEW,收入\n', method: '' }, { user: 'admin@qf.local' });
    ok(responses.at(-1).code === 200 && responses.at(-1).obj.imported === 0, 'no method refused');
    h.importBill({}, {}, {}, { csvText: '金额,商户单号,收支类型\n2,WX-NEW,收入\n', method: 'wechat' }, { user: 'admin@qf.local' });
    ok(responses.at(-1).code === 200 && responses.at(-1).obj.imported === 1, 'csv import ok');
    h.listLedger({}, {}, {}, null, { user: 'admin@qf.local' });
    ok(responses.at(-1).code === 200 && Array.isArray(responses.at(-1).obj.entries), 'ledger list');
  }

  // ===== instant-review =====
  {
    const state = { decided: [], events: [] };
    const order = { id: 'pay_ir', username: 'carol', status: 'reviewing', stage: 1, method: 'wechat', orderNo: 'WX-IR', amount: 18, plan: 'p18' };
    const fakeOrders = {
      getRaw: (id) => (id === order.id ? { ...order, payVerified: order.payVerified || undefined } : null),
      decide: (id, decision, actor, now, hooks) => {
        state.decided.push({ id, decision, actor, hooks });
        order.status = 'completed'; order.stage = null;
        return { ok: true, order };
      },
    };
    const l = createPayLedger({ dir });
    const ir = createInstantReview({ payOrders: fakeOrders, reviewEvents: { enqueue: (t, id, v) => state.events.push({ t, id, v }) }, lic: { state: () => ({}) } });
    ok((await ir.tryReview('pay_ir', { ledger: l })).code === 'NO_MATCH', 'no ledger -> no decision');
    ok(state.decided.length === 0, 'decide not called without ledger');
    l.add({ method: 'wechat', orderNo: 'WX-IR', amount: 18 }, 'admin', 1000);
    const r = await ir.tryReview('pay_ir', { ledger: l });
    ok(r.ok === true && r.code === 'APPROVED', 'approve on exact match');
    ok(state.decided.length === 1 && state.decided[0].decision === 'approve' && state.decided[0].hooks.expectStage === 1, 'decide stage1 approve');
    ok(l.byOrderNo('wechat', 'WX-IR').matchedOrderId === 'pay_ir', 'ledger marked');
    ok(state.events.length === 2 && state.events[0].t === 'order' && state.events[1].t === 'owner_notice', 'review event + owner notice enqueued (补改线3 W-055)');
    // 已裁定订单不再秒审
    const r2 = await ir.tryReview('pay_ir', { ledger: l });
    ok(r2.code === 'SKIP', 'completed order skipped');
    // 台账已被他单核销 → 不得放行
    const order2 = { id: 'pay_ir2', username: 'dave', status: 'reviewing', stage: 1, method: 'alipay', orderNo: 'ZFB-IR', amount: 2 };
    const fakeOrders2 = { getRaw: (id) => (id === order2.id ? order2 : null), decide: () => ({ ok: true }) };
    const l3 = createPayLedger({ dir });
    l3.add({ method: 'alipay', orderNo: 'ZFB-IR', amount: 2 }, 'admin', 1000);
    l3.markMatched(l3.byOrderNo('alipay', 'ZFB-IR').id, 'pay_other', 2000);
    const ir2 = createInstantReview({ payOrders: fakeOrders2, reviewEvents: null, lic: { state: () => ({}) } });
    ok((await ir2.tryReview('pay_ir2', { ledger: l3 })).code === 'NO_MATCH', 'consumed ledger not reused');
  }

  // ===== pay-shot-retention =====
  {
    const r = createShotRetention({ orders: { listRecent: () => [] }, retentionDays: 180 });
    const s = r.sweep(Date.now());
    ok(s.ok === false && s.code === 'PAUSED', 'retention sweep paused honest');
  }

  console.log(`pay-verify-modules tests PASS ${n}/${n}`);
})().catch((e) => { console.error(e); process.exit(1); });
