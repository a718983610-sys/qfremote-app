'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStrictStateStore } = require('../server/shared/strict-state.js');
const { emptyFreezeState, normalizeFreezeState, emptyAppealsState, normalizeAppealsState } = require('../server/loginshim/state-schema.js');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function fixture(fileName, initial, empty, normalize, service) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-d02c-'));
  const file = path.join(dir, fileName);
  if (initial !== undefined) fs.writeFileSync(file, typeof initial === 'string' ? initial : JSON.stringify(initial));
  return { dir, file, store: createStrictStateStore({ file, service, empty, normalize }) };
}

test('D02c freeze and appeals fresh state, legacy null rows and record IDs round-trip', () => {
  const f = fixture('freeze.json', undefined, emptyFreezeState, normalizeFreezeState, 'loginshim-freeze');
  const a = fixture('appeals.json', undefined, emptyAppealsState, normalizeAppealsState, 'loginshim-appeals');
  try {
    assert.deepEqual(f.store.load(), { accounts: {} });
    assert.deepEqual(a.store.load(), { appeals: [] });
    const freeze = f.store.load();
    freeze.accounts.alice = { day: '2026-12-27', fails: 5, frozen: true };
    f.store.save(freeze);
    assert.equal(createStrictStateStore({ file: f.file, service: 'loginshim-freeze', empty: emptyFreezeState, normalize: normalizeFreezeState }).load().accounts.alice.frozen, true);
    fs.writeFileSync(a.file, JSON.stringify({ appeals: [null, { id: 'A-1', key: 'alice', status: 'pending', freezeDay: '2026-12-27' }, { id: 'A-2', key: 'bob', status: 'approved' }], other: 7 }));
    const appeals = a.store.load();
    assert.deepEqual(appeals.appeals.map((x) => x.id), ['A-1', 'A-2']);
    assert.equal(appeals.other, 7);
    appeals.appeals.push({ id: 'A-3', key: 'alice', status: 'pending' });
    a.store.save(appeals);
    assert.deepEqual(createStrictStateStore({ file: a.file, service: 'loginshim-appeals', empty: emptyAppealsState, normalize: normalizeAppealsState }).load().appeals.map((x) => x.id), ['A-1', 'A-2', 'A-3']);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); fs.rmSync(a.dir, { recursive: true, force: true }); }
});

test('D02c damaged freeze/appeals shapes refuse load and writing without changing bytes', () => {
  for (const [name, empty, normalize, bad] of [
    ['freeze', emptyFreezeState, normalizeFreezeState, ['{"accounts":', 'null', '[]', '{"accounts":[]}', '{}']],
    ['appeals', emptyAppealsState, normalizeAppealsState, ['{"appeals":', 'null', '[]', '{"appeals":{}}', '{}']],
  ]) {
    for (const invalid of bad) {
      const f = fixture(name + '.json', invalid, empty, normalize, 'loginshim-' + name);
      try {
        const before = hash(f.file);
        assert.throws(() => f.store.load(), (e) => e.code === 'STATE_UNAVAILABLE');
        assert.throws(() => f.store.save(empty()), (e) => e.code === 'STATE_UNAVAILABLE');
        assert.equal(hash(f.file), before);
      } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
    }
  }
});

test('D02c read-only and initialized-missing freeze or appeals refuse replacement and retain last projection', () => {
  for (const [name, empty, normalize, initial] of [
    ['freeze', emptyFreezeState, normalizeFreezeState, { accounts: { alice: { fails: 4 } }, meta: { version: 1 } }],
    ['appeals', emptyAppealsState, normalizeAppealsState, { appeals: [{ id: 'keep', status: 'pending' }], meta: { version: 1 } }],
  ]) {
    const f = fixture(name + '.json', initial, empty, normalize, 'loginshim-' + name);
    try {
      const state = f.store.load();
      f.store.save(state);
      const before = hash(f.file);
      fs.chmodSync(f.file, 0o444);
      assert.throws(() => f.store.save(state), (e) => e.code === 'STATE_UNAVAILABLE');
      assert.equal(hash(f.file), before);
      assert.deepEqual(f.store.restore(), state);
      fs.chmodSync(f.file, 0o644);
      fs.unlinkSync(f.file);
      assert.throws(() => f.store.save(state), (e) => e.code === 'STATE_UNAVAILABLE');
      assert.throws(() => createStrictStateStore({ file: f.file, service: 'restart-' + name, empty, normalize }).load(), (e) => e.code === 'STATE_UNAVAILABLE');
    } finally { try { fs.chmodSync(f.file, 0o644); } catch (_) {} fs.rmSync(f.dir, { recursive: true, force: true }); }
  }
});
