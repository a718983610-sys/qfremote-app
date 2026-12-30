'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-recovery-sessions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sessionsFile = path.join(dir, 'sessions.json'), revokedFile = path.join(dir, 'revoked.json');
  let sessions = { own: { user: 'ALICE', exp: Date.now() + 60000 }, peer: { user: 'bob', exp: Date.now() + 60000 } }, revoked = {};
  fs.writeFileSync(sessionsFile, JSON.stringify(sessions)); fs.writeFileSync(revokedFile, '{}');
  const cache = new Map([['old-xid', { user: 'alice' }], ['peer-xid', { user: 'bob' }]]);
  const sso = new Map([['own-once', { user: 'alice' }], ['peer-once', { user: 'bob' }]]);
  let close = 0, native = 0, web = { pushed: true, detail: 'closed-and-restored' };
  const options = { sessionsFile, revokedFile, ttl: 60000, sessions: () => sessions, revoked: () => revoked,
    cache, sso, publish: (s, r) => { sessions = s; revoked = r; },
    closeSocial: async () => ({ ok: true, allRevoked: true }),
    closeWeb: async () => { close++; return web; }, closeNative: () => { native++; return 1; } };
  async function run() {
    try { return await require('./recovery-session-revoke.cjs').revokeRecoverySessions('alice', options); }
    catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
      // Reproduce against the pre-fix invalidator, with only transport replaced.
      const vm = require('node:vm'), source = fs.readFileSync(require.resolve('./server'), 'utf8');
      const definitions = new Map([...source.matchAll(/(?:async )?function ([a-zA-Z0-9_]+)\([\s\S]*?\n\}/g)]
        .map(m => [m[1], m[0]]));
      const funcs = ['saveSessions', 'saveRevokedXids', 'revokeXidsForUser', 'invalidateAllSessions']
        .map(n => definitions.get(n)).join('\n');
      const invalidate = vm.runInNewContext(funcs + '\ninvalidateAllSessions', {
        fs, path, require, DATA_DIR: dir, sessions, SESSIONS_FILE: sessionsFile,
        revokedXids: revoked, REVOKED_XID_FILE: revokedFile, validateCache: cache, ssoTokens: sso,
        SESSION_TTL_MS: 60000, _acctSelfMod: require('./account-selfservice-core'),
        mcForceCloseUserSessions: options.closeWeb, log() {},
      });
      const receipt = await invalidate('alice');
      return { ...receipt, ok: receipt.allRevoked === true };
    }
  }
  return { dir, sessionsFile, revokedFile, cache, sso, options, run,
    sessions: () => sessions, revoked: () => revoked, calls: () => [close, native], web: v => { web = v; } };
}
test('recovery invalidates only the target web, local and native sessions with persisted receipts', async t => {
  const x = fixture(t), out = await x.run();
  assert.equal(out.ok, true); assert.equal(out.allRevoked, true);
  assert.equal(x.sessions().own, undefined); assert.ok(x.sessions().peer);
  assert.equal(x.cache.has('old-xid'), false); assert.equal(x.cache.has('peer-xid'), true);
  assert.equal(x.sso.has('own-once'), false); assert.equal(x.sso.has('peer-once'), true);
  assert.ok(JSON.parse(fs.readFileSync(x.revokedFile))['old-xid'] > Date.now());
  assert.equal(JSON.parse(fs.readFileSync(x.sessionsFile)).own, undefined);
  assert.deepEqual(x.calls(), [1, 1]);
  assert.doesNotMatch(JSON.stringify(out), /old-xid|own-once|peer-xid/);
});
for (const field of ['sessionsFile', 'revokedFile']) {
  test('failed ' + field + ' persistence remains unconfirmed and a repaired retry finishes', async t => {
    const x = fixture(t);
    fs.mkdirSync(x[field] + '.recovery-tmp');
    fs.mkdirSync(x[field] + '.tmp');
    assert.equal((await x.run()).ok, false);
    assert.ok(x.sessions().own);
    fs.rmdirSync(x[field] + '.recovery-tmp');
    fs.rmdirSync(x[field] + '.tmp');
    assert.equal((await x.run()).ok, true);
  });
}
test('malformed session files are preserved and no remote closure is called', async t => {
  const x = fixture(t), bad = '{"own":null}';
  fs.writeFileSync(x.sessionsFile, bad);
  assert.equal((await x.run()).ok, false);
  assert.equal(fs.readFileSync(x.sessionsFile, 'utf8'), bad);
  assert.deepEqual(x.calls(), [0, 0]);
});
test('a generic push or failed native receipt cannot report all sessions revoked', async t => {
  const x = fixture(t);
  for (const response of [{ pushed: true }, { pushed: false, detail: 'svc-config-unavailable' }, { ok: true }]) {
    x.web(response);
    assert.equal((await x.run()).ok, false);
  }
  x.web({ pushed: true, detail: 'no-active-sessions' });
  x.options.closeNative = () => { throw new Error('native unavailable'); };
  assert.equal((await x.run()).ok, false);
  x.options.closeNative = () => 0;
  assert.equal((await x.run()).ok, true);
});
test('session recovery leaves existing API key policy and other account data unchanged', async t => {
  const x = fixture(t);
  const { createApiKeyDesk } = require('./product-session/api-key-desk.cjs');
  const crypto = require('node:crypto'), token = 'test-device-token';
  const device = crypto.createHash('sha256').update(token).digest('hex');
  const desk = createApiKeyDesk({ dataDir: x.dir,
    lookupDevice: owner => ({ owner, deviceId: device, tokenHash: device, bound: true, lookup: true }) });
  const key = desk.generate('alice', device, token);
  assert.equal(key.ok, true);
  assert.equal((await x.run()).ok, true);
  assert.equal(desk.verify('alice', key.id, key.secret).ok, true, 'password recovery does not invent an API-key revocation rule');
});

test('missing, failed or partial independent social receipts hold recovery completion', async t => {
  const x = fixture(t);
  for (const receipt of [null, { ok: true }, { ok: false }, { ok: true, allRevoked: false }]) {
    x.options.closeSocial = async () => receipt;
    assert.equal((await x.run()).ok, false);
  }
});
