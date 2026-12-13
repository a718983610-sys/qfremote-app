'use strict';
// 真订单、台账、核验队列和路由处理函数；临时目录、合成身份，不接支付渠道或线上账号。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createOrdersCore } = require('./orders-core');
const { createPayLedger } = require('./pay-ledger');
const { createPayVerifyQueue } = require('./pay-verify-queue');
const { payVerifyRouteHandlers } = require('./pay-verify-routes');
const { createInstantReview } = require('./instant-review');

const buyer = { user: 'fixture-buyer' }, owner = { user: 'fixture-owner' };
const orderNo = 'fixture-receipt-0001';
const receipt = { method: 'wechat', orderNo, amount: 6 };
const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-b8-receipt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let grants = 0;
  const lic = {
    readConfig: () => ({ shotPayEnabled: true }), PLANS: { d7: { name: 'fixture', price: 6 } },
    grantPurchase: () => { grants++; return { alreadyPermanent: true }; },
  };
  const orders = createOrdersCore({ dir, lic });
  const ledger = createPayLedger({ dir });
  const queue = createPayVerifyQueue({ dir, orders, ledger });
  orders.setPayVerifyHooks({ onProofSubmitted: (o, now) => queue.enqueue(o, now) });
  const { id } = orders.createOrder(buyer.user, 'd7', receipt.method, 1000).order;
  assert.equal(orders.submitShot(buyer.user, id, { orderNo, imageBase64 }, 1001).ok, true);
  const review = createInstantReview({ payOrders: orders, lic, licDir: dir, clock: () => 3000 });
  function routes(o = orders, l = ledger, q = queue) {
    return payVerifyRouteHandlers({ orders: o, ledger: l, queue: q, clock: () => 2000,
      isAdmin: (a) => a === owner, sendJson: (_, status, body) => ({ status, body }) });
  }
  const api = routes();
  const status = (h = api, a = buyer) => h.getPayStatus({}, {}, { id }, null, a);
  const confirm = (h = api, input = {}, a = owner) => h.confirmReceipt({}, {}, {}, { orderId: id, ...input }, a);
  const restart = () => routes(createOrdersCore({ dir, lic }), createPayLedger({ dir }));
  return { dir, id, orders, ledger, queue, api, routes, review, status, confirm, restart, grants: () => grants };
}

for (const [label, patch] of [
  ['same amount, other number', { orderNo: 'fixture-receipt-0002' }],
  ['same number, other amount', { amount: 2 }],
  ['same number and amount, other method', { method: 'alipay' }],
]) {
  test(label + ': neither queue nor instant review can use this receipt', async t => {
    const f = fixture(t);
    const entry = f.ledger.add({ ...receipt, ...patch }, owner.user, 1100).entry;
    f.queue.retryUnverified(2000);
    assert.equal(f.status().body.payVerified, null);
    assert.equal(f.queue._items().length, 1);
    assert.equal((await f.review.tryReview(f.id)).code, 'NO_MATCH');
    assert.equal(f.grants(), 0);
    assert.equal(createPayLedger({ dir: f.dir }).get(entry.id).matchedOrderId, null);
  });
}

test('instant review alone requires both exact number and amount, even without a queue tick', async t => {
  const f = fixture(t);
  f.ledger.add({ ...receipt, orderNo: 'fixture-other' }, owner.user);
  assert.equal((await f.review.tryReview(f.id)).code, 'NO_MATCH');
  f.ledger.add({ ...receipt, amount: 9.9 }, owner.user);
  assert.equal((await f.review.tryReview(f.id)).code, 'NO_MATCH');
  assert.equal(f.grants(), 0);
});

test('admin confirm → buyer status survives fresh orders and ledger; rollback removes stale cached success', t => {
  const f = fixture(t);
  assert.equal(f.confirm(f.api, {}, buyer).status, 403);
  assert.equal(f.confirm(f.api, { orderNo: 'fixture-unknown' }).status, 409);
  assert.equal(f.ledger.list().entries.length, 0);
  const r = f.confirm();
  assert.equal(r.body.verified, true);
  assert.equal(f.queue._items().length, 0);
  assert.equal(f.status(f.api, owner).status, 404);
  const matched = { method: 'wechat', amount: 6, at: 2000 };
  assert.deepEqual(f.status().body.payVerified, matched);
  assert.deepEqual(f.status(f.restart()).body.payVerified, matched);
  assert.equal(JSON.stringify(f.status().body).includes(orderNo), false);
  assert.equal(f.confirm().body.exists, true);
  assert.equal(f.ledger.markMatched(r.body.entryId, null, 3000), true);
  assert.equal(f.status().body.payVerified, null);
  assert.equal(f.grants(), 0);
});

test('second ledger instance cannot erase a confirmed receipt; failed instant decision preserves prior match', async t => {
  const f = fixture(t);
  const stale = createPayLedger({ dir: f.dir });
  const r = f.confirm();
  stale.add({ ...receipt, orderNo: 'fixture-other' }, owner.user, 2100);
  assert.equal((await f.review.tryReview(f.id)).code, 'SKIP');
  assert.equal(f.grants(), 1);
  assert.equal(f.status(f.restart()).body.payVerified.at, 2000);
  assert.equal(f.ledger.get(r.body.entryId).matchedOrderId, f.id);
});

test('same number, conflicting amount must be reported, never rewritten or double counted', t => {
  const f = fixture(t);
  f.ledger.add({ ...receipt, amount: 2 }, owner.user);
  assert.equal(f.confirm().status, 409);
  const csvText = '金额,商户单号,收支类型\n6,' + orderNo + ',收入\n';
  const r = f.api.importBill({}, {}, {}, { csvText, method: receipt.method }, owner);
  assert.deepEqual([r.body.imported, r.body.skipped, r.body.conflicts], [0, 1, 1]);
  assert.equal(f.status().body.payVerified, null);
});

test('bad ledger stays intact after restart; listing, buyer lookup, confirming and importing return unavailable', async t => {
  const f = fixture(t);
  f.ledger.add(receipt, owner.user);
  for (const broken of ['{', '{"seq":1,"entries":[]}', '{"seq":1,"entries":[null]}']) {
    fs.writeFileSync(f.ledger._file, broken);
    const h = f.restart();
    assert.equal(h.listLedger({}, {}, {}, null, owner).status, 503);
    assert.equal(f.status(h).status, 503);
    assert.equal(f.confirm(h).status, 503);
    const csvText = '金额,商户单号,收支类型\n6,' + orderNo + ',收入\n';
    assert.equal(h.importBill({}, {}, {}, { csvText, method: 'wechat' }, owner).status, 503);
    assert.equal((await f.review.tryReview(f.id)).code, 'SKIP');
    assert.equal(f.queue.retryUnverified(2000), false);
    assert.equal(f.queue._items().length, 1);
    assert.equal(fs.readFileSync(f.ledger._file, 'utf8'), broken);
  }
  assert.equal(f.grants(), 0);
});

test('failed write never exposes a ghost row or a false match; retry is idempotent after repair', t => {
  const f = fixture(t);
  const blocked = f.ledger._file + '.tmp';
  fs.mkdirSync(blocked);
  assert.equal(f.confirm().status, 503);
  assert.equal(f.ledger.list().entries.length, 0);
  fs.rmdirSync(blocked);
  const entry = f.ledger.add(receipt, owner.user).entry;
  fs.mkdirSync(blocked);
  f.queue.retryUnverified(2200);
  assert.equal(f.ledger.get(entry.id).matchedOrderId, null);
  assert.equal(f.status().body.payVerified, null);
  assert.equal(f.queue._items().length, 1);
  fs.rmdirSync(blocked);
  f.queue.retryUnverified(3000);
  assert.equal(f.status(f.restart()).body.payVerified.at, 3000);
  assert.equal(f.queue._items().length, 0);
});

test('a saved receipt and an unavailable verifier are distinct outcomes', t => {
  const f = fixture(t);
  const h = f.routes(f.orders, f.ledger, { retryUnverified: () => { throw new Error('fixture'); } });
  const r = f.confirm(h);
  assert.equal(r.status, 503);
  assert.equal(r.body.recorded, true);
  assert.equal(r.body.ok, false);
  assert.equal(f.status().body.payVerified, null);
  assert.equal(f.confirm().body.verified, true);
});

test('unreadable queue cannot be replaced with an empty queue or shown as actively verifying', t => {
  const f = fixture(t);
  const raw = '{"items":[null]}';
  fs.writeFileSync(f.queue._file, raw);
  const queue = createPayVerifyQueue({ dir: f.dir, orders: f.orders, ledger: f.ledger });
  assert.equal(queue.enqueue(f.orders.getRaw(f.id)).ok, false);
  const h = f.routes(f.orders, f.ledger, queue);
  assert.notEqual(f.status(h).body.msg, '到账核验中');
  assert.equal(f.confirm(h).status, 503);
  assert.equal(fs.readFileSync(f.queue._file, 'utf8'), raw);
});

test('CSV import never converts ambiguous direction, shifted fields or a changed number into a receipt', t => {
  const f = fixture(t);
  const csvText = ['金额,商户单号,收支类型', '6,' + orderNo + ',收入退款', '6,' + orderNo + ',',
    '6,' + orderNo + ',收入,错列', '6,' + orderNo.replace('-', ' -') + ',收入'].join('\n');
  const r = f.api.importBill({}, {}, {}, { csvText, method: 'wechat' }, owner);
  assert.equal(r.body.imported, 0);
  assert.equal(r.body.skipped, 4);
  const failed = f.api.importBill({}, {}, {}, { csvText: '金额,商户单号,收支类型,交易状态\n6,' + orderNo + ',收入,已退款', method: 'wechat' }, owner);
  assert.equal(failed.body.imported, 0);
  assert.equal(failed.body.skipped, 1);
  assert.equal(f.api.importBill({}, {}, {}, { csvText: '无表头', method: 'wechat' }, owner).status, 400);
  assert.equal(f.status().body.payVerified, null);
  const ok = f.api.importBill({}, {}, {}, { csvText: '交易类型,金额,商户单号,收/支\n收款,6,' + orderNo + ',收入', method: 'wechat' }, owner);
  assert.equal(ok.body.imported, 1);
  assert.equal(f.status(f.restart()).body.payVerified.amount, 6);
});

test('queue removal failure preserves durable evidence and a safe retry without a second match', t => {
  const f = fixture(t), tmp = f.queue._file + '.tmp';
  fs.mkdirSync(tmp);
  assert.equal(f.confirm().status, 503);
  assert.equal(f.queue._items().length, 1);
  assert.equal(f.status(f.restart()).body.payVerified.at, 2000);
  fs.rmdirSync(tmp);
  assert.equal(f.queue.retryUnverified(4000), true);
  assert.equal(f.queue._items().length, 0);
  assert.equal(f.status(f.restart()).body.payVerified.at, 2000);
});

test('instant rejection releases only its own new reservation; no verified display remains', async t => {
  const f = fixture(t);
  f.ledger.add(receipt, owner.user, 1100);
  assert.equal((await f.review.tryReview(f.id)).code, 'SKIP');
  assert.equal(f.grants(), 1);
  assert.equal(f.status().body.payVerified, null);
  assert.equal(f.status(f.restart()).body.payVerified, null);
  assert.equal(f.ledger.byOrderNo(receipt.method, orderNo).matchedOrderId, null);
});
