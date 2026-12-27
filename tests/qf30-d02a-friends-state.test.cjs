'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStrictStateStore } = require('../server/shared/strict-state.js');
const { newState, normalizeState } = require('../server/friends/server.js');

function fixture(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-d02a-'));
  const file = path.join(dir, 'friends-state.json');
  if (initial !== undefined) fs.writeFileSync(file, typeof initial === 'string' ? initial : JSON.stringify(initial));
  const store = createStrictStateStore({ file, service: 'friends', empty: newState, normalize: normalizeState });
  return { dir, file, store };
}
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('D02a fresh state, atomic first save, legacy fields and record IDs round-trip', () => {
  const { dir, file, store } = fixture();
  try {
    const fresh = store.load();
    assert.deepEqual(fresh, newState());
    assert.equal(fs.existsSync(file), false, 'loading must not create an empty table');
    fresh.friends.alice = { bob: 1700000000000 };
    fresh.requests.push({ id: 'request-42', from: 'alice', to: 'bob', at: 1700000000000 });
    fresh.shares.push({ id: 'share-7', owner: 'alice', grantee: 'bob', meshid: 'mesh-1', status: 'active' });
    store.save(fresh);
    assert.equal(fs.existsSync(file + '.initialized'), true);
    assert.equal(fs.readdirSync(dir).filter((name) => name.includes('.tmp-')).length, 0);
    const reloaded = createStrictStateStore({ file, service: 'friends', empty: newState, normalize: normalizeState }).load();
    assert.equal(reloaded.friends.alice.bob, 1700000000000);
    assert.equal(reloaded.requests[0].id, 'request-42');
    assert.equal(reloaded.shares[0].id, 'share-7');
    // Older records may lack a newly introduced top-level table; defaults fill
    // only absent tables. Present tables keep all existing rows and IDs.
    fs.writeFileSync(file, JSON.stringify({ friends: { alice: { bob: 9 } } }));
    const legacy = store.load();
    assert.deepEqual(legacy.friends, { alice: { bob: 9 } });
    assert.deepEqual(legacy.requests, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D02a truncated or wrong-shape existing state never becomes a writable empty state', () => {
  for (const bad of ['{"friends":', 'null', '[]', JSON.stringify({ friends: [] }), JSON.stringify({ requests: {} }), JSON.stringify({ sessions: [] })]) {
    const { dir, file, store } = fixture(bad);
    try {
      const before = hash(file);
      assert.throws(() => store.load(), (error) => error.code === 'STATE_UNAVAILABLE');
      assert.throws(() => store.save(newState()), (error) => error.code === 'STATE_UNAVAILABLE');
      assert.equal(hash(file), before, 'damaged original bytes must remain untouched');
      assert.equal(fs.existsSync(file + '.initialized'), false, 'failed load must not mark the file initialized');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('D02a initialized state disappearing refuses both same-process save and a restart', () => {
  const first = fixture({ friends: { alice: { bob: 11 } }, requests: [{ id: 'r1' }] });
  try {
    const original = fs.readFileSync(first.file);
    const state = first.store.load();
    assert.equal(fs.existsSync(first.file + '.initialized'), true);
    fs.unlinkSync(first.file);
    assert.throws(() => first.store.save(state), (error) => error.code === 'STATE_UNAVAILABLE');
    const restarted = createStrictStateStore({ file: first.file, service: 'friends', empty: newState, normalize: normalizeState });
    assert.throws(() => restarted.load(), (error) => error.code === 'STATE_UNAVAILABLE');
    fs.writeFileSync(first.file, original);
    const recovered = createStrictStateStore({ file: first.file, service: 'friends', empty: newState, normalize: normalizeState }).load();
    assert.deepEqual(recovered.friends, { alice: { bob: 11 } });
    assert.equal(recovered.requests[0].id, 'r1');
  } finally { fs.rmSync(first.dir, { recursive: true, force: true }); }
});

test('D02a read-only or externally corrupted state blocks writes and keeps last committed view', () => {
  const { dir, file, store } = fixture({ friends: { alice: { bob: 5 } }, requests: [{ id: 'keep-me' }] });
  try {
    const state = store.load();
    state.requests.push({ id: 'new-row' });
    store.save(state);
    const good = fs.readFileSync(file);
    const goodHash = hash(file);
    fs.chmodSync(file, 0o444);
    state.requests.push({ id: 'must-not-save' });
    assert.throws(() => store.save(state), (error) => error.code === 'STATE_UNAVAILABLE');
    assert.equal(hash(file), goodHash);
    assert.equal(store.restore().requests.at(-1).id, 'new-row', 'failed save rolls back in-memory projection');
    fs.chmodSync(file, 0o644);

    // A later external corruption is also detected before replacement. The
    // file is left byte-for-byte for an operator to recover; it is not reset.
    fs.writeFileSync(file, '{"friends":');
    const corruptHash = hash(file);
    assert.throws(() => store.save({ ...state, requests: [{ id: 'overwrite-attempt' }] }), (error) => error.code === 'STATE_UNAVAILABLE');
    assert.equal(hash(file), corruptHash);
    assert.equal(store.restore().requests.at(-1).id, 'new-row');
    // Restore the validated snapshot; a new process can load it again.
    fs.writeFileSync(file, good);
    const recovered = createStrictStateStore({ file, service: 'friends', empty: newState, normalize: normalizeState }).load();
    assert.equal(recovered.requests.at(-1).id, 'new-row');
  } finally { try { fs.chmodSync(file, 0o644); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D02a an invalid in-memory mutation and another failed store never touch valid files', () => {
  const a = fixture({ friends: { alice: { bob: 12 } } });
  const b = fixture('{broken');
  try {
    const before = hash(a.file);
    const state = a.store.load();
    state.friends = [];
    assert.throws(() => a.store.save(state), (error) => error.code === 'STATE_UNAVAILABLE');
    assert.equal(hash(a.file), before);
    assert.equal(a.store.restore().friends.alice.bob, 12);
    const badHash = hash(b.file);
    assert.throws(() => b.store.load(), (error) => error.code === 'STATE_UNAVAILABLE');
    assert.equal(hash(b.file), badHash);
    assert.equal(a.store.restore().friends.alice.bob, 12, 'independent service data remains usable');
  } finally { fs.rmSync(a.dir, { recursive: true, force: true }); fs.rmSync(b.dir, { recursive: true, force: true }); }
});
