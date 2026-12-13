'use strict';
/* F-05 名额预留：未绑定设备放行前原子占槽，满额 G3，试用同理。
 * 跑法：node --test server/ext/test-f05-slot-reserve.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('./license-core');

const NOW = Date.parse('2026-12-12T00:00:00+08:00');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-f05-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opts = { dir, mirrorFile: path.join(dir, 'mirror', 'status.json'), allowEmptyState: true };
  return { dir, opts, lic: createLicenseCore(opts) };
}
function paidUser(lic, name) {
  const k = lic.issueKey(name, 'd30', 'paid', NOW, { actor: 'test' });
  lic.activateKey(k, NOW); lic.save();
  return k;
}
const ev = (lic, user, deviceCode, platform) =>
  lic.evaluate(user, NOW, { channel: 'software', deviceCode, platform: platform || 'pc' });

test('paid pc: first two devices reserve slots, third is G3, repeat is idempotent, persisted', (t) => {
  const { opts, lic } = fixture(t);
  const k = paidUser(lic, 'paiduser1');
  const d1 = ev(lic, 'paiduser1', 'dev-1');
  assert.equal(d1.allow, true); assert.equal(d1.slotReserved, true);
  assert.equal(ev(lic, 'paiduser1', 'dev-2').allow, true);
  const d3 = ev(lic, 'paiduser1', 'dev-3');
  assert.equal(d3.allow, false); assert.equal(d3.code, 'G3');
  const again = ev(lic, 'paiduser1', 'dev-1');
  assert.equal(again.allow, true); assert.equal(again.slotAlready, true);
  assert.equal(lic.state().keys[k.id].slots.pc.length, 2);
  const reopened = createLicenseCore(opts);
  assert.equal(reopened.state().keys[k.id].slots.pc.length, 2);
  assert.equal(ev(reopened, 'paiduser1', 'dev-4').code, 'G3');
});

test('paid mobile: cap 2, third mobile device is G3', (t) => {
  const { lic } = fixture(t);
  paidUser(lic, 'paiduser2');
  assert.equal(ev(lic, 'paiduser2', 'phone-1', 'mobile').allow, true);
  assert.equal(ev(lic, 'paiduser2', 'phone-2', 'mobile').allow, true);
  const r = ev(lic, 'paiduser2', 'phone-3', 'mobile');
  assert.equal(r.allow, false); assert.equal(r.code, 'G3');
  assert.equal(ev(lic, 'paiduser2', 'phone-1', 'mobile').allow, true);
});

test('trial key: same slot reservation and G3 when full', (t) => {
  const { lic } = fixture(t);
  lic.registerSuccess('trialuser1', '', '', NOW);
  assert.equal(ev(lic, 'trialuser1', 'tdev-1').allow, true);
  assert.equal(ev(lic, 'trialuser1', 'tdev-2').allow, true);
  const r = ev(lic, 'trialuser1', 'tdev-3');
  assert.equal(r.allow, false); assert.equal(r.code, 'G3');
});

test('trial window without trial key: account trial slots reserve and cap', (t) => {
  const { lic } = fixture(t);
  lic.ensureAccount('trialuser2', NOW, { fromRegister: true }); lic.save();
  const d1 = ev(lic, 'trialuser2', 'wdev-1');
  assert.equal(d1.allow, true); assert.equal(d1.trial, true); assert.equal(d1.slotReserved, true);
  assert.equal(ev(lic, 'trialuser2', 'wdev-2').allow, true);
  const r = ev(lic, 'trialuser2', 'wdev-3');
  assert.equal(r.allow, false); assert.equal(r.code, 'G3');
  assert.equal(lic.state().accounts.trialuser2.trialSlots.pc.length, 2);
  assert.equal(ev(lic, 'trialuser2', 'wdev-1').allow, true);
});

test('reportDevice reserves; evaluate then sees the slot taken', (t) => {
  const { lic } = fixture(t);
  paidUser(lic, 'paiduser3');
  const r1 = lic.reportDevice('paiduser3', 'rdev-1', 'pc', NOW);
  assert.equal(r1.slotReserved, true);
  assert.equal(lic.reportDevice('paiduser3', 'rdev-1', 'pc', NOW).slotAlready, true);
  assert.equal(ev(lic, 'paiduser3', 'rdev-2').allow, true);
  assert.equal(lic.reportDevice('paiduser3', 'rdev-3', 'pc', NOW).slotFull, true);
  assert.equal(ev(lic, 'paiduser3', 'rdev-3').code, 'G3');
});

test('no deviceCode / unactivated key: no reservation', (t) => {
  const { lic } = fixture(t);
  const k = paidUser(lic, 'paiduser4');
  assert.equal(lic.evaluate('paiduser4', NOW, { channel: 'software' }).allow, true);
  assert.equal(lic.state().keys[k.id].slots.pc.length, 0);
  lic.issueKey('pendinguser1', 'd30', 'paid', NOW, { actor: 'test' });
  const r = ev(lic, 'pendinguser1', 'pdev-1');
  assert.equal(r.allow, false); assert.equal(r.code, 'G1');
  assert.equal(lic.accountKeys('pendinguser1')[0].slots.pc.length, 0);
});

test('status counts live trial fallback slots with no activated key, after reload and with a pending purchase', (t) => {
  const { lic, opts } = fixture(t);
  const user = 'trialstatus';
  lic.ensureAccount(user, NOW, { fromRegister: true });
  lic.save();
  assert.equal(ev(lic, user, 'local-trial-pc', 'pc').slotReserved, true);
  assert.equal(ev(lic, user, 'local-trial-phone', 'mobile').slotReserved, true);
  assert.equal(ev(lic, user, 'local-trial-tablet', 'mobile').slotReserved, true);
  assert.equal(lic.evaluate(user, NOW, { channel: 'web' }).allow, false);
  const expected = {pc: 1, pcUsed: 1, pcMax: 2, mobile: 2, mobileUsed: 2, mobileMax: 2};
  const count = (core) => assert.deepEqual(core.buildStatusView(user, NOW).slots, expected);
  count(lic);
  const pending = lic.issueKey(user, 'd30', 'paid', NOW, { actor: 'test' });
  assert.equal(pending.lifecycle, 'unactivated');
  lic.save();
  count(createLicenseCore(opts));
  // Ending the trial neither shows stale usage nor clears the historical binding.
  const endedAt = lic.state().accounts[user].trial.expiresMs;
  const closed = lic.buildStatusView(user, endedAt).slots;
  assert.equal(closed.pcUsed, 0);
  assert.equal(closed.mobileUsed, 0);
  assert.equal(lic.state().accounts[user].trialSlots.mobile.length, 2);
});

test('manual bind survives a ledger write failure without a phantom device or starting the key clock', (t) => {
  const { dir, opts, lic } = fixture(t);
  const user = 'slotwritefail';
  const key = lic.issueKey(user, 'd30', 'paid', NOW, { actor: 'test' });
  const keyId = key.id;
  const previous = structuredClone(lic.state().keys[keyId]);
  assert.equal(previous.lifecycle, 'unactivated');
  const file = path.join(dir, 'state.json');
  const original = fs.readFileSync(file);
  const blockedTempPath = file + '.tmp-' + process.pid;
  fs.mkdirSync(blockedTempPath); // deterministic failure even when the test runner owns the directory
  assert.throws(() => lic.bindKey(user, key.str, 'first-device', 'mobile', NOW), { code: 'EISDIR' });
  assert.deepEqual(lic.state().keys[keyId], previous);
  assert.deepEqual(fs.readFileSync(file), original);
  assert.equal(lic.evaluate(user, NOW, { channel: 'software' }).code, 'G1');

  fs.rmdirSync(blockedTempPath);
  const retryAt = NOW + 2_000;
  const retry = lic.bindKey(user, key.str, 'first-device', 'mobile', retryAt);
  assert.equal(retry.ok, true);
  assert.notEqual(retry.already, true);
  const reopened = createLicenseCore(opts);
  assert.equal(reopened.state().keys[keyId].activatedAt, retryAt);
  assert.equal(reopened.state().keys[keyId].slots.mobile.length, 1);
  assert.equal(reopened.bindKey(user, key.str, 'first-device', 'mobile', retryAt + 500).already, true);
});

test('failed second mobile bind preserves the first mobile identity and unrelated slots across restart', (t) => {
  const { dir, opts, lic } = fixture(t);
  const user = 'slotwriteexisting';
  const key = paidUser(lic, user);
  assert.equal(lic.bindKey(user, key.str, 'retained-mobile', 'mobile', NOW).ok, true);
  assert.equal(ev(lic, user, 'retained-pc', 'pc').allow, true);
  const original = structuredClone(lic.state().keys[key.id].slots);
  const blocked = path.join(dir, 'state.json.tmp-' + process.pid);
  fs.mkdirSync(blocked);
  assert.throws(() => lic.bindKey(user, key.str, 'second-mobile', 'mobile', NOW), { code: 'EISDIR' });
  assert.deepEqual(lic.state().keys[key.id].slots, original);
  assert.deepEqual(createLicenseCore(opts).state().keys[key.id].slots, original);
  fs.rmdirSync(blocked);
  assert.equal(lic.bindKey(user, key.str, 'second-mobile', 'mobile', NOW).ok, true);
  assert.equal(lic.bindKey(user, key.str, 'third-mobile', 'mobile', NOW).code, 'KEY_BOUND');
  const saved = createLicenseCore(opts).state().keys[key.id].slots;
  assert.deepEqual(saved.pc, original.pc);
  assert.equal(saved.mobile.length, 2);
  assert.equal(saved.mobile[0], original.mobile[0]);
});

test('failed owner activation does not create a phantom clock or completed audit', (t) => {
  const { dir, opts, lic } = fixture(t);
  const user = 'issuewritefail';
  const key = lic.issueKey(user, 'd30', 'paid', NOW, { actor: 'fixture' });
  const file = path.join(dir, 'state.json');
  const original = fs.readFileSync(file);
  const audit = path.join(dir, 'bans.jsonl');
  const priorAudit = fs.existsSync(audit) ? fs.readFileSync(audit, 'utf8') : '';
  const blocked = file + '.tmp-' + process.pid;
  fs.mkdirSync(blocked);
  assert.throws(() => lic.activateIssuedKey(user, key.id, NOW, { actor: 'fixture' }), { code: 'EISDIR' });
  assert.equal(lic.state().keys[key.id].lifecycle, 'unactivated');
  assert.deepEqual(fs.readFileSync(file), original);
  assert.equal(fs.existsSync(audit) ? fs.readFileSync(audit, 'utf8') : '', priorAudit);
  fs.rmdirSync(blocked);

  const retryAt = NOW + 2_000;
  assert.equal(lic.activateIssuedKey(user, key.id, retryAt, { actor: 'fixture' }).activated, true);
  assert.equal(createLicenseCore(opts).state().keys[key.id].activatedAt, retryAt);
  assert.equal(lic.activateIssuedKey(user, key.id, retryAt + 1000, { actor: 'fixture' }).alreadyActivated, true);
  assert.equal(fs.readFileSync(audit, 'utf8').split('\n').filter(l => l.includes('key-admin-activated-on-issue')).length, 1);
});
