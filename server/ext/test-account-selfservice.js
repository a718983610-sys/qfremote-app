'use strict';
/* ⑥自助改密删号夹具测试：假 deps，绝不碰生产/账号库。 */
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createAccountSelfService, validateNewPassword, DELETION_CHECKLIST } = require('./account-selfservice-core');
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
    invalidateSessions: async (u) => { invalidated.push(u); return { revokedXids: 1, extSessionsCleared: 1 }; },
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
  ok(r.ok && r.msg.includes('全部登录会话已失效'), 'confirmed revoke says sessions ended');
  ok(!r.msg.includes('不能当作全部已退出'), 'confirmed revoke is not the unconfirmed wording');
  users.alice01 = 'newpass22'; // 夹具模拟设密生效
  const unconfirmed = await svc.changePassword({ username: 'alice01', currentPassword: 'newpass22', newPassword: 'thirdpass9', newPassword2: 'thirdpass9', ip: '9.9.9.9' }, {
    verifyPassword: deps.verifyPassword,
    hashPassword: deps.hashPassword,
    setPasswordHash: async () => ({ ok: true }),
    invalidateSessions: async () => { throw new Error('revoke failed'); }
  });
  ok(unconfirmed.ok && unconfirmed.code === 'SESSIONS_UNCONFIRMED', 'unconfirmed revoke still changes password');
  ok(!unconfirmed.msg.includes('全部登录会话已失效'), 'unconfirmed revoke does not claim all sessions ended');
  ok(audits.some((a) => a.ev === 'account-change-password' && a.ok && a.sessionsInvalidated === false), 'unconfirmed audit does not claim sessions ended');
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
  ok(html.includes('这是登录后的自助改密') && html.includes('仍走客服人工重置'), 'logged-in change is separate from forgot-password');
  ok(html.includes('SESSIONS_UNCONFIRMED'), 'page keeps the unconfirmed warning on screen');
  ok(html.includes('/license/api/account/change-password') && html.includes('/license/api/account/delete-request') && html.includes('/license/api/account/delete-cancel'), 'page api wiring');
  ok(!html.includes('localStorage'), 'page stores no password');

  // ---- server.js 接线（静态核对，防路由丢失）----
  const srv = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  for (const frag of ['/account/security', '/license/api/account/change-password', '/license/api/account/delete-request', '/license/api/account/delete-cancel', '/license/api/account/deletion-status', 'deletionGate(username)', 'QFEXT_ACCOUNT_DELETE_EXECUTE']) {
    ok(srv.includes(frag), 'server wiring: ' + frag);
  }

  console.log('account-selfservice tests PASS ' + n + '/' + n);
})().catch((e) => { console.error(e); process.exit(1); });
