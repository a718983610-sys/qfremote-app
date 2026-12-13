'use strict';
/* 多把普通钥叠加设备名额修复（2026-12-14）：普通合同账号级 2+2，
 * 不是每把钥各一份。跑法：node --test server/ext/test-key-quota-aggregate.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('./license-core');

const NOW = Date.parse('2026-12-14T00:00:00+08:00');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-keyquota-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror', 'status.json'), allowEmptyState: true });
}
function paidKey(lic, name, activate = true) {
  const k = lic.issueKey(name, 'd30', 'paid', NOW, { actor: 'test' });
  if (activate) { lic.activateKey(k, NOW); lic.save(); }
  return k;
}
const ev = (lic, user, dev, platform) =>
  lic.evaluate(user, NOW, { channel: 'software', deviceCode: dev, platform: platform || 'pc' });

test('two activated normal keys: pc1/pc2 ok, pc3 G3; mobile same', (t) => {
  const lic = fixture(t);
  paidKey(lic, 'u1'); paidKey(lic, 'u1');
  assert.equal(ev(lic, 'u1', 'pc1').allow, true);
  assert.equal(ev(lic, 'u1', 'pc2').allow, true);
  assert.equal(ev(lic, 'u1', 'pc3').code, 'G3');
  assert.equal(ev(lic, 'u1', 'm1', 'mobile').allow, true);
  assert.equal(ev(lic, 'u1', 'm2', 'mobile').allow, true);
  assert.equal(ev(lic, 'u1', 'm3', 'mobile').code, 'G3');
});

test('bindKey: second key on pc3 KEY_BOUND not activated no abuse; on pc1 already+activated', (t) => {
  const lic = fixture(t);
  paidKey(lic, 'u2');
  assert.equal(ev(lic, 'u2', 'pc1').allow, true);
  assert.equal(ev(lic, 'u2', 'pc2').allow, true);
  const k2 = paidKey(lic, 'u2', false);
  const r = lic.bindKey('u2', k2.str, 'pc3', 'pc', NOW);
  assert.equal(r.ok, false); assert.equal(r.code, 'KEY_BOUND');
  assert.equal(lic.state().keys[k2.id].lifecycle, 'unactivated');
  assert.equal(lic.state().bindAbuse.u2, undefined);
  const r2 = lic.bindKey('u2', k2.str, 'pc1', 'pc', NOW);
  assert.equal(r2.ok, true); assert.equal(r2.already, true);
  assert.equal(lic.state().keys[k2.id].lifecycle, 'activated');
  assert.equal(lic.buildStatusView('u2', NOW).slots.pcUsed, 2);
});

test('status view: aggregate used across keys', (t) => {
  const lic = fixture(t);
  const k1 = paidKey(lic, 'u3'); const k2 = paidKey(lic, 'u3');
  // 手工各绑一台，模拟存量多钥分布
  const crypto = require('node:crypto');
  const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
  lic.state().keys[k1.id].slots.pc = [h('a')];
  lic.state().keys[k2.id].slots.pc = [h('b')];
  lic.save();
  const v = lic.buildStatusView('u3', NOW);
  assert.equal(v.slots.pcUsed, 2); assert.equal(v.slots.pcMax, 2);
});

test('trial slots full + paid key: new pc G3', (t) => {
  const lic = fixture(t);
  lic.ensureAccount('u4', NOW, { fromRegister: true }); lic.save();
  assert.equal(ev(lic, 'u4', 'w1').allow, true);
  assert.equal(ev(lic, 'u4', 'w2').allow, true);
  paidKey(lic, 'u4');
  assert.equal(ev(lic, 'u4', 'w3').code, 'G3');
  assert.equal(ev(lic, 'u4', 'w1').allow, true);
});

test('pro unlimited; after expiry new device G3, bound already allowed', (t) => {
  const lic = fixture(t);
  paidKey(lic, 'u5'); paidKey(lic, 'u5');
  lic.grantProDays('u5', 7, 'test', NOW, {});
  for (const d of ['p1', 'p2', 'p3', 'p4']) assert.equal(ev(lic, 'u5', d).allow, true, d);
  const after = NOW + 8 * 86400000;
  const evAt = (dev) => lic.evaluate('u5', after, { channel: 'software', deviceCode: dev, platform: 'pc' });
  assert.equal(evAt('p5').code, 'G3');
  assert.equal(evAt('p1').allow, true);
});

test('rebind: device bound on other key is ALREADY_BOUND', (t) => {
  const lic = fixture(t);
  paidKey(lic, 'u6'); paidKey(lic, 'u6');
  assert.equal(ev(lic, 'u6', 'pc1').allow, true);
  assert.equal(ev(lic, 'u6', 'pc2').allow, true);
  const r = lic.rebindEligibility('u6', 'pc2', 'pc', NOW);
  assert.equal(r.ok, false); assert.equal(r.code, 'ALREADY_BOUND');
});
