'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStrictStateStore } = require('../server/shared/strict-state.js');
const { normalizeRegistrationState } = require('../server/register/server.js');
const empty = () => ({ devices: {}, ipWindows: {}, provisioningPending: {} });
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-d02b-'));
  const file = path.join(dir, 'register-state.json');
  if (initial !== undefined) fs.writeFileSync(file, typeof initial === 'string' ? initial : JSON.stringify(initial));
  return { dir, file, store: createStrictStateStore({ file, service: 'register', empty, normalize: normalizeRegistrationState }) };
}

test('D02b fresh registration state can initialize only once and keeps identifiers', () => {
  const f = fixture();
  try {
    const state = f.store.load();
    assert.deepEqual(state, empty());
    assert.equal(fs.existsSync(f.file), false);
    state.devices.deviceA = { ip: '127.0.0.1', day: '2026-12-27', fails: 2 };
    state.ipWindows['127.0.0.1'] = [100, 200];
    state.provisioningPending['alice1234'] = { username: 'alice1234', deviceHash: 'deviceA', createdAt: 100 };
    f.store.save(state);
    const next = createStrictStateStore({ file: f.file, service: 'register', empty, normalize: normalizeRegistrationState }).load();
    assert.equal(next.devices.deviceA.fails, 2);
    assert.deepEqual(next.ipWindows['127.0.0.1'], [100, 200]);
    assert.equal(next.provisioningPending.alice1234.username, 'alice1234');
    // Existing pre-provisioning files missing the pending table remain valid.
    fs.writeFileSync(f.file, JSON.stringify({ devices: { old: { fails: 1 } }, ipWindows: {} }));
    const legacy = f.store.load();
    assert.equal(legacy.devices.old.fails, 1);
    assert.deepEqual(legacy.provisioningPending, {});
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('D02b bad registration rows are rejected without replacing original bytes', () => {
  for (const bad of ['{"devices":', 'null', '[]', '{"devices":[]}', '{"ipWindows":"no"}', '{"provisioningPending":[]}']) {
    const f = fixture(bad);
    try {
      const before = hash(f.file);
      assert.throws(() => f.store.load(), (e) => e.code === 'STATE_UNAVAILABLE');
      assert.throws(() => f.store.save(empty()), (e) => e.code === 'STATE_UNAVAILABLE');
      assert.equal(hash(f.file), before);
      assert.equal(fs.existsSync(f.file + '.initialized'), false);
    } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test('D02b read-only, disappearance and external corruption stop register writes', () => {
  const f = fixture({ devices: { a: { fails: 1 } }, ipWindows: {}, provisioningPending: { u: { username: 'u' } } });
  try {
    const state = f.store.load();
    const before = hash(f.file);
    fs.chmodSync(f.file, 0o444);
    state.devices.a.fails = 99;
    assert.throws(() => f.store.save(state), (e) => e.code === 'STATE_UNAVAILABLE');
    assert.equal(hash(f.file), before);
    assert.equal(f.store.restore().devices.a.fails, 1);
    fs.chmodSync(f.file, 0o644);
    fs.unlinkSync(f.file);
    assert.throws(() => f.store.save(state), (e) => e.code === 'STATE_UNAVAILABLE');
    assert.throws(() => createStrictStateStore({ file: f.file, service: 'register', empty, normalize: normalizeRegistrationState }).load(), (e) => e.code === 'STATE_UNAVAILABLE');
  } finally { try { fs.chmodSync(f.file, 0o644); } catch (_) {} fs.rmSync(f.dir, { recursive: true, force: true }); }
});
