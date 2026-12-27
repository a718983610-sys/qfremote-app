'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStrictStateStore } = require('../server/shared/strict-state.js');
const { emptyPointsState, normalizePointsState } = require('../server/ext/points-state.cjs');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-d02d-'));
  const file = path.join(dir, 'points.json');
  if (initial !== undefined) fs.writeFileSync(file, typeof initial === 'string' ? initial : JSON.stringify(initial));
  return { dir, file, store: createStrictStateStore({ file, service: 'points', empty: emptyPointsState, normalize: normalizePointsState }) };
}

test('D02d fresh points state initializes once and preserves balance/ledger records', () => {
  const f = fixture();
  try {
    const state = f.store.load();
    assert.deepEqual(state, { users: {} });
    assert.equal(fs.existsSync(f.file), false);
    state.users.alice = { totalSeconds: 900, earn: { balance: 42, days: {}, ledger: [{ kind: 'spend', at: 1700000000000, delta: -20, note: 'welfare-1' }], checkinDay: '2026-12-27' } };
    f.store.save(state);
    const again = createStrictStateStore({ file: f.file, service: 'points', empty: emptyPointsState, normalize: normalizePointsState }).load();
    assert.equal(again.users.alice.earn.balance, 42);
    assert.equal(again.users.alice.earn.ledger[0].note, 'welfare-1');
    assert.equal(again.users.alice.totalSeconds, 900);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('D02d corrupt/wrong-shaped points state is refused without overwrite', () => {
  for (const bad of ['{"users":', 'null', '[]', '{}', '{"users":[]}', '{"users":"x"}']) {
    const f = fixture(bad);
    try {
      const before = hash(f.file);
      assert.throws(() => f.store.load(), (e) => e.code === 'STATE_UNAVAILABLE');
      assert.throws(() => f.store.save({ users: {} }), (e) => e.code === 'STATE_UNAVAILABLE');
      assert.equal(hash(f.file), before);
      assert.equal(fs.existsSync(f.file + '.initialized'), false);
    } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test('D02d initialized points ledger missing/read-only/corrupt blocks saves and retains projection', () => {
  const f = fixture({ users: { alice: { totalSeconds: 10, earn: { balance: 3, days: {}, ledger: [], checkinDay: '2026-12-27' } } } });
  try {
    const state = f.store.load();
    const original = fs.readFileSync(f.file);
    const before = hash(f.file);
    fs.chmodSync(f.file, 0o444);
    state.users.alice.earn.balance = 99;
    assert.throws(() => f.store.save(state), (e) => e.code === 'STATE_UNAVAILABLE');
    assert.equal(hash(f.file), before);
    assert.equal(f.store.restore().users.alice.earn.balance, 3);
    fs.chmodSync(f.file, 0o644);
    fs.unlinkSync(f.file);
    assert.throws(() => f.store.save(state), (e) => e.code === 'STATE_UNAVAILABLE');
    assert.throws(() => createStrictStateStore({ file: f.file, service: 'points', empty: emptyPointsState, normalize: normalizePointsState }).load(), (e) => e.code === 'STATE_UNAVAILABLE');
    fs.writeFileSync(f.file, original);
    assert.equal(createStrictStateStore({ file: f.file, service: 'points', empty: emptyPointsState, normalize: normalizePointsState }).load().users.alice.earn.balance, 3);
    fs.writeFileSync(f.file, '{"users":');
    const corrupt = hash(f.file);
    assert.throws(() => f.store.save(state), (e) => e.code === 'STATE_UNAVAILABLE');
    assert.equal(hash(f.file), corrupt);
    assert.equal(f.store.restore().users.alice.earn.balance, 3);
  } finally { try { fs.chmodSync(f.file, 0o644); } catch (_) {} fs.rmSync(f.dir, { recursive: true, force: true }); }
});
