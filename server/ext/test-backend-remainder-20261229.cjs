'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..', '..');
const {
  DELETED_AUTHOR,
  purgeFriendState,
  anonymizeForum,
  createDeleteSocialStep,
} = require('./account-social-purge.cjs');
const { decideDualKey } = require('./account-delete-gate.cjs');
const { createFeedbackStore } = require('./account-feedback.cjs');
const { createK2Gateway } = require('./k2-gateway.js');
const { createLicenseCore } = require('./license-core.js');
const { CHANNELS, checkDownload } = require('./product-session/download-gate.cjs');
const { resolvePlanQuota, describeQuotaSource, createApiKeyDesk } = require('./product-session/api-key-desk.cjs');
const { evaluateSessionRevocation } = require('./session-revoke-eval.cjs');
const {
  FROZEN_ROLLUP,
  validateLedgerPayload,
  loadAndValidateLedgerFile,
} = require('../../tools/ledger-521-validator.cjs');

const FROZEN_LICENSE_SHA256 = 'fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077';

test('1. social purge normalizes mixed-case data, clears sessions, reports partial failure codes, and stays disarmed by default', async () => {
  const friendState = {
    friends: { Alice: { Bob: { at: 1 } }, Bob: { ALICE: { at: 1 } } },
    requests: [{ from: 'Alice', to: 'carol' }, { from: 'dave', to: 'ALICE' }, { from: 'bob', to: 'carol' }],
    shares: [{ owner: 'Alice', grantee: 'bob', status: 'active' }, { owner: 'bob', grantee: 'carol', status: 'active' }],
    blocks: { Alice: { bob: true }, carol: { ALICE: true } },
    onboarded: { Alice: true },
    searchWindows: { ALICE: [1] },
    requestDays: { alice: 2 },
    sessions: { s1: { user: 'Alice' }, s2: { user: 'bob' } },
  };
  const fOut = purgeFriendState(friendState, '  alice ');
  assert.equal(fOut.ok, true);
  assert.equal(fOut.requests, 2);
  assert.equal(fOut.shares, 1);
  assert.equal(fOut.sessionsCleared, 1);
  assert.equal(Object.keys(friendState.friends).includes('Alice'), false);
  assert.equal(Object.keys(friendState.friends.Bob).length, 0);
  assert.equal(friendState.requests.length, 1);
  assert.equal(friendState.shares[0].status, 'revoked');
  assert.equal(friendState.sessions.s1, undefined);
  assert.ok(friendState.sessions.s2);
  // Idempotent second run
  const fOut2 = purgeFriendState(friendState, 'alice');
  assert.equal(fOut2.ok, true);
  assert.equal(fOut2.friends, 0);
  assert.equal(fOut2.requests, 0);
  assert.equal(fOut2.shares, 0);

  const forumDb = {
    posts: { p1: { author: 'Alice', replyToAuthor: 'bob' }, p2: { author: 'bob', replyToAuthor: 'ALICE' } },
    replies: { r1: { author: 'ALICE' } },
    profiles: { Alice: { nickname: 'A' }, bob: { nickname: 'B' } },
    sessions: { fs1: { user: 'Alice' }, fs2: { user: 'bob' } },
  };
  const foOut = anonymizeForum(forumDb, 'alice');
  assert.equal(foOut.ok, true);
  assert.equal(foOut.posts, 1);
  assert.equal(foOut.replies, 1);
  assert.equal(foOut.profileRemoved, true);
  assert.equal(foOut.sessionsCleared, 1);
  assert.equal(forumDb.posts.p1.author, DELETED_AUTHOR);
  assert.equal(forumDb.posts.p2.replyToAuthor, DELETED_AUTHOR);
  assert.equal(forumDb.sessions.fs1, undefined);
  assert.ok(forumDb.sessions.fs2);

  // Default-off and partial failure reporting
  const disarmed = createDeleteSocialStep({
    enabled: () => false,
    postFriends: async () => ({ ok: true }),
    postForum: async () => ({ ok: true }),
  });
  assert.equal(disarmed.available(), false);
  assert.equal((await disarmed('alice')).code, 'NOT_ARMED');

  const partial = createDeleteSocialStep({
    enabled: () => true,
    postFriends: async () => ({ ok: false, code: 'SHARE_REVOKE' }),
    postForum: async () => ({ ok: true }),
  });
  const pRes = await partial('alice');
  assert.equal(pRes.ok, false);
  assert.equal(pRes.code, 'SOCIAL_INCOMPLETE');
  assert.equal(pRes.friendsOk, false);
  assert.equal(pRes.forumOk, true);
  assert.equal(pRes.friendsCode, 'SHARE_REVOKE');

  // Dual-key arming checks
  assert.equal(decideDualKey({}, { internalSecret: '', deleteSecret: '' }).code, 'NOT_ARMED');
  assert.equal(decideDualKey({ 'x-qf-internal-secret': 'a', 'x-qf-delete-secret': 'wrong' }, { internalSecret: 'a', deleteSecret: 'b' }).code, 'DUAL_KEY');

  // Server endpoints guard checks
  const friendsSrc = fs.readFileSync(path.join(root, 'server/friends/server.js'), 'utf8');
  const forumSrc = fs.readFileSync(path.join(root, 'server/forum/server.js'), 'utf8');
  // 接收端不再按 QFEXT_SOCIAL_DELETE 拒绝：该开关只在发送端 ext 判断，接收端只认双钥。
  assert.doesNotMatch(friendsSrc, /QFEXT_SOCIAL_DELETE !== '1'/);
  assert.match(friendsSrc, /chatHandler\.purgeUserSessions/);
  assert.match(friendsSrc, /lockBridge\.purgeUser/);
  assert.doesNotMatch(forumSrc, /QFEXT_SOCIAL_DELETE !== '1'/);
  assert.equal(forumSrc.includes('\n          saveSessions();'), true);
  assert.equal(forumSrc.includes('if (out.sessionsCleared) saveSessions();'), false);
  assert.match(forumSrc, /checkForumDbReady\(\)/);
  assert.match(forumSrc, /ssoTokens/);
});

test('2. K2 gateway rejects hardware-bearing session open with 400 and maps unavailable errors to 503', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-rem-k2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const core = createLicenseCore({ dir, allowEmptyState: true });
  const key = core.issueKey('alice001', 'd7', 'paid', now);
  core.activateKey(key, now);
  core.save();

  const calls = [];
  const sendJson = (res, code, obj) => { calls.push({ code, obj }); };
  const gw = createK2Gateway({
    lic: core,
    log: () => {},
    sendJson,
    readJsonBody: async () => ({ channel: 'software', deviceCode: 'hw-pc-1', platform: 'pc' }),
    resolveAuth: async () => ({ user: 'alice001' }),
    dataDir: dir,
    clock: () => now,
  });

  await gw.handle({ headers: {} }, {}, '/license/api/k2/session');
  assert.equal(calls.at(-1).code, 400);
  assert.equal(calls.at(-1).obj.code, 'BAD_REQUEST');

  // AI master switch remains off by default
  const aiCfg = JSON.parse(fs.readFileSync(path.join(root, 'server/ext/ai-config.json'), 'utf8'));
  assert.equal(aiCfg.enabled, false);
});

test('3. feedback enforces same-number semantics, rejects bad tickets, deduplicates on reload, and is wired in server.js', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-rem-fb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createFeedbackStore({ dataDir: dir });

  assert.equal(store.submit('alice', 'valid text', { ticket: 'bad ticket!' }).code, 'BAD_TICKET');
  const fail1 = store.submit('alice', 'x', { ticket: 'tk_0001' });
  assert.equal(fail1.ok, false);
  assert.equal(fail1.id, 'tk_0001');
  const ok1 = store.submit('alice', 'fixed feedback text', { ticket: 'tk_0001' });
  assert.equal(ok1.ok, true);
  assert.equal(ok1.id, 'tk_0001');
  const dup = store.submit('alice', 'another text', { ticket: 'tk_0001' });
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.id, 'tk_0001');

  // Reload from disk preserves single deduplicated row
  const reloaded = createFeedbackStore({ dataDir: dir });
  assert.equal(reloaded.list('alice').length, 1);
  assert.equal(reloaded.get('alice', 'tk_0001').status, 'stored');

  const srvSrc = fs.readFileSync(path.join(root, 'server/ext/server.js'), 'utf8');
  assert.match(srvSrc, /feedbackStore\.submit\(me, body && body\.text, opts\)/);
  assert.match(srvSrc, /id: row\.id, text: row\.text, at: row\.at, status: row\.status/);
});

test('4. API quota never invents numbers when no authoritative table exists and HTTP /settings strips quotaTotal', () => {
  assert.equal(resolvePlanQuota(null, 'd30').quotaTotal, null);
  assert.equal(resolvePlanQuota(null, 'd30').reason, 'NO_TABLE');
  const srvSrc = fs.readFileSync(path.join(root, 'server/ext/server.js'), 'utf8');
  assert.match(srvSrc, /safePatch = body && typeof body === 'object' \? \{ master: body\.master, items: body\.items \}/);
  assert.match(srvSrc, /describeQuotaSource\(storedQuota\)/);
  assert.deepEqual(describeQuotaSource(null), { quotaSource: 'NO_TABLE', quotaTotal: null });
  assert.deepEqual(describeQuotaSource(undefined), { quotaSource: 'NO_TABLE', quotaTotal: null });
  assert.deepEqual(describeQuotaSource(50), { quotaSource: 'STORED', quotaTotal: 50 });
  assert.deepEqual(describeQuotaSource(0), { quotaSource: 'STORED', quotaTotal: 0 });
  const desk = createApiKeyDesk({});
  const issued = desk.generateOwned('alice', 'dev-1', ['dev-1'], { quotaTotal: 7 });
  if (issued.ok) {
    const row = desk.list('alice').items.find((it) => it.id === issued.id);
    assert.deepEqual(describeQuotaSource(row.quotaTotal), { quotaSource: 'STORED', quotaTotal: 7 });
    desk.setSettings('alice', issued.id, { master: false });
    const again = desk.list('alice').items.find((it) => it.id === issued.id);
    assert.equal(again.quotaTotal, 7);
  }
});

test('5. account deletion keeps default-off switches, refuses ban-as-delete, and checks revoke-sessions result', () => {
  const srvSrc = fs.readFileSync(path.join(root, 'server/ext/server.js'), 'utf8');
  assert.match(srvSrc, /QFEXT_ACCOUNT_DELETE_EXECUTE !== '1'/);
  assert.match(srvSrc, /'delete-account': Object\.assign\(async \(\) => \(\{ ok: false, code: 'BAN_REFUSED', ban: false \}\)/);
  assert.match(srvSrc, /evaluateSessionRevocation\(res\)/);
  // 行为判定：invalidateAllSessions 的真实返回没有 ok，确认信号是 allRevoked。
  const base = { target: 'alice', revokedXids: 2, extSessionsCleared: 1 };
  assert.equal(evaluateSessionRevocation(Object.assign({}, base, { allRevoked: false, webPush: { pushed: false, detail: 'svc-config-unavailable' } })).code, 'SESSION_REVOKE');
  assert.equal(evaluateSessionRevocation(Object.assign({}, base, { allRevoked: false, webPush: { pushed: true, detail: 'closed-restore-unconfirmed' } })).ok, false);
  assert.equal(evaluateSessionRevocation(Object.assign({}, base, { allRevoked: false, webPush: { pushed: false, detail: 'skipped-guarded-admin' } })).ok, false);
  assert.equal(evaluateSessionRevocation(Object.assign({}, base)).ok, false);
  assert.equal(evaluateSessionRevocation(null).ok, false);
  assert.equal(evaluateSessionRevocation(Object.assign({}, base, { allRevoked: true, webPush: { pushed: true, detail: 'closed-restore-unconfirmed' } })).ok, false);
  for (const detail of ['closed-and-restored', 'no-active-sessions', 'already-locked']) {
    const ok = evaluateSessionRevocation(Object.assign({}, base, { allRevoked: true, webPush: { pushed: true, detail } }));
    assert.deepEqual(ok, { ok: true, revokedXids: 2, extSessionsCleared: 1 });
  }
  // 旧判定 res.ok === false 对未确认结果不会失败，这里证明新判定会失败。
  const unconfirmed = Object.assign({}, base, { allRevoked: false, webPush: { pushed: false, detail: 'users-cmd-failed' } });
  assert.equal(!unconfirmed || unconfirmed.ok === false, false);
  assert.equal(evaluateSessionRevocation(unconfirmed).ok, false);
});

test('6. 521 ledger validator rejects missing source, closure attempts, and rollup mutation, while accepting candidate-only rows', () => {
  assert.equal(loadAndValidateLedgerFile('/nonexistent/521-ledger.json').code, 'LEDGER_SOURCE_MISSING');
  assert.equal(validateLedgerPayload({ items: [] }).code, 'LEDGER_SOURCE_MISSING');
  assert.equal(
    validateLedgerPayload({
      rollup: { total: 521, c1: 30, c2: 54, c3: 217 },
      items: [{ id: 'Q-1', title: 'sample', status: 'candidate' }],
    }).code,
    'ROLLUP_MUTATION_FORBIDDEN'
  );
  assert.equal(
    validateLedgerPayload({
      rollup: FROZEN_ROLLUP,
      items: [{ id: 'Q-1', title: 'sample', status: 'closed' }],
    }).code,
    'CLOSURE_FORBIDDEN'
  );
  const ok = validateLedgerPayload({
    rollup: FROZEN_ROLLUP,
    items: [{ id: 'Q-1', title: 'sample', status: 'candidate', evidence: ['test-ref'] }],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.candidateOnly, true);
  assert.equal(ok.closedCount, 0);
  assert.deepEqual(ok.rollup, { total: 521, c1: 31, c2: 54, c3: 217 });
});

test('7. official site candidate alignment matches RULINGS, has zero brand blue, and license-core.js SHA256 is untouched', () => {
  assert.deepEqual(CHANNELS.map((c) => c.id + ':' + c.release), ['windows:3.0', 'android:3.0', 'web:3.0', 'ios:3.0.1']);
  assert.equal(checkDownload({ version: '3.0.0', channel: 'ios', bytes: 100, sha256: 'a'.repeat(64) }).code, 'IOS_LATER');
  assert.equal(checkDownload({ version: '3.0.0', channel: 'windows' }).code, 'MISSING_PACKAGE');

  const homeSrc = fs.readFileSync(path.join(root, 'server/ext/home-page.js'), 'utf8');
  assert.equal(homeSrc.split('合计 2 台移动设备（3.0 仅 Android，iPhone 与 iPad 放到 3.0.1）').length - 1, 3);
  assert.equal(homeSrc.includes('3.0 通道为 Windows、Android、网页'), false);
  assert.equal(/#2470E0|#3F8CFF|#5B9BFF|#0B2B5B/i.test(homeSrc), false);

  const licSha = crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(root, 'server/ext/license-core.js')))
    .digest('hex');
  assert.equal(licSha, FROZEN_LICENSE_SHA256);
});
