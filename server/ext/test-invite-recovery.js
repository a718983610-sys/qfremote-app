'use strict';
/* round3 隔离测试：真 HTTP + 假 transport + 假 lic，全合成账号/邮箱，
 * 不发真邮件、不连生产。运行：node server/ext/test-invite-recovery.js */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createGrowthLedger, ACTIVITY_END_MS } = require('./growth-ledger');
const { createRecovery, UNIFORM_ACK } = require('./recovery-core');
const { createInviteRecoveryRoutes } = require('./invite-recovery-routes');

let n = 0;
const ok = (name, cond) => { n += 1; assert(cond, name); console.log(`ok ${n} - ${name}`); };

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-round3-'));
  const sent = [];
  let transportFail = false;
  const transport = { send: async (m) => { if (transportFail) throw new Error('fake-smtp-down'); sent.push(m); return { ok: true }; } };
  const grants = [];
  const lic = {
    grantNormalDays: (u, d, s, now, meta) => grants.push({ kind: 'normal', u, d, grantId: meta.grantId }),
    grantProDays: (u, d, s, now, meta) => grants.push({ kind: 'pro', u, d, grantId: meta.grantId }),
    grantPermanentPro: (u, s, now, meta) => grants.push({ kind: 'permanent-pro', u, grantId: meta.grantId }),
  };
  const contacts = { alice: 'alice@example.invalid' };
  const passwords = {};
  let sessionsRevokedFor = null;
  let launched = true;
  const growth = createGrowthLedger({ dataDir: dir, lic, log: () => {}, isLaunched: () => launched, enqueueReview: () => {} });
  const recovery = createRecovery({
    dataDir: dir, transport,
    lookupEmail: (u) => contacts[u] || null,
    accountExists: (u) => ['alice', 'bob'].includes(u),
    setContact: (u, email) => { contacts[u] = email; },
    hashPassword: async (p) => ({ salt: 's', hash: 'h:' + p }),
    setPasswordHash: async (u, salt, hash) => { passwords[u] = hash; return { ok: true }; },
    invalidateSessions: async (u) => { sessionsRevokedFor = u; return { ok: true, allRevoked: true }; },
  });
  const sendJson = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const readJsonBody = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => resolve(b ? JSON.parse(b) : {})); });
  const routes = createInviteRecoveryRoutes({
    growthLedger: growth, recovery, transport, sendJson, readJsonBody, log: () => {},
    resolveAuth: async (req) => req.headers['x-user'] ? { user: req.headers['x-user'] } : null,
    denyIfBanned: () => false,
  });
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (await routes.handle(req, res, p)) return;
    sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (p, body, user) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(user ? { 'x-user': user } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  const now = Date.now();

  // --- 邀请：发码/绑定/体验确认落账/幂等 ---
  const codeRes = growth.ensureInviteCode('alice', now);
  ok('ensureInviteCode generates', codeRes.ok && /^QF[0-9A-F]{10}$/.test(codeRes.code));
  ok('ensureInviteCode idempotent', growth.ensureInviteCode('alice', now).code === codeRes.code);
  const bind = growth.bindInvite({ invitee: 'bob', code: codeRes.code, registeredAt: now }, now);
  ok('bindInvite bound (no reward before effective)', bind.ok && bind.relation.status === 'bound' && grants.length === 0);
  ok('bindInvite duplicate idempotent', growth.bindInvite({ invitee: 'bob', code: codeRes.code }, now).duplicated === true);
  ok('self-invite rejected', growth.bindInvite({ invitee: 'alice', code: codeRes.code }, now).code === 'SELF_INVITE');
  ok('unknown code rejected', growth.bindInvite({ invitee: 'carol', code: 'QFNOPE0000' }, now).code === 'CODE_NOT_FOUND');
  const eff = growth.confirmEffective('bob', 'device-bind', now, { name: 'experience-hook' });
  ok('confirmEffective nth=1 tier', eff.ok && eff.nth === 1 && eff.reward.inviterNormalDays === 3 && eff.reward.inviteeExtraNormalDays === 3);
  ok('reward hooks: invitee 6d + inviter 3d normal via lic', grants.length === 2 && grants[0].d === 6 && grants[1].d === 3 && grants.every((g) => g.grantId.startsWith('growth:')));
  ok('confirmEffective idempotent, no double grant', growth.confirmEffective('bob', 'again', now).duplicated === true && grants.length === 2);

  // 同设备信号 -> pending_review，不自动发奖；裁定 approve 补发
  growth.bindInvite({ invitee: 'dave', code: codeRes.code, sameDeviceAsInviter: true }, now);
  ok('same-device pending_review blocks auto-confirm', growth.confirmEffective('dave', 'device-bind', now).code === 'PENDING_REVIEW' && grants.length === 2);
  const relId = growth._store().relationByInvitee.dave;
  ok('review approve settles reward', growth.reviewRelation(relId, 'approve', {}, now, 'admin').ok && grants.length === 4);

  // 邀请邮件路由（假 transport）
  const mail = await post('/growth/api/invite-mail', { email: 'friend@example.invalid' }, 'alice');
  ok('invite-mail sent via fake transport with code+deadline', mail.json.ok && sent.length === 1 && sent[0].text.includes(codeRes.code) && sent[0].text.includes('2030-01-01'));
  ok('invite-mail requires auth', (await post('/growth/api/invite-mail', { email: 'x@example.invalid' })).status === 401);
  ok('invite-mail rate limited', (await post('/growth/api/invite-mail', { email: 'y@example.invalid' }, 'alice')).status === 429);

  // 活动截止自动关闭 + 未上线不发码
  ok('activity open before end', growth.activity(ACTIVITY_END_MS - 1).state === 'open');
  ok('activity ended at BJT 2030-01-02 00:00, after-sales kept', growth.activity(ACTIVITY_END_MS).state === 'ended' && growth.activity(ACTIVITY_END_MS).afterSales === true);
  ok('bind after end rejected', growth.bindInvite({ invitee: 'erin', code: codeRes.code }, ACTIVITY_END_MS).code === 'ACTIVITY_CLOSED');
  launched = false;
  ok('not launched: no new code', growth.ensureInviteCode('frank', now).ok === false);
  launched = true;

  // 满 80 -> 永久 Pro 手动领取（30 天窗、只领一次）
  for (let i = 3; i <= 80; i++) {
    growth.bindInvite({ invitee: 'invitee' + i, code: codeRes.code }, now);
    growth.confirmEffective('invitee' + i, 'device-bind', now);
  }
  ok('80 effective, founder complete', growth.viewOf('alice', now).effectiveCount === 80);
  ok('10th/20th Pro grants issued', grants.filter((g) => g.kind === 'pro').length === 2);
  const claim = growth.claimPermanentPro('alice', now + 1000);
  ok('manual claim permanent Pro via lic hook', claim.ok && grants.some((g) => g.kind === 'permanent-pro'));
  ok('claim only once', growth.claimPermanentPro('alice', now + 2000).code === 'ALREADY_CLAIMED');

  // lic 故障 -> pending -> settle 补发
  const growth2 = createGrowthLedger({ dataDir: null, lic: null, isLaunched: () => true });
  const codeCarol = growth2.ensureInviteCode('gina', now).code;
  growth2.bindInvite({ invitee: 'hank', code: codeCarol }, now);
  growth2.confirmEffective('hank', 'device-bind', now);
  ok('lic unavailable queues pending rewards', growth2._store().pendingRewards.length === 2);
  ok('settlePendingRewards reports still pending without lic', growth2.settlePendingRewards(now).stillPending === 2);

  // --- 找回：防枚举 / 令牌生命周期 ---
  const ackReal = await post('/recovery/request', { username: 'alice', email: 'alice@example.invalid' });
  const ackGhost = await post('/recovery/request', { username: 'ghost', email: 'ghost@example.invalid' });
  const ackWrongMail = await post('/recovery/request', { username: 'bob', email: 'wrong@example.invalid' });
  ok('uniform ack anti-enumeration (real=ghost=wrong-email)', JSON.stringify(ackReal.json) === JSON.stringify(ackGhost.json) && JSON.stringify(ackReal.json) === JSON.stringify(ackWrongMail.json) && ackReal.json.code === UNIFORM_ACK.code);
  const resetMail = sent.find((m) => m.to === 'alice@example.invalid');
  ok('reset mail only to bound email', !!resetMail && !sent.some((m) => m.to.includes('ghost') || m.to.includes('wrong')));
  const token = new URL(resetMail.text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
  ok('token plaintext not stored (hash only)', !JSON.stringify(recovery._store()).includes(token));
  const badPw = await post('/recovery/reset', { username: 'alice', token, newPassword: 'short', newPassword2: 'short' });
  ok('weak password rejected without consuming token', badPw.json.ok === false);
  const reset = await post('/recovery/reset', { username: 'alice', token, newPassword: 'New-pass-123', newPassword2: 'New-pass-123' });
  ok('reset ok, sessions revoked, deletion not cancelled', reset.json.ok && sessionsRevokedFor === 'alice' && reset.json.deletionCancelled === false && passwords.alice === 'h:New-pass-123');
  ok('token replay rejected', (await post('/recovery/reset', { username: 'alice', token, newPassword: 'New-pass-456', newPassword2: 'New-pass-456' })).json.code === 'TOKEN_USED');

  // 过期 / 烧毁 / 新发作废旧（直调 core 控制时钟）
  await recovery.requestPasswordReset({ username: 'alice', email: 'alice@example.invalid' }, now + 120e3);
  const mail2 = sent.filter((m) => m.to === 'alice@example.invalid').pop();
  const token2 = new URL(mail2.text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
  ok('expired token rejected at 30min', (await recovery.resetPassword({ username: 'alice', token: token2, newPassword: 'New-pass-789', newPassword2: 'New-pass-789' }, now + 120e3 + 30 * 60e3)).code === 'TOKEN_EXPIRED');
  await recovery.requestPasswordReset({ username: 'alice', email: 'alice@example.invalid' }, now + 200e3);
  const mail3 = sent.filter((m) => m.to === 'alice@example.invalid').pop();
  const token3 = new URL(mail3.text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
  for (let i = 0; i < 5; i++) await recovery.resetPassword({ username: 'alice', token: 'wrong-' + i, newPassword: 'New-pass-789', newPassword2: 'New-pass-789' }, now + 201e3);
  ok('5 wrong guesses burn token', (await recovery.resetPassword({ username: 'alice', token: token3, newPassword: 'New-pass-789', newPassword2: 'New-pass-789' }, now + 202e3)).code === 'TOKEN_USED');

  // transport 故障：ack 仍统一、失败留痕、免冷却可重申
  transportFail = true;
  const ackFail = await post('/recovery/request', { username: 'alice', email: 'alice@example.invalid' });
  ok('transport failure still uniform ack', ackFail.json.code === 'RECOVERY_ACK');
  transportFail = false;
  const sentBefore = sent.length;
  await recovery.requestPasswordReset({ username: 'alice', email: 'alice@example.invalid' }, Date.now() + 1000);
  ok('re-request after delivery failure bypasses cooldown', sent.length === sentBefore + 1);

  // 邮箱绑定验证
  const bindReq = await post('/recovery/email/bind', { email: 'bob@example.invalid' }, 'bob');
  ok('email bind request ack', bindReq.json.ok === true);
  const bindMail = sent.find((m) => m.to === 'bob@example.invalid');
  const bindToken = new URL(bindMail.text.match(/https?:\/\/\S+/)[0]).searchParams.get('token');
  const verify = await post('/recovery/email/verify', { username: 'bob', token: bindToken });
  ok('email verify binds contact', verify.json.ok && contacts.bob === 'bob@example.invalid');
  ok('email bind token one-time', (await post('/recovery/email/verify', { username: 'bob', token: bindToken })).json.ok === false);
  ok('password-reset token cannot verify email (purpose bound)', (await recovery.verifyEmailBind({ username: 'alice', token: token3 }, now)).ok === false);

  // 持久化重载
  const growthReload = createGrowthLedger({ dataDir: dir, lic, isLaunched: () => true });
  ok('growth store persists across reload', growthReload.viewOf('alice', now).effectiveCount === 80 && growthReload.viewOf('alice', now).code === codeRes.code);

  // round4 补：W-071 补填窗 / W-072 结束后禁计数 / 终审驳回禁领 / W-073 分类字段
  const g2 = createGrowthLedger({ lic, isLaunched: () => true });
  const carolCodeR4 = g2.ensureInviteCode('carol', now).code;
  ok('bind backfill after 24h rejected (W-071)', g2.bindInvite({ invitee: 'dave', code: carolCodeR4, registeredAt: now - 25 * 3600e3 }, now).code === 'BIND_WINDOW_CLOSED');
  ok('bind backfill within 24h ok (W-071)', g2.bindInvite({ invitee: 'dave', code: carolCodeR4, registeredAt: now - 23 * 3600e3 }, now).ok === true);
  ok('confirm after activity end rejected (W-072)', g2.confirmEffective('dave', 'experience', ACTIVITY_END_MS).code === 'ACTIVITY_CLOSED');
  const g3 = createGrowthLedger({ lic, isLaunched: () => true });
  const erinCodeR4 = g3.ensureInviteCode('erin', now).code;
  for (let i = 1; i <= 80; i++) { g3.bindInvite({ invitee: 'u' + i, code: erinCodeR4, registeredAt: now }, now); g3.confirmEffective('u' + i, 'experience', now); }
  g3.decideFinalReview('erin', 'reject', 'synthetic', now, 'admin');
  ok('claim after final-review reject blocked', g3.claimPermanentPro('erin', now).code === 'CLAIM_REJECTED');
  ok('official code category recorded (W-073 field)', g3.createOfficialCode({ beneficiary: 'erin', category: 'founder' }, now, 'admin').category === 'founder');

  server.close();
  console.log(`ALL PASS assertions=${n}`);
}
main().catch((e) => { console.error('FAIL', e); process.exit(1); });
