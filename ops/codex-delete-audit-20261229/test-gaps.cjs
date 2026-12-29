'use strict';
// These are gap characterization tests. Passing demonstrates the stated gap
// or safe refusal. It does not demonstrate completed product account deletion.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { createLicenseCore, sha } = require('../../server/ext/license-core');
const { createDeleteSteps } = require('../../server/ext/account-delete-steps.cjs');
const { createAccountSelfService } = require('../../server/ext/account-selfservice-core');
const at = Date.parse('2026-12-01T00:00:00Z');
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-gap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function ledger(t, extra = {}) {
  const dir = folder(t);
  const opts = { dir, allowEmptyState: true, mirrorFile: path.join(dir, 'mirror'),
    registrationServerIPs: [], clock: () => at, ...extra };
  const lic = createLicenseCore(opts);
  lic.registerSuccess('alice123', 'device-alice', '8.8.8.8', at);
  lic.registerSuccess('bob12345', 'device-bob', '1.1.1.1', at);
  return { lic, opts, dir };
}

test('G1 no trusted login issuer is configured, so caller-supplied claims cannot cancel a request', async t => {
  const service = createAccountSelfService({ dataDir: folder(t), now: () => at });
  await service.requestDeletion({ username: 'alice', password: 'x', confirmText: '注销' }, { verifyPassword: () => true });
  const out = await service.cancelDeletion({ username: 'alice',
    loginReceipt: { identityConfirmed: true, kind: 'interactive', actor: 'alice', expiresAt: at + 60000 } });
  assert.equal(out.code, 'LOGIN_VERIFIER_UNAVAILABLE');
  assert.equal(service.deletionStatus('alice').pending, true);
});

test('G2 account authority and fence are absent, and an account-wide automation close port is absent', async () => {
  const local = createDeleteSteps(() => ({}));
  assert.equal((await local['fence-account']('alice')).code, 'ACCOUNT_FENCE_UNAVAILABLE');
  assert.equal((await local['revoke-automation']('alice')).code, 'AUTOMATION_CLOSE_UNAVAILABLE');
});

test('G3 ordinary reclaim revokes bought keys without creating a ban, but Pro and license identity remain', t => {
  const { lic, opts } = ledger(t);
  const key = lic.issueKey('alice123', 'd30', 'paid', at, { orderId: 'local-test-order' });
  const token = 'local-device-token-alice';
  assert.equal(lic.bindKey('alice123', key.str, token, 'pc', at).ok, true);
  assert.equal(lic.proveApiDevice('alice123', sha(token), token, at).bound, true);
  lic.grantProDays('alice123', 30, 'paid', at, { orderId: 'pro-order' });
  lic.grantPermanentPro('alice123', 'invite', at, { grantId: 'perm-pro' });
  assert.equal(lic.reclaimAccountKeys('alice123', at + 1000).ok, true);
  const fresh = createLicenseCore(opts);
  assert.equal(fresh.activateIssuedKey('alice123', key.id, at + 1001).ok, false);
  assert.equal(fresh.proveApiDevice('alice123', sha(token), token, at + 1001).bound, false);
  assert.equal(fresh.activeKeys('alice123', at + 1001).length, 0);
  assert.equal(fresh.activeBansFor('alice123', at + 1001).length, 0);
  assert.ok(fresh.activeKeys('bob12345', at + 1001).length > 0);
  assert.equal(fresh.proState('alice123', at + 1001).permanent, true);
  assert.equal(fresh.revokePermanentPro('alice123', 'test-only', at + 2000).ok, true);
  assert.equal(fresh.proState('alice123', at + 2000).proActive, true, 'limited Pro was deliberately restored');
  assert.ok(fresh.state().accounts.alice123);
});

test('G3 frozen reclaim can mutate memory before a failed disk write, then a NO_LIVE_KEYS retry still has live keys on disk', t => {
  const { lic, opts } = ledger(t);
  lic.issueKey('alice123', 'd30', 'paid', at);
  const tmp = lic._file + '.tmp-' + process.pid;
  fs.mkdirSync(tmp);
  assert.throws(() => lic.reclaimAccountKeys('alice123', at + 1000));
  assert.equal(lic.activeKeys('alice123', at + 1000).length, 0);
  assert.ok(createLicenseCore(opts).activeKeys('alice123', at + 1000).length > 0);
  fs.rmdirSync(tmp);
  assert.equal(lic.reclaimAccountKeys('alice123', at + 1000).code, 'NO_LIVE_KEYS');
  assert.ok(createLicenseCore(opts).activeKeys('alice123', at + 1000).length > 0);
});

test('G4 registration purge rejects absent authority, stale rows and stale generations, then persists exact approved rows only', t => {
  let approval;
  const { lic, opts } = ledger(t, { verifyClosedRegistrationRows: () => approval });
  const original = fs.readFileSync(lic._file, 'utf8');
  assert.equal(createLicenseCore({ ...opts, verifyClosedRegistrationRows: undefined })
    .purgeRegistrationLedger({ account: 'alice123', subject: 'registration-old' }).ok, false);
  const rows = ['byDevice', 'byIp'].flatMap(bucket => Object.entries(lic.state().regLedger[bucket])
    .filter(([, r]) => r.username === 'alice123').map(([key, r]) => ({ bucket, key, at: r.at })));
  assert.equal(rows.length, 2);
  for (const bad of [
    { account: 'alice123', subject: 'registration-new', rows },
    { account: 'alice123', subject: 'registration-old', rows: rows.map(r => ({ ...r, at: r.at - 1 })) },
    { account: 'alice123', subject: 'registration-old', rows: [rows[0], rows[0]] },
  ]) {
    approval = bad;
    assert.equal(lic.purgeRegistrationLedger({ account: 'alice123', subject: 'registration-old' }).ok, false);
    assert.equal(fs.readFileSync(lic._file, 'utf8'), original);
  }
  // A trusted authority is simulated only in this isolated ledger test.
  approval = { account: 'alice123', subject: 'registration-old', rows };
  assert.equal(lic.purgeRegistrationLedger({ account: 'alice123', subject: 'registration-old' }).removed, 2);
  assert.equal(lic.purgeRegistrationLedger({ account: 'alice123', subject: 'registration-old' }).ok, false,
    'a stale exact-row receipt must not authorize a different row set');
  approval = { ...approval, rows: [] };
  assert.equal(lic.purgeRegistrationLedger({ account: 'alice123', subject: 'registration-old' }).removed, 0);
  assert.equal(createLicenseCore(opts).state().regLedger.byDevice['device-alice'], undefined);
  assert.ok(lic.state().regLedger.byDevice['device-bob']);
  assert.equal(lic.registerCheck('device-alice', '8.8.8.8', at + 1000).allow, true);
});

test('G3 same-contact-email accounts stay separate, but reusing the old license name retains old Pro without a close API', t => {
  const { lic } = ledger(t);
  const email = 'shared-contact@example.test';
  lic.setContact('alice123', email, at);
  lic.setContact('bob12345', email, at);
  lic.grantProDays('alice123', 30, 'paid', at, { orderId: 'old-pro' });
  lic.registerSuccess('alice123', 'replacement-device', '9.9.9.9', at + 15 * 86400000);
  assert.equal(lic.getContact('alice123'), lic.getContact('bob12345'));
  assert.equal(lic.proState('bob12345', at + 15 * 86400000).proActive, false);
  assert.equal(lic.proState('alice123', at + 15 * 86400000).proActive, true);
});

test('G5 administrative unfreeze retains the identity row and skips old-day rows, so it cannot stand in for deletion', async t => {
  const dir = folder(t), file = path.join(dir, 'freeze.json'), secret = path.join(dir, 'secret');
  fs.writeFileSync(secret, 'test-internal');
  const state = { accounts: { alice: { day: '2026-12-01', frozen: true, fails: 5 },
    bob: { day: '2026-12-01', frozen: true, fails: 5 },
    old: { day: '2026-11-30', frozen: true, fails: 5 } } };
  fs.writeFileSync(file, JSON.stringify(state));
  const source = fs.readFileSync(require.resolve('../../server/loginshim/server'), 'utf8');
  const funcs = ['saveFreeze', 'jsonReply', 'handleClearFreeze'].map(name =>
    source.match(new RegExp('(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\}'))[0]);
  const handle = vm.runInNewContext(funcs.join('\n') + '\nhandleClearFreeze', {
    fs, console, Buffer, freezeState: state, FREEZE_FILE: file, LIC_SECRET_FILE: secret,
    todayKey: () => '2026-12-01', atomicWriteJson: (p, v) => fs.writeFileSync(p, JSON.stringify(v)),
  });
  async function request(name) {
    const req = Readable.from([Buffer.from(JSON.stringify({ username: name }))]);
    req.method = 'POST'; req.headers = { 'x-qf-internal-secret': 'test-internal' };
    let body;
    await handle(req, { writeHead() {}, end(b) { body = JSON.parse(b); } });
    return body;
  }
  assert.equal((await request('alice')).wasFrozen, true);
  assert.ok(JSON.parse(fs.readFileSync(file)).accounts.alice);
  assert.equal((await request('old')).wasFrozen, false);
  assert.equal(JSON.parse(fs.readFileSync(file)).accounts.old.frozen, true);
  assert.equal(state.accounts.bob.frozen, true);
});

test('G6 missing theme modules leave the theme deletion adapter explicitly unavailable', async () => {
  for (const name of ['theme-core', 'theme-ai-core']) {
    assert.throws(() => require.resolve('../../server/ext/' + name), { code: 'MODULE_NOT_FOUND' });
  }
  assert.equal((await createDeleteSteps(() => ({}))['delete-theme']('alice')).code, 'THEME_CLOSE_UNAVAILABLE');
});

test('G7 website feedback has unverified contact data without an authenticated owner, so it is not purged by email guesswork', async t => {
  const dir = folder(t);
  const module = { exports: {} };
  const source = fs.readFileSync(require.resolve('../../server/forum/feedback'), 'utf8');
  let smtp = 0;
  vm.runInNewContext(source, { module, exports: module.exports, Buffer, console, process,
    setInterval: () => ({ unref() {} }), setTimeout: () => ({ unref() {} }),
    require: name => name !== 'net' ? require(name) : { connect() {
      smtp++;
      const sock = new EventEmitter();
      sock.setTimeout = () => {};
      sock.destroy = () => {};
      queueMicrotask(() => sock.emit('error', new Error('test SMTP unavailable')));
      return sock;
    } },
  });
  const api = module.exports.createFeedback({ dataDir: dir, logDir: dir });
  const req = Readable.from([Buffer.from(JSON.stringify({ content: 'test-owned-content',
    contact: 'alice@example.test', account: 'bob', subject: 'unverified' }))]);
  req.headers = {}; req.socket = { remoteAddress: '127.0.0.1' };
  const result = new Promise(resolve => api.handlePost(req, { setHeader() {}, writeHead() {}, end: resolve }));
  assert.equal(JSON.parse(await result).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(smtp, 1, 'the SMTP transport is stubbed locally and never contacts a mail service');
  const row = JSON.parse(fs.readFileSync(path.join(dir, 'feedback.jsonl'), 'utf8').trim());
  assert.equal(row.contact, 'alice@example.test');
  assert.equal(row.account, undefined);
  assert.equal(row.subject, undefined);
  assert.equal((await createDeleteSteps(() => ({}))['delete-unattributed-feedback']('alice')).ok, false);
});

test('G8 history detachment has no implemented close port and cannot be marked retained before completion', async () => {
  const step = createDeleteSteps(() => ({}))['detach-retained'];
  assert.equal(step.available(), false);
  assert.equal((await step('alice')).code, 'LICENSE_HISTORY_CLOSE_UNAVAILABLE');
});

test('G9 a new OS boot depends on wall time because no trusted time authority is configured', async t => {
  const dir = folder(t);
  const original = createAccountSelfService({ dataDir: dir, now: () => at, monotonicNow: () => 1000, bootId: 'boot-original' });
  await original.requestDeletion({ username: 'alice', password: 'x', confirmText: '注销' }, { verifyPassword: () => true });
  const ids = require('../../server/ext/account-selfservice-core').DELETION_CHECKLIST.filter(s => s.kind === 'purge').map(s => s.id);
  const steps = Object.fromEntries(ids.map(id => [id, () => ({ ok: true })]));
  const earlyClock = createAccountSelfService({ dataDir: dir, now: () => at + 16 * 86400000,
    monotonicNow: () => 1000, bootId: 'boot-new-os' });
  assert.equal((await earlyClock.executeDue({ steps }))[0].ok, true,
    'a reboot with a bad wall clock cannot infer actual elapsed downtime');
});
