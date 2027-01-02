'use strict';
// QFR-300: real order/license cores, isolated temporary ledgers, no payment provider.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('./license-core');
const { createOrdersCore } = require('./orders-core');
const T = Date.parse('2026-12-12T02:00:00Z');
const shot = { orderNo: 'fixture-payment-001', imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=' };
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-commerce-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false, shotPayEnabled: true }));
  // Only this newly created, isolated ledger may start empty. Restart checks
  // below deliberately omit fresh mode so missing/corrupt state still fails.
  const lic = createLicenseCore({ dir, clock: () => T, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
  const orders = () => createOrdersCore({ dir, lic });
  const pay = orders();
  return { dir, lic, pay, orders };
}
function pending(f, user = 'alice001', plan = 'd7') {
  const r = f.pay.createOrder(user, plan, 'wechat', T);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.order.id;
}
function submitted(f) {
  const id = pending(f);
  assert.equal(f.pay.submitShot('alice001', id, shot, T + 1).ok, true);
  return id;
}
test('purchase reuses the pending order without extending its deadline', t => {
  const f = fixture(t), id = pending(f);
  const r = f.pay.createOrder('alice001', 'd7', 'alipay', T + 60000);
  assert.equal(r.reused, true); assert.equal(r.order.id, id);
  assert.equal(r.order.payDeadline, T + 900000);
});
test('pending payment expires after the 15 minute payment window', t => {
  const f = fixture(t), id = pending(f);
  assert.equal(f.pay.view(f.pay.getRaw(id), T + 899999).status, 'pending_pay');
  assert.equal(f.pay.view(f.pay.getRaw(id), T + 900001).status, 'cancelled');
  assert.equal(f.pay.submitShot('alice001', id, shot, T + 900001).code, 'BAD_STATE');
});
test('payment validation rejects free plans and unsupported payment methods', t => {
  const { pay } = fixture(t);
  assert.equal(pay.createOrder('alice001', 'trial', 'wechat', T).code, 'VALIDATION');
  assert.equal(pay.createOrder('alice001', 'd7', 'cash', T).code, 'VALIDATION');
});
test('two reviews deliver one redeemable key, retain it through completion and restart', t => {
  const f = fixture(t), id = submitted(f);
  assert.equal(f.pay.cancelOrder('alice001', id, T + 2).code, 'BAD_STATE');
  const r = f.pay.decide(id, 'approve', 'fixture-assistant', T + 2, { expectStage: 1 });
  assert.equal(r.ok, true); assert.equal(r.issued, true);
  assert.equal(Object.keys(f.lic.state().keys).length, 1);
  const key = f.lic.state().keys[r.keyId];
  assert.equal(key.username, 'alice001'); assert.equal(key.source, 'paid');
  assert.equal(f.pay.view(f.pay.getRaw(id), T + 3).keyStr, key.str);
  assert.equal(f.pay.decide(id, 'approve', 'fixture-assistant', T + 3, { expectStage: 1 }).code, 'STAGE_MISMATCH');
  assert.equal(f.pay.decide(id, 'approve', 'fixture-owner', T + 4, { expectStage: 2 }).ok, true);
  const restarted = f.orders();
  assert.equal(restarted.healthy(), true);
  assert.equal(restarted.listUser('alice001', T + 5)[0].status, 'completed');
  assert.equal(Object.keys(f.lic.state().keys).length, 1);
});
test('submitted payment number remains reserved across users and restart', t => {
  const f = fixture(t); submitted(f);
  const id = pending(f, 'bob00001');
  const restarted = f.orders();
  assert.equal(restarted.submitShot('bob00001', id, shot, T + 2).code, 'ORDER_NO_USED');
  assert.equal(restarted.listUser('bob00001', T + 3).length, 1);
  assert.equal(restarted.pendingReview(0, 20).orders.length, 1);
});
test('invalid screenshot does not reserve payment number or move order to review', t => {
  const f = fixture(t), id = pending(f);
  assert.equal(f.pay.submitShot('alice001', id, { ...shot, imageBase64: Buffer.from('not an image').toString('base64') }, T + 1).code, 'SHOT_INVALID');
  assert.equal(f.pay.getRaw(id).status, 'pending_pay');
  assert.equal(f.pay.submitShot('alice001', id, shot, T + 2).ok, true);
});
test('six rejected fake receipts freeze submission until Shanghai midnight', t => {
  const f = fixture(t);
  for (let n = 0; n < 6; n++) {
    const id = pending(f);
    assert.equal(f.pay.submitShot('alice001', id, { ...shot, orderNo: 'fixture-payment-' + n }, T + n * 2).ok, true);
    assert.equal(f.pay.decide(id, 'fake', 'fixture-assistant', T + n * 2 + 1, { expectStage: 1 }).ok, true);
  }
  assert.equal(f.pay.fakeStatus('alice001', T + 20).frozen, true);
  const midnight = Date.parse('2026-12-12T16:00:00Z');
  assert.equal(f.pay.fakeStatus('alice001', midnight).frozen, false);
  assert.equal(f.lic.activeBansFor('alice001', T + 20).length, 0);
});
test('registration records device and IP and opens exactly one software trial', t => {
  const { lic } = fixture(t);
  lic.registerSuccess('alice001', 'fixture-device-hash', '93.184.216.34', T);
  assert.equal(lic.registerCheck('fixture-device-hash', '93.184.216.35').allow, false);
  assert.equal(lic.registerCheck('other-device', '93.184.216.34').allow, false);
  const v = lic.buildStatusView('alice001', T + 1);
  assert.ok(v.trialExpiresMs > T);
  lic.registerSuccess('alice001', 'fixture-device-hash', '93.184.216.34', T + 1);
  assert.equal(lic.accountKeys('alice001').length, 1);
  assert.equal(lic.buildStatusView('alice001', T + 1).trialExpiresMs, v.trialExpiresMs);
});
test('generated activation code is redeemed once and persists ownership', t => {
  const { lic, dir } = fixture(t);
  const key = lic.generateUnboundKey('d7', 'paid', T, { actor: 'fixture-owner' });
  assert.ok(key.str, JSON.stringify(key));
  assert.equal(lic.claimByKeyString('alice001', key.str, T + 1).ok, true);
  assert.equal(lic.claimByKeyString('alice001', key.str, T + 2).code, 'ALREADY_ACTIVE');
  const reloaded = createLicenseCore({ dir, clock: () => T, mirrorFile: path.join(dir, 'mirror.json') });
  assert.equal(reloaded.state().keys[key.id].username, 'alice001');
  assert.equal(reloaded.accountKeys('alice001').length, 1);
});
test('paid purchase grants web entitlement and preserves order idempotency after restart', t => {
  const { lic, dir } = fixture(t);
  const first = lic.grantPurchase('alice001', 'd7', 'paid', T, { orderId: 'fixture-order-001' });
  assert.ok(first.key);
  const reloaded = createLicenseCore({ dir, clock: () => T, mirrorFile: path.join(dir, 'mirror.json') });
  const again = reloaded.grantPurchase('alice001', 'd7', 'paid', T + 1, { orderId: 'fixture-order-001' });
  assert.equal(again.duplicated, true); assert.equal(again.key.id, first.key.id);
  assert.equal(reloaded.accountKeys('alice001').length, 1);
  reloaded.activateKey(again.key, T + 1);
  assert.equal(reloaded.buildStatusView('alice001', T + 1).webEnabled, true);
});
test('one activation key binds two PCs and two mobiles; repeated binding uses no new slot', t => {
  const { lic } = fixture(t);
  const key = lic.issueKey('alice001', 'd7', 'paid', T);
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-pc-a', 'pc', T + 1).ok, true);
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-pc-b', 'pc', T + 2).ok, true);
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-mobile-a', 'mobile', T + 3).ok, true);
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-pc-a', 'pc', T + 4).already, true);
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-pc-c', 'pc', T + 5).code, 'KEY_BOUND');
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-mobile-b', 'mobile', T + 6).ok, true);
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-mobile-c', 'mobile', T + 7).code, 'KEY_BOUND');
  const v = lic.buildStatusView('alice001', T + 8);
  assert.equal(v.slots.pcUsed, 2); assert.equal(v.slots.mobileUsed, 2);
  assert.equal(lic.activeBansFor('alice001', T + 8).length, 0);
  assert.equal(lic.state().bindAbuse.alice001, undefined);
});
test('expired activated key cannot consume a device slot', t => {
  const { lic } = fixture(t);
  const key = lic.issueKey('alice001', 'd1', 'paid', T);
  lic.activateKey(key, T);
  assert.equal(lic.bindKey('alice001', key.str, 'fixture-new-pc', 'pc', T + 86400001).code, 'G5');
  assert.equal(key.slots.pc.length, 0); assert.equal(key.lifecycle, 'expired');
});
test('paid extension stacks once and retry after restart does not add time again', t => {
  const { lic, dir } = fixture(t);
  const key = lic.issueKey('alice001', 'd7', 'paid', T); lic.activateKey(key, T);
  const oldExpiry = key.expiresBaseMs;
  const extended = lic.grantPurchase('alice001', 'd7', 'paid', T + 1, { orderId: 'fixture-stack-order' });
  assert.equal(extended.stacked, true); assert.equal(extended.key.id, key.id);
  assert.equal(extended.newExpiresMs, oldExpiry + 7 * 86400000);
  const reloaded = createLicenseCore({ dir, clock: () => T, mirrorFile: path.join(dir, 'mirror.json') });
  const retried = reloaded.grantPurchase('alice001', 'd7', 'paid', T + 2, { orderId: 'fixture-stack-order' });
  assert.equal(retried.duplicated, true);
  assert.equal(retried.key.expiresBaseMs, oldExpiry + 7 * 86400000);
});
test('soft deleting completed order hides it while keeping payment number reserved', t => {
  const f = fixture(t), id = submitted(f);
  assert.equal(f.pay.decide(id, 'approve', 'fixture-assistant', T + 2, { expectStage: 1 }).ok, true);
  assert.equal(f.pay.decide(id, 'approve', 'fixture-owner', T + 3, { expectStage: 2 }).ok, true);
  assert.equal(f.pay.deleteOrder('alice001', id, T + 4).ok, true);
  assert.equal(f.pay.listUser('alice001', T + 5).length, 0);
  const next = pending(f, 'bob00001');
  assert.equal(f.orders().submitShot('bob00001', next, shot, T + 6).code, 'ORDER_NO_USED');
  assert.equal(f.pay.getRaw(id).keyId !== null, true);
});
