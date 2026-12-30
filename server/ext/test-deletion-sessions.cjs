'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const core = require('./account-selfservice-core');
const source = fs.readFileSync(require.resolve('./server.js'), 'utf8');
const factory = source.match(/function accountDeletionSteps\(\) \{[\s\S]*?\n\}/)[0];

function step(invalidateAllSessions) {
  return vm.runInNewContext('(' + factory + ')()', { invalidateAllSessions, require })['revoke-sessions'];
}

test('the sweep stops before any purge on ambiguous or contradictory web closure', async () => {
  for (const receipt of [null, {}, { allRevoked: true, webPush: { pushed: false } },
    { allRevoked: true, error: 'timeout' }, { allRevoked: true, ok: false },
    core.buildInvalidationReceipt({ webPush: { pushed: true, detail: 'closed-restore-unconfirmed' } }),
    core.buildInvalidationReceipt({ webPush: { pushed: false, detail: 'svc-config-unavailable' } })]) {
    assert.equal((await step(async () => receipt)('alice')).ok, false);
  }
  assert.equal((await step(async () => { throw new Error('offline'); })('alice')).ok, false);
});

test('real web closure receipts may advance the sweep', async () => {
  for (const detail of ['closed-and-restored', 'no-active-sessions', 'already-locked']) {
    const receipt = core.buildInvalidationReceipt({ xidIds: ['X'], extIds: ['Y'], webPush: { pushed: true, detail } });
    assert.equal((await step(async () => receipt)('alice')).ok, true);
  }
});

// Use the real ext functions with private stores and only the MC transport replaced.
function local(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deletion-sessions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const push = async () => ({ pushed: true, detail: 'closed-and-restored' });
  const alice = { user: 'alice', exp: Date.now() + 60000 };
  const bob = { user: 'bob', exp: alice.exp };
  const sessions = { first: alice, second: bob, upper: { ...alice, user: 'ALICE' } };
  const validateCache = new Map([['x', alice], ['y', bob]]);
  const ssoTokens = new Map([['a', alice], ['b', bob]]);
  const data = { fs, path, require, DATA_DIR: dir, SESSION_TTL_MS: 60000, sessions,
    SESSIONS_FILE: path.join(dir, 'sessions.json'), REVOKED_XID_FILE: path.join(dir, 'revoked-xid.json'),
    validateCache, revokedXids: {}, ssoTokens, _acctSelfMod: core, log: () => {}, mcForceCloseUserSessions: push };
  fs.writeFileSync(data.SESSIONS_FILE, JSON.stringify(sessions));
  const funcs = ['saveSessions', 'saveRevokedXids', 'revokeXidsForUser', 'invalidateAllSessions']
    .map(name => source.match(new RegExp('(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\}'))[0]);
  const run = vm.runInNewContext(funcs.join('\n') + '\n' + factory + '\naccountDeletionSteps()["revoke-sessions"]', data);
  return { ...data, run: () => run('alice') };
}

for (const key of ['SESSIONS_FILE', 'REVOKED_XID_FILE']) {
  test('failed ' + key + ' save stays unconfirmed and can be retried in process', async t => {
    const fixture = local(t);
    fs.mkdirSync(fixture[key] + '.tmp');
    assert.equal((await fixture.run()).ok, false);
    fs.rmdirSync(fixture[key] + '.tmp');
    assert.equal((await fixture.run()).ok, true);
    const saved = JSON.parse(fs.readFileSync(fixture.SESSIONS_FILE));
    assert.deepEqual(Object.keys(saved), ['second']);
    assert.equal(JSON.parse(fs.readFileSync(fixture.REVOKED_XID_FILE)).x.user, 'alice');
    assert.equal(fixture.validateCache.has('y'), true);
    assert.equal(fixture.ssoTokens.has('a'), false);
    assert.equal(fixture.ssoTokens.has('b'), true);
  });

  test('unreadable ' + key + ' is never overwritten by cached session state', async t => {
    const fixture = local(t);
    fs.writeFileSync(fixture[key], '{damaged');
    assert.equal((await fixture.run()).ok, false);
    assert.equal(fs.readFileSync(fixture[key], 'utf8'), '{damaged');
  });
}

test('revocation also invalidates one-time SSO grants and mixed-case sessions', async t => {
  const fixture = local(t);
  assert.equal((await fixture.run()).ok, true);
  assert.deepEqual([...fixture.ssoTokens.keys()], ['b']);
  assert.deepEqual(Object.keys(fixture.sessions), ['second']);
  assert.deepEqual([...fixture.validateCache.keys()], ['y']);
});
