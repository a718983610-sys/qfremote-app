'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('../server/ext/license-core');
const { createOrdersCore } = require('../server/ext/orders-core');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-plan-retired-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false, shotPayEnabled: true }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
  return { dir, lic, orders: createOrdersCore({ dir, lic }) };
}

test('a public permanent grant is refused before it voids daily keys', () => {
  const { lic, orders } = fixture();
  const T = Date.parse('2027-06-02T10:00:00+08:00');
  lic.ensureAccount('daily', T, {});
  const bought = lic.grantPurchase('daily', 'd1', 'paid', T, { orderId: 'ord-daily-1' });
  assert.equal(bought.key.plan, 'd1');
  const before = Object.keys(lic.state().orders).length;
  assert.throws(() => lic.createOrder('daily', 'permanent', T + 1), /plan-retired/);
  assert.equal(Object.keys(lic.state().orders).length, before);
  assert.throws(() => lic.grantPurchase('daily', 'permanent', 'paid', T + 2, { orderId: 'ord-perm-new' }), /plan-retired/);
  const still = lic.accountKeys('daily').find((k) => k.id === bought.key.id);
  assert.equal(still.plan, 'd1');
  assert.notEqual(still.lifecycle, 'revoked');
  assert.notEqual(still.revokedReason, 'upgrade-permanent');
  const pay = orders.createOrder('daily', 'permanent', 'wechat', T + 3);
  assert.equal(pay.ok, false);
  assert.equal(pay.code, 'PLAN_RETIRED');
  assert.equal(pay.msg.includes('已下架'), true);
  const legacy = lic.grantPurchase('legacy', 'permanent', 'paid', T, { orderId: 'ord-legacy-kept', keepLegacyPermanent: true });
  assert.equal(legacy.key.plan, 'permanent');
  assert.equal(legacy.alreadyPermanent, undefined);
});
