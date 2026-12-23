'use strict';
/* ⑥自助改密删号夹具测试：假 deps，绝不碰生产/账号库。 */
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createAccountSelfService, validateNewPassword, DELETION_CHECKLIST, DEFAULT_LOCK_TIMEOUT_MS, PROD_SETPASS_TIMEOUT_MS, decideWebForceClose, buildInvalidationReceipt, isWebPushConfirmed } = require('./account-selfservice-core');
const { accountSecurityPageHtml } = require('./account-selfservice-page');

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

(async () => {
  // ---- 新密码强度 ----
  ok(!validateNewPassword('abc123', 'abc123', 'alice01', 'oldpass1').ok, 'too short');
  ok(!validateNewPassword('abcd1234', 'abcd1235', 'alice01', '').ok, 'mismatch');
  ok(!validateNewPassword('abcd1234', 'abcd1234', 'alice01', 'abcd1234').ok, 'same as old');
  ok(!validateNewPassword('alice01x', 'alice01x', 'alice01x', '').ok, 'same as username');
  ok(!validateNewPassword('aaaaaaaa', 'aaaaaaaa', 'alice01', '').ok, 'repeated char');
  ok(!validateNewPassword('abcdefgh', 'abcdefgh', 'alice01', '').ok, 'single class short');
  ok(validateNewPassword('abcdefghijkl', 'abcdefghijkl', 'alice01', '').ok, 'single class long ok');
  ok(validateNewPassword('abcd1234', 'abcd1234', 'alice01', 'oldpass1').ok, 'letter+digit ok');
  ok(!validateNewPassword('a'.repeat(65), 'a'.repeat(65), 'alice01', '').ok, 'too long');

  // ---- 夹具账号库 ----
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-acct-'));
  let now = 1700000000000;
  const audits = [];
  const users = { alice01: 'oldpass1', bob2024: 'bobpass1' };
  const setCalls = []; const invalidated = [];
  const deps = {
    verifyPassword: async (u, p) => users[u] === p,
    hashPassword: async (p) => ({ salt: 'salt-' + crypto.randomBytes(4).toString('hex'), hash: 'hash(' + p.length + ')' }),
    setPasswordHash: async (u, salt, hash) => { setCalls.push({ u, salt, hash }); return { ok: true }; },
    invalidateSessions: async (u) => { invalidated.push(u); return { revokedXids: 1, extSessionsCleared: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true }; },
  };
  const svc = createAccountSelfService({ dataDir: dir, audit: (e) => audits.push(e), now: () => now, coolingMs: 7 * 24 * 3600000 });

  // 改密：旧密错
  let r = await svc.changePassword({ username: 'alice01', currentPassword: 'wrong999', newPassword: 'newpass22', newPassword2: 'newpass22', ip: '1.2.3.4' }, deps);
  ok(!r.ok && r.code === 'VERIFY_FAILED', 'wrong current rejected');
  ok(setCalls.length === 0, 'no set on wrong current');
  // 改密：成功 + 会话失效 + 审计无密码
  r = await svc.changePassword({ username: 'alice01', currentPassword: 'oldpass1', newPassword: 'newpass22', newPassword2: 'newpass22', ip: '1.2.3.4' }, deps);
  ok(r.ok, 'change ok');
  ok(setCalls.length === 1 && setCalls[0].u === 'alice01' && !JSON.stringify(setCalls).includes('newpass22'), 'set via salt/hash only');
  ok(invalidated.includes('alice01'), 'sessions invalidated');
  ok(audits.some((a) => a.ev === 'account-change-password' && a.ok), 'audit ok');
  ok(!JSON.stringify(audits).includes('newpass22') && !JSON.stringify(audits).includes('oldpass1'), 'audit has no password');
  users.alice01 = 'newpass22'; // 夹具模拟设密生效
  // 改密：通道缺失 fail-closed
  r = await svc.changePassword({ username: 'alice01', currentPassword: 'newpass22', newPassword: 'another33', newPassword2: 'another33', ip: '1.2.3.4' }, { verifyPassword: deps.verifyPassword });
  ok(!r.ok && r.code === 'SETPASS_UNAVAILABLE', 'missing setpass fail-closed');
  // 限流：5 次失败锁 1 小时
  for (let i = 0; i < 5; i++) {
    r = await svc.changePassword({ username: 'bob2024', currentPassword: 'bad' + i + 'xxxx', newPassword: 'newpass22', newPassword2: 'newpass22', ip: '5.6.7.8' }, deps);
  }
  r = await svc.changePassword({ username: 'bob2024', currentPassword: 'bobpass1', newPassword: 'newpass22', newPassword2: 'newpass22', ip: '5.6.7.8' }, deps);
  ok(!r.ok && r.code === 'VERIFY_LOCKED', 'rate limited after 5 fails');
  now += 3600001;
  r = await svc.changePassword({ username: 'bob2024', currentPassword: 'bobpass1', newPassword: 'newpass22', newPassword2: 'newpass22', ip: '5.6.7.8' }, deps);
  ok(r.ok, 'lock expires after 1h');
  users.bob2024 = 'newpass22';

  // ---- 删号申请：二次确认 ----
  r = await svc.requestDeletion({ username: 'alice01', password: 'newpass22', confirmText: '删除', ip: '1.2.3.4' }, deps);
  ok(!r.ok && r.code === 'CONFIRM_MISMATCH', 'confirm text required');
  r = await svc.requestDeletion({ username: 'alice01', password: 'wrong999', confirmText: '注销', ip: '1.2.3.4' }, deps);
  ok(!r.ok && r.code === 'VERIFY_FAILED', 'delete wrong password');
  r = await svc.requestDeletion({ username: 'alice01', password: 'newpass22', confirmText: '注销', ip: '1.2.3.4' }, deps);
  ok(r.ok && r.executeAfter === now + 7 * 24 * 3600000, 'cooling 7d');
  ok(svc.deletionStatus('alice01').pending, 'status pending');
  ok(svc.deletionGate('alice01').deletionPending === true, 'login gate flag');
  r = await svc.requestDeletion({ username: 'alice01', password: 'newpass22', confirmText: '注销', ip: '1.2.3.4' }, deps);
  ok(!r.ok && r.code === 'DELETION_PENDING', 'duplicate request rejected');
  // 冷静期内到期执行不应跑
  let exec = await svc.executeDue({ steps: {} });
  ok(exec.length === 0, 'not executed during cooling');
  // 撤销：错密拒、对密成
  r = await svc.cancelDeletion({ username: 'alice01', password: 'wrong999', ip: '1.2.3.4' }, deps);
  ok(!r.ok, 'cancel wrong password');
  r = await svc.cancelDeletion({ username: 'alice01', password: 'newpass22', ip: '1.2.3.4' }, deps);
  ok(r.ok && !svc.deletionStatus('alice01').pending, 'cancel ok');
  ok(svc.deletionGate('alice01').deletionPending === false, 'gate cleared');

  // ---- 到期执行：步骤缺失 NOT_RUN 不假报 ----
  r = await svc.requestDeletion({ username: 'alice01', password: 'newpass22', confirmText: '注销', ip: '1.2.3.4' }, deps);
  ok(r.ok, 're-request ok');
  now += 7 * 24 * 3600000 + 1;
  r = await svc.cancelDeletion({ username: 'alice01', password: 'newpass22', ip: '1.2.3.4' }, deps);
  ok(!r.ok && r.code === 'COOLING_EXPIRED', 'cancel after cooling refused');
  exec = await svc.executeDue({ steps: {} });
  ok(exec.length === 1 && !exec[0].ok, 'missing steps not executed');
  ok(exec[0].steps.filter((s) => s.result === 'NOT_RUN').length === DELETION_CHECKLIST.filter((c) => c.kind === 'purge').length, 'all purge NOT_RUN');
  ok(exec[0].steps.filter((s) => s.result === 'RETAINED').length === 2, 'retain items marked');
  ok(svc.deletionStatus('alice01').pending, 'still pending for retry');
  // 全步骤夹具成功 → executed + 审计
  const doneSteps = {};
  for (const c of DELETION_CHECKLIST) if (c.kind === 'purge') doneSteps[c.id] = async () => ({ ok: true });
  exec = await svc.executeDue({ steps: doneSteps });
  ok(exec.length === 1 && exec[0].ok, 'execute all steps ok');
  ok(svc.deletionStatus('alice01').status === 'executed', 'status executed');
  ok(audits.some((a) => a.ev === 'account-delete-execute' && a.ok), 'execute audit');
  exec = await svc.executeDue({ steps: doneSteps });
  ok(exec.length === 0, 'executed not re-run');

  // 状态落盘且无密码；重开实例可读
  const raw = fs.readFileSync(path.join(dir, 'account-selfservice.json'), 'utf8');
  ok(!raw.includes('newpass22'), 'state file has no password');
  const svc2 = createAccountSelfService({ dataDir: dir, now: () => now });
  ok(svc2.deletionStatus('alice01').status === 'executed', 'state persisted');

  // ---- 网页入口 ----
  const html = accountSecurityPageHtml();
  ok(html.includes('修改密码') && html.includes('注销账号') && html.includes('撤销注销申请'), 'page entries');
  ok(html.includes('/license/api/account/change-password') && html.includes('/license/api/account/delete-request') && html.includes('/license/api/account/delete-cancel'), 'page api wiring');
  ok(!html.includes('localStorage'), 'page stores no password');

  // ---- server.js 接线（静态核对，防路由丢失）----
  const srv = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  for (const frag of ['/account/security', '/license/api/account/change-password', '/license/api/account/delete-request', '/license/api/account/delete-cancel', '/license/api/account/deletion-status', 'deletionGate(username)', 'QFEXT_ACCOUNT_DELETE_EXECUTE']) {
    ok(srv.includes(frag), 'server wiring: ' + frag);
  }

  
  // ---- 2026-12-22 对齐补测：未确认旧会话失效 / 字段精确校验 / 并发改密竞态 ----
  // 1) 改密成功但旧会话失效未确认 -> 返回 SESSIONS_UNCONFIRMED + sessionsRevoked:false
  users.alice01 = 'newpass22';
  const unconfirmed = await svc.changePassword(
    { username: 'alice01', currentPassword: 'newpass22', newPassword: 'thirdpass9', newPassword2: 'thirdpass9', ip: '9.9.9.9' },
    {
      verifyPassword: deps.verifyPassword,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => { throw new Error('revoke timeout'); }
    }
  );
  ok(unconfirmed.ok === true && unconfirmed.code === 'SESSIONS_UNCONFIRMED' && unconfirmed.sessionsRevoked === false, 'unconfirmed revoke distinguishes password success vs unconfirmed session revoke');
  ok(!unconfirmed.msg.includes('全部登录会话已失效'), 'unconfirmed revoke does not claim all sessions ended');

  // 2) 字段精确校验：非字符串/空当前密码/非对象
  let bad = await svc.changePassword(null, deps);
  ok(!bad.ok && bad.code === 'VALIDATION', 'null input rejected');
  bad = await svc.changePassword({ username: 'alice01', currentPassword: 12345678, newPassword: 'thirdpass9', newPassword2: 'thirdpass9', ip: '9.9.9.9' }, deps);
  ok(!bad.ok && bad.code === 'VALIDATION', 'non-string currentPassword rejected');
  bad = await svc.changePassword({ username: 'alice01', currentPassword: '', newPassword: 'thirdpass9', newPassword2: 'thirdpass9', ip: '9.9.9.9' }, deps);
  ok(!bad.ok && bad.code === 'VALIDATION', 'empty currentPassword rejected');
  bad = await svc.changePassword({ username: 'alice01', currentPassword: 'newpass22', newPassword: ['arr'], newPassword2: ['arr'], ip: '9.9.9.9' }, deps);
  ok(!bad.ok && bad.code === 'VALIDATION', 'non-string newPassword rejected');

  // 3) 并发改密竞态保护：同账号并发第二次请求立即返回 CONCURRENT_CHANGE，完成后释放锁
  let releaseVerify;
  const slowVerify = new Promise((resolve) => { releaseVerify = resolve; });
  const slowDeps = {
    verifyPassword: async (u, p) => { await slowVerify; return deps.verifyPassword(u, p); },
    hashPassword: deps.hashPassword,
    setPasswordHash: async () => ({ ok: true }),
    invalidateSessions: async () => ({ ok: true, revokedCount: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true })
  };
  const p1 = svc.changePassword({ username: 'alice01', currentPassword: 'newpass22', newPassword: 'fourthpass9', newPassword2: 'fourthpass9', ip: '9.9.9.9' }, slowDeps);
  const p2 = svc.changePassword({ username: 'alice01', currentPassword: 'newpass22', newPassword: 'fifthpass9', newPassword2: 'fifthpass9', ip: '9.9.9.9' }, slowDeps);
  const r2 = await p2;
  ok(!r2.ok && r2.code === 'CONCURRENT_CHANGE', 'concurrent password change blocked');
  releaseVerify();
  const r1 = await p1;
  ok(r1.ok === true && r1.sessionsRevoked === true, 'first concurrent password change succeeds with confirmed revoke');

  
  // ---- 2026-12-22 第四批收紧负例：空对象/0 计数/验密抛错释放锁/锁超时过期 ----
  // 4) invalidateSessions 返回空对象 {} -> 不得算全部退出
  const emptyRevoke = await svc.changePassword(
    { username: 'alice01', currentPassword: 'newpass22', newPassword: 'sixthpass9', newPassword2: 'sixthpass9', ip: '9.9.9.9' },
    {
      verifyPassword: deps.verifyPassword,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({})
    }
  );
  ok(emptyRevoke.ok === true && emptyRevoke.code === 'SESSIONS_UNCONFIRMED' && emptyRevoke.sessionsRevoked === false, 'empty object revoke must NOT count as all sessions revoked');

  // 5) invalidateSessions 返回 0 个会话 -> 不得算全部退出
  const zeroRevoke1 = await svc.changePassword(
    { username: 'alice01', currentPassword: 'newpass22', newPassword: 'seventhpass9', newPassword2: 'seventhpass9', ip: '9.9.9.9' },
    {
      verifyPassword: deps.verifyPassword,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, revokedCount: 0 })
    }
  );
  ok(zeroRevoke1.ok === true && zeroRevoke1.code === 'SESSIONS_UNCONFIRMED' && zeroRevoke1.sessionsRevoked === false && zeroRevoke1.revokedCount === 0, 'revokedCount=0 must NOT count as all sessions revoked');

  const zeroRevoke2 = await svc.changePassword(
    { username: 'alice01', currentPassword: 'newpass22', newPassword: 'eighthpass9', newPassword2: 'eighthpass9', ip: '9.9.9.9' },
    {
      verifyPassword: deps.verifyPassword,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ revokedXids: 0, extSessionsCleared: 0 })
    }
  );
  ok(zeroRevoke2.ok === true && zeroRevoke2.code === 'SESSIONS_UNCONFIRMED' && zeroRevoke2.sessionsRevoked === false && zeroRevoke2.revokedCount === 0, 'zero detail counters must NOT count as all sessions revoked');

  // 6) verifyPassword 抛错必须捕获且立即释放锁，绝不冒泡锁死账号
  const verifyThrowRes = await svc.changePassword(
    { username: 'alice01', currentPassword: 'newpass22', newPassword: 'ninthpass9', newPassword2: 'ninthpass9', ip: '9.9.9.9' },
    {
      verifyPassword: async () => { throw new Error('db connection reset'); },
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, revokedCount: 2, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true })
    }
  );
  ok(verifyThrowRes.ok === false && verifyThrowRes.code === 'VERIFY_ERROR', 'verifyPassword throw is caught and returns VERIFY_ERROR');
  const afterThrow = await svc.changePassword(
    { username: 'alice01', currentPassword: 'newpass22', newPassword: 'tenthpass9', newPassword2: 'tenthpass9', ip: '9.9.9.9' },
    {
      verifyPassword: deps.verifyPassword,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, revokedCount: 2, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true })
    }
  );
  ok(afterThrow.ok === true && afterThrow.sessionsRevoked === true && afterThrow.revokedCount === 2, 'lock released after verifyPassword throw; next valid call succeeds');

  // 7) 第一请求挂起时，时钟走过锁 TTL 后第二请求仍然被拒，不许并发改密成功
  let fakeClock = 1_000_000;
  const svcTtl = createAccountSelfService({ dataDir: dir, now: () => fakeClock, lockTimeoutMs: 5000, allowShortLockTimeoutForTest: true });
  let releaseHung;
  const hungVerify = new Promise((resolve) => { releaseHung = resolve; });
  const pHung = svcTtl.changePassword(
    { username: 'bob01', currentPassword: 'oldpass11', newPassword: 'newbobpass9', newPassword2: 'newbobpass9', ip: '1.2.3.4' },
    {
      verifyPassword: async () => { await hungVerify; return false; },
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, revokedCount: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true })
    }
  );
  const blockedBeforeTtl = await svcTtl.changePassword(
    { username: 'bob01', currentPassword: 'oldpass11', newPassword: 'newbobpass9', newPassword2: 'newbobpass9', ip: '1.2.3.4' },
    {
      verifyPassword: async () => true,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, revokedCount: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true })
    }
  );
  ok(!blockedBeforeTtl.ok && blockedBeforeTtl.code === 'CONCURRENT_CHANGE', 'lock blocks concurrent call before TTL');
  fakeClock += 200000;
  const stillBlocked = await svcTtl.changePassword(
    { username: 'bob01', currentPassword: 'oldpass11', newPassword: 'newbobpass9', newPassword2: 'newbobpass9', ip: '1.2.3.4' },
    {
      verifyPassword: async () => true,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, revokedCount: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true })
    }
  );
  ok(!stillBlocked.ok && stillBlocked.code === 'CONCURRENT_CHANGE', 'hung first request still rejects the second after the lock TTL');
  releaseHung();
  const hungResult = await pHung;
  ok(hungResult.ok === false && hungResult.code === 'VERIFY_FAILED', 'hung request settles without handing the lock to the second writer');
  const afterHung = await svcTtl.changePassword(
    { username: 'bob01', currentPassword: 'oldpass11', newPassword: 'newbobpass9', newPassword2: 'newbobpass9', ip: '1.2.3.4' },
    {
      verifyPassword: async () => true,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, revokedCount: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true })
    }
  );
  ok(afterHung.ok === true && afterHung.sessionsRevoked === true, 'lock is released only after the first request settles');

  // ---- 2026-12-22 第五批补测：改密锁竞态（TTL > 90s / 挂起拦截 / 验密抛错计限流）与确认口径（webPush / allRevoked / 三路去重 / 0会话分清）----
  // 8) 默认锁 TTL 必须大于生产设密 90s 超时并留余量（150s），且非测试模式不允许配成 <= 90s
  ok(DEFAULT_LOCK_TIMEOUT_MS === 150000 && DEFAULT_LOCK_TIMEOUT_MS > PROD_SETPASS_TIMEOUT_MS, 'default lock TTL is 150s (> 90s setpass timeout)');
  ok(svc._lockTimeoutMs() === 150000, 'service default lockTimeoutMs is 150000');
  const svcClamped = createAccountSelfService({ dataDir: dir, now: () => now, lockTimeoutMs: 30000 });
  ok(svcClamped._lockTimeoutMs() === 150000, 'short lockTimeoutMs <= 90s rejected/clamped in production mode');

  // 9) 生产设密耗时 90s 挂起期间（未超 150s TTL），第二并发请求必须被拒（绝不双双成功）
  let setClock = 5_000_000;
  const svcRace = createAccountSelfService({ dataDir: dir, now: () => setClock });
  let releaseSlowSet;
  const slowSetPromise = new Promise((resolve) => { releaseSlowSet = resolve; });
  const raceP1 = svcRace.changePassword(
    { username: 'raceuser', currentPassword: 'oldpass11', newPassword: 'racepass22', newPassword2: 'racepass22', ip: '10.0.0.1' },
    {
      verifyPassword: async () => true,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => { await slowSetPromise; return { ok: true }; },
      invalidateSessions: async () => ({ revokedXids: 1, extSessionsCleared: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true }),
    }
  );
  await new Promise((r) => setImmediate(r));
  // 模拟设密已进行 90 秒（等于生产超时，但仍 < 150s 锁 TTL）
  setClock += 90000;
  const raceP2 = await svcRace.changePassword(
    { username: 'raceuser', currentPassword: 'oldpass11', newPassword: 'racepass33', newPassword2: 'racepass33', ip: '10.0.0.1' },
    {
      verifyPassword: async () => true,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ revokedXids: 1, extSessionsCleared: 1, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true }),
    }
  );
  ok(raceP2.ok === false && raceP2.code === 'CONCURRENT_CHANGE', 'second concurrent request blocked at 90s while first is pending (< 150s TTL)');
  releaseSlowSet();
  const raceR1 = await raceP1;
  ok(raceR1.ok === true && raceR1.sessionsRevoked === true, 'first pending request completes cleanly after second was rejected');

  // 10) verifyPassword 连续抛错计入失败限流（5 次后触发 VERIFY_LOCKED，且不锁死并发锁）
  let rlClock = 9_000_000;
  const svcRl = createAccountSelfService({ dataDir: dir, now: () => rlClock });
  const throwDeps = {
    verifyPassword: async () => { throw new Error('upstream verify timeout'); },
    hashPassword: deps.hashPassword,
    setPasswordHash: async () => ({ ok: true }),
    invalidateSessions: async () => ({ revokedCount: 1, allRevoked: true }),
  };
  for (let i = 0; i < 5; i++) {
    const tr = await svcRl.changePassword(
      { username: 'flakyuser', currentPassword: 'oldpass11', newPassword: 'flakypass22', newPassword2: 'flakypass22', ip: '10.0.0.2' },
      throwDeps
    );
    ok(tr.ok === false && tr.code === 'VERIFY_ERROR', 'verify throw #' + (i + 1) + ' returns VERIFY_ERROR and releases concurrency lock');
  }
  const rlBlocked = await svcRl.changePassword(
    { username: 'flakyuser', currentPassword: 'oldpass11', newPassword: 'flakypass22', newPassword2: 'flakypass22', ip: '10.0.0.2' },
    {
      verifyPassword: async () => true,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ revokedCount: 1, allRevoked: true }),
    }
  );
  ok(rlBlocked.ok === false && rlBlocked.code === 'VERIFY_LOCKED', '5 verifyPassword throws trigger VERIFY_LOCKED failure rate limit');

  // 11) sessionsRevoked 确认口径：webPush 缺失或失败、allRevoked:false 一律 SESSIONS_UNCONFIRMED
  const mkRevokeRes = (summary) => svc.changePassword(
    { username: 'alice01', currentPassword: 'newpass22', newPassword: 'confirm99a', newPassword2: 'confirm99a', ip: '9.9.9.8' },
    {
      verifyPassword: deps.verifyPassword,
      hashPassword: deps.hashPassword,
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => summary,
    }
  );
  const noWebPushNoAll = await mkRevokeRes({ revokedXids: 1, extSessionsCleared: 1 });
  ok(noWebPushNoAll.ok === true && noWebPushNoAll.code === 'SESSIONS_UNCONFIRMED' && noWebPushNoAll.sessionsRevoked === false, 'missing webPush and allRevoked -> SESSIONS_UNCONFIRMED');

  const webPushFail = await mkRevokeRes({ revokedXids: 1, extSessionsCleared: 1, webPush: { pushed: false, detail: 'error' }, allRevoked: true });
  ok(webPushFail.ok === true && webPushFail.code === 'SESSIONS_UNCONFIRMED' && webPushFail.sessionsRevoked === false, 'webPush.pushed=false -> SESSIONS_UNCONFIRMED even if allRevoked=true');

  const webPushUnconfirmedDetail = await mkRevokeRes({ revokedXids: 1, extSessionsCleared: 1, webPush: { pushed: true, detail: 'closed-restore-unconfirmed' } });
  ok(webPushUnconfirmedDetail.ok === true && webPushUnconfirmedDetail.code === 'SESSIONS_UNCONFIRMED' && webPushUnconfirmedDetail.sessionsRevoked === false, 'webPush closed-restore-unconfirmed -> SESSIONS_UNCONFIRMED');

  const allRevokedFalse = await mkRevokeRes({ revokedXids: 2, extSessionsCleared: 1, allRevoked: false });
  ok(allRevokedFalse.ok === true && allRevokedFalse.code === 'SESSIONS_UNCONFIRMED' && allRevokedFalse.sessionsRevoked === false, 'allRevoked=false -> SESSIONS_UNCONFIRMED');

  // 12) revokedCount 三路去重不虚高（同一会话 ID 出现在 xid / extSession / webPush 三路只计 1 次）
  const dedupRes = await mkRevokeRes({
    revokedXidIds: ['sess-A', 'sess-B'],
    extSessionIds: ['sess-B', 'sess-C'],
    webPushIds: ['sess-A', 'sess-C'],
    webPush: { pushed: true, detail: 'closed-and-restored' },
    allRevoked: true,
  });
  ok(dedupRes.ok === true && dedupRes.sessionsRevoked === true && dedupRes.revokedCount === 3, '3-way session IDs deduplicated to 3 (not inflated to 6)');
  const numericMax = await mkRevokeRes({
    revokedXids: 2,
    extSessionsCleared: 2,
    closedWs: 2,
    webPush: { pushed: true, detail: 'closed-and-restored' },
    allRevoked: true,
  });
  ok(numericMax.ok === true && numericMax.sessionsRevoked === true && numericMax.revokedCount === 2, 'numeric three-path counts use max 2, not sum 6');

  // 13) 0 会话合法用户与未确认（{}）文案完全分清
  const zeroLegit = await mkRevokeRes({
    revokedXids: 0,
    extSessionsCleared: 0,
    webPush: { pushed: true, detail: 'closed-and-restored' },
    allRevoked: true,
  });
  ok(
    zeroLegit.ok === true &&
    zeroLegit.sessionsRevoked === true &&
    zeroLegit.zeroOtherSessions === true &&
    zeroLegit.revokedCount === 0 &&
    zeroLegit.msg.includes('当前无其他活跃会话需要退出') &&
    !zeroLegit.msg.includes('尚未全部确认'),
    'legitimate 0-session user confirmed with distinct zero-session message'
  );
  ok(
    emptyRevoke.sessionsRevoked === false &&
    emptyRevoke.code === 'SESSIONS_UNCONFIRMED' &&
    emptyRevoke.msg.includes('尚未全部确认') &&
    !emptyRevoke.msg.includes('当前无其他活跃会话需要退出'),
    'unconfirmed empty revoke has distinct warning message from 0-session user'
  );

  // 14) wp.ok 不能单独确认；无 detail 也不能单独确认
  ok(isWebPushConfirmed({ ok: true }) === false, 'wp.ok alone is not a confirmation');
  ok(isWebPushConfirmed({ ok: true, pushed: true }) === false, 'pushed without a confirmable detail is not a confirmation');
  const wpOkOnly = await mkRevokeRes({ revokedCount: 0, allRevoked: true, webPush: { ok: true } });
  ok(wpOkOnly.sessionsRevoked === false && wpOkOnly.code === 'SESSIONS_UNCONFIRMED', 'wp.ok cannot confirm even if allRevoked is true');
  const noDetail = await mkRevokeRes({ revokedCount: 1, allRevoked: true, webPush: { pushed: true, ok: true } });
  ok(noDetail.sessionsRevoked === false && noDetail.code === 'SESSIONS_UNCONFIRMED', 'missing webPush detail cannot confirm');

  // 15) 回执数字必须与唯一会话 ID 列表一致，否则不可确认
  const mismatch = await mkRevokeRes({
    uniqueSessionIds: ['xid:a'],
    revokedCount: 3,
    webPush: { pushed: true, detail: 'closed-and-restored' },
    allRevoked: true,
  });
  ok(mismatch.sessionsRevoked === false && mismatch.code === 'SESSIONS_UNCONFIRMED', 'uniqueSessionIds length disagreeing with revokedCount is unverifiable');
  const receipt = buildInvalidationReceipt({
    xidIds: ['a', 'a', 'b'],
    extIds: ['b', 'c'],
    webPush: { pushed: true, detail: 'no-active-sessions' },
  });
  ok(receipt.revokedCount === 4 && receipt.uniqueSessionIds.length === 4 && receipt.allRevoked === true, 'receipt dedupes xid/ext ids and count matches the list');
  ok(receipt.uniqueSessionIds.join(',') === 'ext:b,ext:c,xid:a,xid:b', 'receipt ids are prefixed and sorted: ' + receipt.uniqueSessionIds.join(','));

  // 16) 合法 0 会话：no-active-sessions；已锁定是可确认态
  const noneActive = await mkRevokeRes({
    uniqueSessionIds: [],
    revokedCount: 0,
    webPush: { pushed: true, detail: 'no-active-sessions' },
    allRevoked: true,
  });
  ok(
    noneActive.sessionsRevoked === true &&
      noneActive.zeroOtherSessions === true &&
      noneActive.msg.includes('当前无其他活跃会话需要退出'),
    'no-active-sessions with an empty id list confirms a legitimate 0-session user'
  );
  const locked = await mkRevokeRes({
    revokedCount: 0,
    webPush: { pushed: true, detail: 'already-locked' },
    allRevoked: true,
  });
  ok(locked.sessionsRevoked === true && locked.zeroOtherSessions === true, 'already-locked is a confirmable webPush state');
  ok(decideWebForceClose({ wssessions: [] }).result.detail === 'no-active-sessions', 'zero wssessions returns no-active-sessions without toggling');
  ok(decideWebForceClose({ wscount: 0 }).result.detail === 'no-active-sessions', 'wscount 0 returns no-active-sessions');
  ok(decideWebForceClose({ sessionCount: 2 }).action === 'toggle-lock', 'known live sessions still toggle the lock bit');
  ok(decideWebForceClose({}).action === 'toggle-lock', 'unknown session count keeps the lock toggle');
  const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const coreSrc = fs.readFileSync(path.join(__dirname, 'account-selfservice-core.js'), 'utf8');
  ok(serverSrc.includes('buildInvalidationReceipt'), 'production invalidateAllSessions uses the receipt helper');
  ok(serverSrc.includes('decideWebForceClose'), 'production mcForceCloseUserSessions asks decideWebForceClose before the lock toggle');
  ok(!/if\s*\(\s*wp\.ok\s*===\s*true\s*\)\s*return true/.test(coreSrc), 'wp.ok standalone bypass is deleted');

  console.log('account-selfservice tests PASS ' + n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
