'use strict';
const assert = require('node:assert');
const path = require('node:path');
const W = require(path.join(__dirname, '../../..', 'server/ext/deletion-wiring.cjs'));
const STRANGER = path.join(__dirname, '../../..', 'server/ext');
const { createAccountSelfService, DELETION_CHECKLIST } = require(path.join(STRANGER, 'account-selfservice-core'));
const fs = require('node:fs'), os = require('node:os');

let n = 0; const ok = (name, cond) => { assert(cond, name); n++; console.log('PASS', name); };
const T0 = 1_800_000_000_000;
const goodClock = (nowFn) => W.createAuthorityClock({
  now: nowFn, monotonic: () => nowFn() - T0,
  probe: () => ({ synchronized: true, offsetMs: 12, probedAt: nowFn(), source: 'chronyc' }),
});
function goodSteps(calls) {
  const steps = {};
  for (const g of W.GOVERNANCE_18) if (g.kind === 'purge') {
    const fn = async (u) => { if (calls) calls.push(g.id + ':' + u); return { ok: true }; };
    fn.semantics = g.semantics; fn.idempotent = true; fn.available = () => true;
    steps[g.id] = fn;
  }
  return steps;
}
function approvalFor(dryList, now, extra = {}) {
  return { id: 'APR-TEST-1', approver: 'parent-line', approvedAt: now - 1000,
    expiresAt: now + 3600000, scope: 'account-delete-sweep',
    dryListHash: dryList.listHash, maxBatch: 10,
    governance: Object.fromEntries(W.GOVERNANCE_18.map((g) => [g.id, g.kind])),
    waivedGaps: W.AUTHORITY_GAPS.map((g) => ({ id: g.id, reason: 'test', approver: 'parent-line', expiresAt: now + 3600000 })),
    ...extra };
}

(async () => {
  // 治理表与清单对齐
  ok('governance 18 aligns checklist', W.GOVERNANCE_18.length === 18 &&
    W.GOVERNANCE_18.every((g, i) => g.id === DELETION_CHECKLIST[i].id && g.kind === DELETION_CHECKLIST[i].kind));
  ok('authority gaps 1 beyond 18 (device-fingerprint)', W.AUTHORITY_GAPS.length === 1 && W.AUTHORITY_GAPS[0].id === 'device-fingerprint');

  // default-off
  ok('mode default off', W.parseMode({}) === 'off' && W.parseMode({ QFEXT_ACCOUNT_DELETE_EXECUTE: '0' }) === 'off' &&
    W.parseMode({ QFEXT_ACCOUNT_DELETE_EXECUTE: 'yes' }) === 'off' &&
    W.parseMode({ QFEXT_ACCOUNT_DELETE_EXECUTE: 'dry' }) === 'dry' &&
    W.parseMode({ QFEXT_ACCOUNT_DELETE_EXECUTE: '1' }) === 'armed-request');
  ok('social default disarmed', !W.socialArmed({}) && W.socialArmed({ QFEXT_SOCIAL_DELETE: '1' }));

  // 时间源解析 + 信任
  ok('timedatectl parse', W.parseTimedatectl('NTPSynchronized=yes\n').synchronized === true &&
    W.parseTimedatectl('foo=bar') === null);
  const ch = W.parseChronycTracking('System time     : 0.000123456 seconds fast of NTP time\nLeap status     : Normal\n');
  ok('chronyc parse', ch.synchronized && ch.offsetMs === 0);
  let now = T0;
  ok('clock trusted with fresh probe', goodClock(() => now).check().trusted);
  ok('clock untrusted no probe', !W.createAuthorityClock({ now: () => now, monotonic: () => 0 }).check().trusted);
  ok('clock untrusted stale probe', !W.createAuthorityClock({ now: () => now, monotonic: () => 0,
    probe: () => ({ synchronized: true, offsetMs: 0, probedAt: now - 3600000 }) }).check().trusted);
  ok('clock untrusted big offset', !W.createAuthorityClock({ now: () => now, monotonic: () => 0,
    probe: () => ({ synchronized: true, offsetMs: 60000, probedAt: now }) }).check().trusted);
  { let wall = T0, mono = 0;
    const c = W.createAuthorityClock({ now: () => wall, monotonic: () => mono,
      probe: () => ({ synchronized: true, offsetMs: 0, probedAt: wall }) });
    c.check(); wall += 3600000; mono += 1000; // 墙钟跳 1h、单调只走 1s
    ok('clock untrusted wall jump', !c.check().trusted); }

  // authVerified 断言
  const secret = 'test-internal-secret';
  const replay = new Map();
  const mk = (claims) => W.signAuthAssertion(secret, { iat: now, exp: now + 60000, ...claims });
  const good = mk({ username: 'a@qfremote.top', method: 'password', interactive: true });
  ok('assertion verifies', W.verifyAuthAssertion(secret, good, { username: 'a@qfremote.top', now, replayStore: replay }).ok);
  ok('assertion replay rejected', W.verifyAuthAssertion(secret, good, { username: 'a@qfremote.top', now, replayStore: replay }).reason === 'replayed');
  ok('client boolean not accepted', !W.verifyAuthAssertion(secret, true, { username: 'a@qfremote.top', now }).ok);
  ok('refresh method rejected', W.verifyAuthAssertion(secret,
    mk({ username: 'a@qfremote.top', method: 'refresh', interactive: false }),
    { username: 'a@qfremote.top', now }).reason === 'not-interactive-login');
  ok('admin actor rejected', W.verifyAuthAssertion(secret,
    mk({ username: 'a@qfremote.top', method: 'password', interactive: true, actor: 'admin' }),
    { username: 'a@qfremote.top', now }).reason === 'not-self');
  ok('subject mismatch rejected', !W.verifyAuthAssertion(secret,
    mk({ username: 'b@qfremote.top', method: 'passkey', interactive: true }),
    { username: 'a@qfremote.top', now }).ok);
  ok('expired rejected', W.verifyAuthAssertion(secret,
    W.signAuthAssertion(secret, { username: 'a@qfremote.top', method: 'password', interactive: true, iat: now - 120000, exp: now - 60000 }),
    { username: 'a@qfremote.top', now }).reason === 'expired');
  ok('wrong secret rejected', !W.verifyAuthAssertion('other', good, { username: 'a@qfremote.top', now }).ok);

  // 登录自动取消全语义（真 svc 隔离）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-delwire-'));
  now = T0;
  const replayStore = W.createFileReplayStore(path.join(dir, 'jti.json'));
  const svc = createAccountSelfService({ dataDir: path.join(dir, 'a'), now: () => now, coolingMs: 15 * 86400000,
    resolveSubject: () => 'registered-a',
    consumeLogin: W.createConsumeLogin({ secret, replayStore, now: () => now }) });
  const clock = goodClock(() => now);
  await svc.requestDeletion({ username: 'a@qfremote.top', password: 'pw', confirmText: '注销' },
    { verifyPassword: async () => true });
  const noAssert = await W.handleAuthenticatedLogin({ svc, clock, secret, replayStore: new Map(),
    username: 'a@qfremote.top', assertion: null });
  ok('no assertion no cancel', !noAssert.cancelled && svc.deletionStatus('a@qfremote.top').pending);
  const silent = await W.handleAuthenticatedLogin({ svc, clock, secret, replayStore: new Map(),
    username: 'a@qfremote.top',
    assertion: mk({ username: 'a@qfremote.top', method: 'probe', interactive: false }) });
  ok('silent/probe no cancel', !silent.cancelled && svc.deletionStatus('a@qfremote.top').pending);
  now += 86400000; // 冷静期内第 2 天本人登录
  const cancelled = await W.handleAuthenticatedLogin({ svc, clock, secret, replayStore: new Map(),
    username: 'a@qfremote.top',
    assertion: W.signAuthAssertion(secret, { username: 'a@qfremote.top', subject: 'registered-a', method: 'password', interactive: true, iat: now, exp: now + 60000 }) });
  ok('interactive login auto-cancels no 2nd password', cancelled.cancelled && !svc.deletionStatus('a@qfremote.top').pending &&
    cancelled.status === 'cancelled');
  // 再申请 -> 到期界不恢复
  await svc.requestDeletion({ username: 'a@qfremote.top', password: 'pw', confirmText: '注销' },
    { verifyPassword: async () => true });
  now += 15 * 86400000; // 正好到期界
  const atBoundary = await W.handleAuthenticatedLogin({ svc, clock, secret, replayStore: new Map(),
    username: 'a@qfremote.top',
    assertion: W.signAuthAssertion(secret, { username: 'a@qfremote.top', method: 'passkey', interactive: true, iat: now, exp: now + 60000 }) });
  ok('boundary login does not restore', !atBoundary.cancelled && atBoundary.reason === 'cooling-expired' &&
    svc.deletionStatus('a@qfremote.top').pending);
  // 时钟不信任：不取消也不删
  const badClock = W.createAuthorityClock({ now: () => now, monotonic: () => 0 });
  const held = await W.handleAuthenticatedLogin({ svc, clock: badClock, secret, replayStore: new Map(),
    username: 'a@qfremote.top',
    assertion: W.signAuthAssertion(secret, { username: 'a@qfremote.top', method: 'password', interactive: true, iat: now, exp: now + 60000 }) });
  ok('untrusted clock holds cancel', !held.cancelled && held.reason === 'clock-untrusted');

  // dry-list：零处置步
  const calls = [];
  const steps = goodSteps(calls);
  const dry = await W.runSweep({ env: { QFEXT_ACCOUNT_DELETE_EXECUTE: 'dry' }, svc, steps, clock,
    storageAvailable: true, auditAvailable: true, lockHeld: true });
  ok('dry lists due, zero step calls', dry.code === 'DRY_RUN' && dry.dryList.count === 1 && calls.length === 0);
  ok('dry list hashed usernames', !JSON.stringify(dry.dryList).includes('a@qfremote.top'));
  const off = await W.runSweep({ env: {}, svc, steps, clock });
  ok('off sweep held', off.code === 'NOT_ARMED' && calls.length === 0);

  // armed 前置：=1 无批准拦；blocker 一次列全
  const noApproval = await W.runSweep({ env: { QFEXT_ACCOUNT_DELETE_EXECUTE: '1' }, svc, steps, clock,
    storageAvailable: true, auditAvailable: true, lockHeld: true });
  ok('armed without approval blocked', noApproval.code === 'PRECHECK_FAILED' &&
    noApproval.blockers.includes('approval-missing') && calls.length === 0);
  const pre = W.armedPrechecks({ env: { QFEXT_ACCOUNT_DELETE_EXECUTE: '1' }, steps: {},
    approval: null, clockCheck: { trusted: false, now, reasons: ['ntp-probe-missing'] },
    dryList: dry.dryList, storageAvailable: false, auditAvailable: false, lockHeld: false });
  ok('precheck lists all blockers at once', pre.blockers.length >= 12 &&
    pre.blockers.some((b) => b.startsWith('clock-untrusted')) &&
    pre.blockers.some((b) => b.startsWith('governance-undecided')) &&
    pre.blockers.includes('social-not-armed') && pre.blockers.includes('sweep-lock-not-held'));
  // 名实不符：ban 冒充 delete-account、reset 冒充 delete-profile
  const lying = goodSteps();
  lying['delete-account'].semantics = 'mcdb-ban';
  lying['delete-profile'].semantics = 'profile-reset';
  lying['unbind-devices'].semantics = 'reclaim-keys';
  const pre2 = W.armedPrechecks({ env: { QFEXT_ACCOUNT_DELETE_EXECUTE: '1', QFEXT_SOCIAL_DELETE: '1' },
    steps: lying, approval: approvalFor(dry.dryList, now),
    clockCheck: clock.check(), dryList: dry.dryList,
    storageAvailable: true, auditAvailable: true, lockHeld: true });
  ok('semantics mismatch blocked x3', pre2.blockers.filter((b) => b.startsWith('step-semantics-mismatch')).length === 3);
  // 批准绑 dry 清单：清单变了批准失效
  const staleApproval = approvalFor({ listHash: 'deadbeef', count: 1 }, now);
  ok('approval bound to dry list hash', W.checkApproval(staleApproval, { now, dryList: dry.dryList })
    .includes('approval-drylist-mismatch'));
  ok('approval window >24h blocked', W.checkApproval(
    approvalFor(dry.dryList, now, { expiresAt: now + 48 * 3600000 }), { now, dryList: dry.dryList })
    .includes('approval-window-too-long'));

  // armed 结算：全过 executed、结果可查
  const armed = await W.runSweep({
    env: { QFEXT_ACCOUNT_DELETE_EXECUTE: '1', QFEXT_SOCIAL_DELETE: '1' },
    svc, steps, approval: approvalFor(dry.dryList, now), clock,
    storageAvailable: true, auditAvailable: true, lockHeld: true });
  ok('armed settles executed', armed.run && armed.results[0].ok && armed.results[0].status === 'executed');
  ok('settlement queryable projection', W.statusProjection(svc, 'a@qfremote.top', clock.check()).status === 'executed');
  ok('all purge steps ran once', calls.length === 16);

  // 失败保持 pending + 重试结算（新账号）
  now = T0;
  const svc2 = createAccountSelfService({ dataDir: path.join(dir, 'b'), now: () => now, coolingMs: 1000 });
  await svc2.requestDeletion({ username: 'c@qfremote.top', password: 'pw', confirmText: '注销' },
    { verifyPassword: async () => true });
  now += 2000;
  const clock2 = goodClock(() => now);
  const dry2 = await W.runSweep({ env: { QFEXT_ACCOUNT_DELETE_EXECUTE: 'dry' }, svc: svc2, steps: goodSteps(), clock: clock2 });
  const failSteps = goodSteps();
  failSteps['delete-account'] = Object.assign(async () => ({ ok: false, code: 'MCDB_DOWN' }),
    { semantics: 'delete-account', idempotent: true, available: () => true });
  const envArmed = { QFEXT_ACCOUNT_DELETE_EXECUTE: '1', QFEXT_SOCIAL_DELETE: '1' };
  const r1 = await W.runSweep({ env: envArmed, svc: svc2, steps: failSteps,
    approval: approvalFor(dry2.dryList, now), clock: clock2,
    storageAvailable: true, auditAvailable: true, lockHeld: true });
  ok('step failure stays pending', r1.run && !r1.results[0].ok &&
    svc2.deletionStatus('c@qfremote.top').status === 'pending');
  const r2 = await W.runSweep({ env: envArmed, svc: svc2, steps: goodSteps(),
    approval: approvalFor(dry2.dryList, now), clock: clock2,
    storageAvailable: true, auditAvailable: true, lockHeld: true });
  ok('retry settles executed', r2.results[0].ok && svc2.deletionStatus('c@qfremote.top').status === 'executed');
  // 已取消的单不被扫（竞态复核）
  const r3 = await W.runSweep({ env: envArmed, svc: svc2, steps: goodSteps(),
    approval: approvalFor(W.buildDryList([], now), now), clock: clock2,
    storageAvailable: true, auditAvailable: true, lockHeld: true });
  ok('settled account not re-swept', r3.results.length === 0);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('ALL PASS ' + n + '/' + n);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
