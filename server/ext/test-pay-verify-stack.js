'use strict';
// V2 可信到账核验整栈验收（2026-12-13 补入仓）：orders-core 钩子 + 秒审 +
// 台账 + 队列 + 路由 + 截图保留。全用真实 license-core（临时目录）。
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLicenseCore } = require('./license-core');
const { createOrdersCore } = require('./orders-core');
const { createPayLedger } = require('./pay-ledger');
const { createPayVerifyQueue } = require('./pay-verify-queue');
const { createInstantReview } = require('./instant-review');
const { payVerifyRouteHandlers } = require('./pay-verify-routes');
const { createShotRetention } = require('./pay-shot-retention');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'payv2-'));
const log = () => {};
const lic = createLicenseCore({ dir, allowEmptyState: true, mirrorFile: path.join(dir, 'mirror.json') });
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false, testUsers: ['u1', 'u2', 'u3'], shotPayEnabled: true }));
const payOrders = createOrdersCore({ dir, lic, log });
const payLedger = createPayLedger({ dir, log });
const notified = [];
const payQueue = createPayVerifyQueue({ dir, orders: payOrders, ledger: payLedger, log, notify: (e) => notified.push(e) });
const instantReview = createInstantReview({ payOrders, reviewEvents: null, lic, log, licDir: dir, extDir: dir });
const retention = createShotRetention({ orders: payOrders, log, retentionDays: 180 });
const ADMIN = { user: 'owner@qfremote', siteadmin: 4294967295 };
const isAdmin = (a) => !!a && a.user === ADMIN.user;
const routes = payVerifyRouteHandlers({ orders: payOrders, ledger: payLedger, queue: payQueue, log, sendJson: (res, code, obj) => { res._code = code; res._json = obj; }, readJsonBody: null, isAdmin });

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const T0 = Date.now();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const shot64 = PNG.toString('base64');

// 钩子接线（server.js 装配口径）
let submittedHook = 0, matchedHook = 0;
payOrders.setPayVerifyHooks({
  onProofSubmitted: (o, now) => { submittedHook++; payQueue.enqueue(o, now); },
  onProofMatched: (o, now) => { matchedHook++; payQueue.retryUnverified(now); },
});

(async () => {
  // ---------- A：秒审 + 台账命中自动二审 ----------
  const c1 = payOrders.createOrder('u1', 'd30', 'wechat', T0);
  ok(c1.ok && c1.order.amount > 0, 'A1 建单');
  const s1 = payOrders.submitShot('u1', c1.order.id, { orderNo: '12345678', imageBase64: shot64 }, T0 + 1000);
  ok(s1.ok && submittedHook === 1 && payQueue.stateOf(c1.order.id) != null, 'A2 提交凭证→钩子→入队');
  const ir1 = instantReview.tryReview(c1.order.id, T0 + 2000);
  ok(ir1.decided === true && ir1.decision === 'approve', 'A3 纯数字单号秒审通过');
  const o1 = payOrders.getRaw(c1.order.id);
  ok(o1.stage === 2 && o1.keyId && o1.review1 && o1.review1.by === 'instant-review', 'A4 一审通过发钥进二审');
  const r1 = payQueue.retryUnverified(T0 + 3000);
  ok(r1.matched === 0 && r1.pending === 1, 'A5 台账空：未命中仍在队');
  const b1 = payLedger.addBill({ orderNo: '12345678', amount: c1.order.amount }, T0 + 4000, 'owner@qfremote');
  ok(b1.ok, 'A6 台账入账');
  const r2 = payQueue.retryUnverified(T0 + 5000);
  const o1b = payOrders.getRaw(c1.order.id);
  ok(r2.matched === 1 && o1b.status === 'completed' && o1b.review2 && o1b.review2.by === 'pay-verify' && !!o1b.proofMatchedAt && matchedHook >= 1, 'A7 台账命中→自动二审完成+标记');

  // ---------- B：非纯数字单号转人工 + 未命中升级提醒 ----------
  const c2 = payOrders.createOrder('u2', 'd30', 'alipay', T0);
  const s2 = payOrders.submitShot('u2', c2.order.id, { orderNo: 'TX-20261213-0001', imageBase64: shot64 }, T0 + 1000);
  ok(s2.ok, 'B1 提交（字母单号）');
  const ir2 = instantReview.tryReview(c2.order.id, T0 + 2000);
  ok(ir2.decided === false && ir2.reason === 'orderNo-not-machine-verifiable', 'B2 非纯数字转人工');
  // 人工一审通过后仍未命中 → 60 次后升级提醒
  const m1 = payOrders.decide(c2.order.id, 'approve', 'tester', T0 + 3000, { expectStage: 1 });
  ok(m1.ok && payOrders.getRaw(c2.order.id).stage === 2, 'B3 人工一审通过进二审');
  for (let i = 0; i < 61; i++) payQueue.retryUnverified(T0 + 4000 + i);
  ok(notified.some((e) => e.orderId === c2.order.id && e.reason === 'pay-verify-unmatched'), 'B4 未命中转助手提醒');
  const o2 = payOrders.getRaw(c2.order.id);
  ok(o2.status === 'reviewing' && o2.stage === 2 && !o2.review2, 'B5 提醒后订单仍在队重试');
  payLedger.addBill({ orderNo: 'TX-20261213-0001', amount: c2.order.amount }, T0 + 5000);
  const r3 = payQueue.retryUnverified(T0 + 6000);
  ok(r3.matched === 1 && payOrders.getRaw(c2.order.id).status === 'completed', 'B6 补账后自动完成（订单号归一化匹配）');

  // ---------- C：金额不符不自动通过 ----------
  const c3 = payOrders.createOrder('u3', 'd30', 'wechat', T0);
  payOrders.submitShot('u3', c3.order.id, { orderNo: '87654321', imageBase64: shot64 }, T0 + 1000);
  instantReview.tryReview(c3.order.id, T0 + 2000);
  payLedger.addBill({ orderNo: '87654321', amount: c3.order.amount + 1 }, T0 + 3000);
  const r4 = payQueue.retryUnverified(T0 + 4000);
  ok(r4.matched === 0 && payOrders.getRaw(c3.order.id).status === 'reviewing', 'C1 金额不符不自动通过');
  payLedger.addBill({ orderNo: '87654321', amount: c3.order.amount }, T0 + 5000);
  const r5 = payQueue.retryUnverified(T0 + 6000);
  ok(r5.matched === 1 && payOrders.getRaw(c3.order.id).status === 'completed', 'C2 金额相符自动通过');

  // ---------- D：路由处理器 ----------
  const rGet = { _code: 0, _json: null };
  routes.getPayStatus({}, rGet, { id: c1.order.id }, null, { user: 'u1' });
  ok(rGet._code === 200 && rGet._json.verify.matched === true, 'D1 本人查支付状态');
  const rOther = { _code: 0, _json: null };
  routes.getPayStatus({}, rOther, { id: c1.order.id }, null, { user: 'u9' });
  ok(rOther._code === 404, 'D2 他人订单 404');
  const rForbid = { _code: 0, _json: null };
  routes.confirmReceipt({}, rForbid, {}, { id: c1.order.id }, { user: 'u1' });
  ok(rForbid._code === 403, 'D3 非站长确认被拒');
  const c4 = payOrders.createOrder('u1', 'd7', 'alipay', T0);
  payOrders.submitShot('u1', c4.order.id, { orderNo: '11112222', imageBase64: shot64 }, T0 + 1000);
  payOrders.decide(c4.order.id, 'approve', 'tester', T0 + 2000, { expectStage: 1 });
  const rAdmin = { _code: 0, _json: null };
  routes.confirmReceipt({}, rAdmin, {}, { id: c4.order.id }, ADMIN);
  ok(rAdmin._code === 200 && rAdmin._json.ok && payOrders.getRaw(c4.order.id).status === 'completed', 'D4 站长确认到账完成');
  const rLed = { _code: 0, _json: null };
  routes.listLedger({}, rLed, {}, null, ADMIN);
  ok(rLed._code === 200 && Array.isArray(rLed._json.bills) && rLed._json.bills.length >= 3, 'D5 台账列表');
  const csvText = '交易时间,交易类型,交易对方,商品,收/支,金额,支付方式,当前状态,交易单号,商户单号\n2026-12-13 10:00:00,转账,买家A,无,收入,9.90,零钱,支付成功,99998888,ORD-1\n2026-12-13 10:01:00,消费,商户B,购物,支出,5.00,零钱,支付成功,12312312,ORD-2';
  const rCsv = { _code: 0, _json: null };
  routes.importBill({}, rCsv, {}, { csvText }, ADMIN);
  ok(rCsv._code === 200 && rCsv._json.added === 1 && rCsv._json.skipped === 1, 'D6 CSV 只导入收入行');

  // ---------- E：截图保留（逻辑真实现，排程按 SECTION16-01 由上层停用） ----------
  const c5 = payOrders.createOrder('u1', 'd30', 'wechat', T0 - 200 * 86400000);
  payOrders.submitShot('u1', c5.order.id, { orderNo: '33334444', imageBase64: shot64 }, T0 - 200 * 86400000 + 1000);
  payOrders.decide(c5.order.id, 'approve', 'tester', T0 - 200 * 86400000 + 2000, { expectStage: 1 });
  payOrders.decide(c5.order.id, 'approve', 'tester', T0 - 200 * 86400000 + 3000, { expectStage: 2 });
  const c6 = payOrders.createOrder('u1', 'd30', 'wechat', T0 - 1 * 86400000);
  payOrders.submitShot('u1', c6.order.id, { orderNo: '55556666', imageBase64: shot64 }, T0 - 1 * 86400000 + 1000);
  const fp5 = payOrders.shotPath(payOrders.getRaw(c5.order.id));
  const fp6 = payOrders.shotPath(payOrders.getRaw(c6.order.id));
  ok(fs.existsSync(fp5) && fs.existsSync(fp6), 'E1 两张截图在盘');
  const sw = retention.sweep(T0);
  ok(sw.removed === 1 && !fs.existsSync(fp5) && fs.existsSync(fp6), 'E2 只清终态超期，保留在审');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`pay-verify-stack tests PASS ${n}/${n}`);
})().catch((e) => { console.error('FAIL', e && e.stack || e); process.exit(1); });
