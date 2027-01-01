'use strict';
// Gate7 API+manual isolated chain (2027-01-01): self generate/revoke,
// manual auto-generated with device_id + full command list, permission
// switches default all-open and immediate, planQuota undecided -> no
// fabricated quota numbers. Formal acceptance stays 0/8.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');

const deskMod = require('../server/ext/product-session/api-key-desk.cjs');
const perm = require('../server/ext/permission-settings.js');
const manualMod = require('../server/ext/product-session/api-manual.cjs');

const token = 'device-token-gate7-01';
const deviceId = createHash('sha256').update(token).digest('hex');

function makeDesk() {
  let n = 0;
  return deskMod.createApiKeyDesk({
    random: () => 'gate7-secret-' + (n += 1) + '-0123456789abcdef',
    lookupDevice: () => ({ lookup: true, bound: true, revoked: false, owner: 'alice', deviceId, tokenHash: deviceId }),
  });
}

test('self generate: manual auto-generated beside key, device_id + full commands, no secret, no fabricated quota', () => {
  const desk = makeDesk();
  const gen = desk.generate('alice', deviceId, token);
  assert.equal(gen.ok, true);
  assert.ok(gen.secret && gen.id);
  assert.equal(gen.containsSecret, false);
  assert.ok(gen.manual.includes(deviceId) || gen.manual.includes(gen.deviceId), 'manual carries device_id');
  assert.ok(gen.manual.includes('密钥必须同说明书交付'));
  const cmds = manualMod.COMMANDS || manualMod.commands || [];
  const names = (Array.isArray(cmds) ? cmds : Object.keys(cmds)).map((c) => (typeof c === 'string' ? c : c.name));
  assert.ok(names.length >= 19, 'command list present: ' + names.length);
  for (const name of names) assert.ok(gen.manual.includes(name), 'manual lists ' + name);
  // planQuota undecided: quotaTotal null, source honest, manual invents no quota number
  assert.equal(gen.quotaTotal, null);
  assert.ok(!/额度[^\n]{0,12}\d/.test(gen.manual), 'no fabricated quota number');
  assert.ok(!gen.manual.includes('不限'), 'no unlimited claim');
});

test('manual download owner-only; other account 404-equivalent', () => {
  const desk = makeDesk();
  const gen = desk.generate('alice', deviceId, token);
  const dl = desk.downloadManual('alice', gen.id);
  assert.equal(dl.ok, true);
  assert.equal(dl.containsSecret, false);
  assert.equal(desk.downloadManual('bob', gen.id).ok, false);
});

test('permission switches default all-open (dangerousConfirmation opt-in), toggle immediate, no rekey', () => {
  const d = perm.defaults();
  assert.equal(d.master, true);
  for (const item of perm.ITEMS) {
    if (item === 'dangerousConfirmation') assert.equal(d.items[item], false);
    else assert.equal(d.items[item], true, item + ' default open');
  }
  const desk = makeDesk();
  const gen = desk.generate('alice', deviceId, token);
  const off = desk.setSettings('alice', gen.id, { items: { input: false } });
  assert.equal(off.ok, true);
  assert.equal(perm.allows(off.settings, 'input', { owner: true, credentialValid: true }).ok, false);
  const on = desk.openAll('alice', gen.id);
  assert.equal(on.ok, true);
  assert.equal(perm.allows(on.settings, 'input', { owner: true, credentialValid: true }).ok, true);
  // same key still verifies after toggles (immediate, no rekey)
  assert.equal(desk.verify('alice', gen.id, gen.secret).ok, true);
});

test('revoke immediate: verify and manual die, other account cannot revoke', () => {
  const desk = makeDesk();
  const gen = desk.generate('alice', deviceId, token);
  assert.equal(desk.verify('alice', gen.id, gen.secret).ok, true);
  assert.equal(desk.revoke('bob', gen.id).ok, false);
  assert.equal(desk.revoke('alice', gen.id).ok, true);
  assert.equal(desk.verify('alice', gen.id, gen.secret).ok, false);
  assert.equal(desk.downloadManual('alice', gen.id).ok, false);
});

test('regenerate replaces old key for same device (old secret dead)', () => {
  const desk = makeDesk();
  const a = desk.generate('alice', deviceId, token);
  const b = desk.generate('alice', deviceId, token);
  assert.equal(b.ok, true);
  assert.notEqual(a.id, b.id);
  assert.equal(desk.verify('alice', a.id, a.secret).ok, false);
  assert.equal(desk.verify('alice', b.id, b.secret).ok, true);
});
