'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const { decideDualKey } = require('../account-delete-gate.cjs');
const { purgeFriendState, anonymizeForum, createDeleteSocialStep } = require('../account-social-purge.cjs');
const { createAccountSelfService, DELETION_CHECKLIST } = require('../account-selfservice-core');
const { createFeedbackStore } = require('../account-feedback.cjs');
const { createApiKeyDesk, resolvePlanQuota } = require('./api-key-desk.cjs');
const { createBoundDevices } = require('./bound-devices.cjs');
const { createLicenseCore } = require('../license-core');
const { signReceipt, parseHostReceipt } = require('./host-receipt.cjs');
const { CHANNELS, checkDownload } = require('./download-gate.cjs');
const { relativeDeadline } = require('../ai-switch');

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

test('social purge stays shut until both keys are presented and a second call is idempotent', () => {
  assert.equal(decideDualKey({}).code, 'NOT_ARMED');
  assert.equal(decideDualKey({ 'x-qf-internal-secret': 'a' }, { internalSecret: 'a', deleteSecret: '' }).code, 'NOT_ARMED');
  assert.equal(decideDualKey({ 'x-qf-internal-secret': 'a', 'x-qf-delete-secret': 'no' }, { internalSecret: 'a', deleteSecret: 'b' }).code, 'DUAL_KEY');
  assert.equal(decideDualKey({ 'x-qf-internal-secret': 'a', 'x-qf-delete-secret': 'b' }, { internalSecret: 'a', deleteSecret: 'b' }).ok, true);
  const state = { friends: { 'a@b.c': { 'b@b.c': 1 }, 'b@b.c': { 'a@b.c': 1 } }, requests: [], shares: [] };
  assert.equal(purgeFriendState(state, 'a@b.c').ok, true);
  const again = purgeFriendState(state, 'a@b.c');
  assert.equal(again.ok, true);
  assert.equal(again.friends, 0);
  const forum = { posts: { p1: { author: 'a@b.c' } }, replies: {}, profiles: { 'a@b.c': { nickname: 'A' } } };
  assert.equal(anonymizeForum(forum, 'a@b.c').ok, true);
  assert.equal(anonymizeForum(forum, 'a@b.c').posts, 0);
  const friends = read('server/friends/server.js');
  const forumSrc = read('server/forum/server.js');
  assert.match(friends, /account-delete-purge/);
  assert.match(forumSrc, /account-delete-purge/);
  assert.match(friends, /decideDualKey/);
  assert.match(forumSrc, /decideDualKey/);
  assert.equal(read('server/ext/server.js').includes("runMcdbOp('ban', u)"), false);
  assert.match(read('server/ext/account-selfservice-core.js'), /禁止借删号执行 ban/);
});

test('a disarmed social step refuses the whole deletion and does not mark it executed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-close-del-'));
  let clock = 5000;
  const svc = createAccountSelfService({ dataDir: dir, now: () => clock, coolingMs: 1 });
  const asked = await svc.requestDeletion(
    { username: 'a@b.c', password: 'pw', confirmText: '注销', ip: '127.0.0.1' },
    { verifyPassword: async () => true }
  );
  assert.equal(asked.ok, true);
  clock = 5001;
  const social = createDeleteSocialStep({
    enabled: () => false,
    postFriends: async () => ({ ok: true }),
    postForum: async () => ({ ok: true }),
  });
  const steps = {};
  for (const item of DELETION_CHECKLIST) {
    if (item.kind !== 'purge') continue;
    steps[item.id] = async () => ({ ok: true });
  }
  steps['delete-social'] = social;
  const account = async () => ({ ok: false, code: 'BAN_REFUSED', ban: false });
  account.available = () => false;
  steps['delete-account'] = account;
  const out = await svc.executeDue({ steps });
  assert.equal(out[0].ok, false);
  assert.equal(out[0].steps.every((s) => s.result === 'NOT_RUN' || s.result === 'RETAINED'), true);
  assert.equal(svc.deletionStatus('a@b.c').status, 'pending');
});

test('feedback keeps one ticket when the first submit fails and the retry succeeds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-close-fb-'));
  const store = createFeedbackStore({ dataDir: dir });
  const bad = store.submit('a@b.c', 'x', { ticket: 'tick01' });
  assert.equal(bad.ok, false);
  assert.equal(bad.id, 'tick01');
  const again = store.submit('a@b.c', 'y', { ticket: 'tick01' });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'VALIDATION');
  assert.equal(again.id, 'tick01');
  const fixed = store.submit('a@b.c', '可用的反馈', { ticket: 'tick01' });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.id, 'tick01');
  const replay = store.submit('a@b.c', '另一段文字', { ticket: 'tick01' });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, 'tick01');
  assert.equal(store.list('a@b.c').filter((r) => r.id === 'tick01').length, 1);
});

test('plan quota is not invented when the table is missing', () => {
  assert.equal(resolvePlanQuota(null, 'd30').quotaTotal, null);
  assert.equal(resolvePlanQuota(null, 'd30').reason, 'NO_TABLE');
  assert.equal(resolvePlanQuota({}, 'd30').reason, 'PLAN_ABSENT');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-close-key-'));
  const desk = createApiKeyDesk({ dataDir: dir });
  const book = createBoundDevices({ dataDir: dir });
  const hash = crypto.createHash('sha256').update('pc').digest('hex');
  book.record('a@b.c', hash);
  const issued = desk.generateOwned('a@b.c', '', book.list('a@b.c'), { plan: 'd30', quotaTotal: 99 });
  assert.equal(issued.ok, true);
  assert.equal(issued.quotaTotal, null);
  book.forget('a@b.c');
  assert.deepEqual(book.list('a@b.c'), []);
});

test('two license cores do not impersonate each other and the frozen file is unchanged', () => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'server/ext/license-core.js'))).digest('hex');
  assert.equal(hash, 'fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077');
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-lic-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-lic-b-'));
  const coreA = createLicenseCore({ dir: a, allowEmptyState: true });
  const coreB = createLicenseCore({ dir: b, allowEmptyState: true });
  const now = Date.parse('2026-12-29T00:00:00Z');
  coreA.registerSuccess('a@b.c', '1'.repeat(64), '', now);
  const issued = coreA.issueKey('a@b.c', 'd30', 'paid', now);
  assert.equal(issued.ok !== false, true);
  assert.equal(coreB.accountKeys('a@b.c').length, 0);
  const secret = 'host-ack-secret-0123456789';
  const raw = signReceipt({ ok: true, account: 'a@b.c', deviceId: 'dev-1', op: 'input', sessionKey: 'sess-1' }, secret);
  const parsed = parseHostReceipt(raw, secret, { account: 'a@b.c', deviceId: 'dev-1', sessionKey: 'sess-1' });
  const other = parseHostReceipt(raw, secret, { account: 'b@b.c', deviceId: 'dev-1', sessionKey: 'sess-1' });
  assert.equal(parsed.ok, true);
  assert.equal(other.ok, false);
});

test('k2 six dependencies are in this tree and the absolute bomb is ignored', () => {
  for (const rel of [
    'qa/k2-prep/ai-adapter.mjs',
    'qa/k2-prep/entitlement.mjs',
    'qa/k2-prep/guard.mjs',
    'qa/k2-prep/host-session.mjs',
    'qa/k2-prep/moderation.mjs',
    'qa/k2-prep/ops09.mjs',
    'server/ext/k2-gateway.js',
    'server/k2-wiring/index.js',
  ]) assert.equal(fs.existsSync(path.join(root, rel)), true, rel);
  assert.equal(relativeDeadline({ disableAt: '2020-01-01T00:00:00Z' }, Date.now()).open, true);
  assert.match(read('server/friends/support/support.js'), /3\.0 现行规则/);
  assert.match(read('server/friends/support/ai-channel.js'), /surfaceEnabled/);
  assert.equal(read('server/ext/ai-config.json').includes('"enabled": false'), true);
  assert.deepEqual(CHANNELS.map((c) => c.id), ['windows', 'android', 'web', 'ios']);
  assert.equal(checkDownload({ version: '3.0.0', channel: 'windows' }).code, 'MISSING_PACKAGE');
  assert.equal(checkDownload({ version: '3.0.0', channel: 'ios', bytes: 1, sha256: 'a'.repeat(64) }).code, 'IOS_LATER');
  const web = ['app.js', 'app.css', 'index.html'].map((n) => read('server/webapp/' + n)).join('\n');
  assert.equal(web.includes('MeshCentral'), false);
  assert.equal(/#2470E0|#3F8CFF|#5B9BFF|#0B2B5B/.test(web), false);
  assert.equal(fs.existsSync(path.join(root, 'windows/agent-heal.js')), true);
  assert.match(read('windows/installer.nsi'), /QFHeal/);
  assert.match(read('windows/package.json'), /agent-heal\.js/);
  let wine = 'absent';
  try { wine = execFileSync('wine', ['--version'], { encoding: 'utf8' }).trim(); } catch (e) { wine = 'absent'; }
  assert.equal(typeof wine, 'string');
});
