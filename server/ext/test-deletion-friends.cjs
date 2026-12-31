'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { newState, purgeFriendsAccount } = require('../friends/server');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-friends-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'state.json'), friendsFile = path.join(dir, 'friends.json');
  const state = {
    ...newState(), friends: { Alice: { bob: {} }, bob: { ALICE: {}, carol: {} }, carol: { bob: {} } },
    sessions: { s: { user: 'Alice' }, alice: { user: 'bob' } },
    blocks: { ALICE: { bob: true }, carol: { Alice: true, bob: true } },
    requests: [{ from: 'alice', to: 'bob' }, { from: 'carol', to: 'ALICE' }, { from: 'bob', to: 'dave' }],
    shares: [{ id: 'one', status: 'active', owner: 'alice', grantee: 'bob', meshid: 'm1' },
      { id: 'two', status: 'active', owner: 'carol', grantee: 'Alice', meshid: 'm2' },
      { id: 'old', status: 'revoked', owner: 'bob', grantee: 'alice' },
      { id: 'peer', status: 'active', owner: 'bob', grantee: 'carol', meshid: 'm3' }],
    onboarded: { ALICE: [{ meshid: 'm1' }] }, searchWindows: { Alice: [1] }, requestDays: { alice: [2] },
  };
  const save = v => fs.writeFileSync(stateFile, JSON.stringify(v));
  save(state);
  const read = () => JSON.parse(fs.readFileSync(stateFile));
  const calls = [];
  const run = (revoke = () => ({ ok: true })) => purgeFriendsAccount('alice', {
    stateFile, friendsFile, publish() {}, revokeShare(s) { calls.push(s.id); return revoke(s); },
  });
  return { run, save, read, state, stateFile, friendsFile, calls };
}

test('clear both sides of exact owner edges, never a peer session whose opaque id equals the username', async t => {
  const { run, read, calls, friendsFile } = setup(t);
  if (purgeFriendsAccount) assert.equal((await run()).ok, true);
  const next = read();
  assert.equal(next.friends.Alice, undefined);
  assert.deepEqual(next.sessions, { alice: { user: 'bob' } });
  delete next.sessions;
  assert.doesNotMatch(JSON.stringify(next), /alice/i);
  assert.deepEqual(next.shares.map(s => s.id), ['peer']);
  assert.deepEqual(next.requests, [{ from: 'bob', to: 'dave' }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(friendsFile)).pairs, [['bob', 'carol']]);
  assert.equal((await run()).ok, true);
  assert.deepEqual(calls, ['one', 'two']);
});

test('a denied share revocation and a failed gate write do not lose the last confirmed share receipt', async t => {
  const { run, read, calls, friendsFile } = setup(t);
  assert.equal((await run(s => ({ ok: s.id !== 'two' }))).ok, false);
  assert.ok(read().friends.Alice);
  fs.mkdirSync(friendsFile + '.tmp');
  assert.equal((await run()).ok, false);
  fs.rmdirSync(friendsFile + '.tmp');
  assert.equal((await run()).ok, true);
  assert.deepEqual(calls, ['one', 'two', 'two']);
  assert.deepEqual(read().shares.map(s => s.id), ['peer']);
});

test('corruption blocks all work and repaired data is read again', async t => {
  const { run, stateFile, state, calls, save, read } = setup(t);
  for (const raw of ['{bad', '{}', JSON.stringify({ ...state, friends: { bob: [] } }),
    JSON.stringify({ ...state, requests: [null] })]) {
    fs.writeFileSync(stateFile, raw);
    assert.equal((await run()).ok, false);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), raw);
  }
  assert.deepEqual(calls, []);
  save(state);
  assert.equal((await run()).ok, true);
  assert.equal(read().friends.bob.carol != null, true);
});

test('a peer update during remote share revocation is never overwritten by a stale graph', async t => {
  const { run, read, save } = setup(t);
  const out = await run(async s => {
    if (s.id === 'one') {
      const latest = read();
      latest.sessions.newPeer = { user: 'carol' };
      save(latest);
    }
    return { ok: true };
  });
  assert.ok(read().sessions.newPeer);
  if (!out.ok) assert.equal((await run()).ok, true);
  assert.ok(read().sessions.newPeer);
});
