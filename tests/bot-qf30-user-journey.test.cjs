'use strict';
/**
 * QFRemote 3.0 独立用户路径与负例回归测试（适配最新链 1103e632）
 *
 * 【诚实边界声明 — 哪些是真模块，哪些是本地替身/假件】
 * 1. 已接入真实业务模块：
 *    - server/ext/account-selfservice-core.js（真实改密校验、失败限速、并发锁、未确认旧会话失效区分、7天注销冷静期与撤销、fail-closed 执行器）
 *    - server/ext/account-selfservice-page.js（真实账号安全页面模板与防盲跳逻辑）
 *    - server/product-session/touch5-host.cjs & touch5-receipt.cjs（真实 P-256 签名触控宿主与回执核验器）
 *    - server/product-session/local-authority-wire.cjs（真实摘要与规范化线协议函数）
 * 2. 仍为本地替身（不可冒充普通用户真机/线上验收）：
 *    - 绑机（设备硬件握手与跨设备信任锚）：本地内存态替身，无真机驱动/真实服务端配对；
 *    - 反馈外发投递（如 Resend/邮件网关）：本地记录替身，无真实公网发信与收件验证；
 *    - 注销外部清理（生产数据库、对象存储、在线长连接踢出）：通过 deps.steps 注入本地回调或留空验证 fail-closed(NOT_RUN)，不碰线上库；
 *    - 触控宿主底层 OS 注入（Windows SendInput / Android Accessibility / iOS 触控）：perform 回调为本地内存替身，上层签名/绑定/防重放/权限检查为真实 touch5-host.cjs。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createAccountSelfService } = require('../server/ext/account-selfservice-core.js');
const { accountSecurityPageHtml } = require('../server/ext/account-selfservice-page.js');
const { createBoundTouchHost, createHostReceiptVerifier } = require('../server/product-session/touch5-host.cjs');
const { createReceiptMatcher } = require('../server/product-session/touch5-receipt.cjs');
const { sha } = require('../server/product-session/local-authority-wire.cjs');

function makeTempAccountService() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf30-journey-'));
  const audits = [];
  const users = new Map([['alice01', 'OldPass#2026']]);
  let nowMs = 1766380000000;
  const svc = createAccountSelfService({
    stateFile: path.join(dir, 'state.json'),
    audit: (ev) => audits.push(ev),
    now: () => nowMs,
  });
  const baseDeps = {
    verifyPassword: async (u, p) => users.get(u) === p,
    hashPassword: async (p) => ({ salt: 's1', hash: 'h:' + p }),
    setPasswordHash: async (u, _s, h) => { users.set(u, h.slice(2)); return { ok: true }; },
    invalidateSessions: async () => ({ ok: true, revokedCount: 2, webPush: { pushed: true, detail: 'closed-and-restored' }, allRevoked: true }),
  };
  return { svc, users, audits, baseDeps, advance: (ms) => { nowMs += ms; }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// 1. 真实改密模块：正常改密 + 旧会话确认失效
test('01. [真模块] 改密成功且旧会话确认失效：返回 ok:true, sessionsRevoked:true', async () => {
  const ctx = makeTempAccountService();
  try {
    const r = await ctx.svc.changePassword({
      username: 'alice01', currentPassword: 'OldPass#2026',
      newPassword: 'NewPass#2026', newPassword2: 'NewPass#2026', ip: '10.0.0.1',
    }, ctx.baseDeps);
    assert.equal(r.ok, true);
    assert.equal(r.sessionsRevoked, true);
    assert.match(r.msg, /全部登录会话已失效/);
    assert.equal(ctx.users.get('alice01'), 'NewPass#2026');
  } finally { ctx.cleanup(); }
});

// 2. 真实改密模块（负例）：旧会话失效未确认时绝不谎报全部已退出
test('02. [真模块·负例] 改密成功但旧会话撤销失败：返回 SESSIONS_UNCONFIRMED 与 sessionsRevoked:false', async () => {
  const ctx = makeTempAccountService();
  try {
    const r = await ctx.svc.changePassword({
      username: 'alice01', currentPassword: 'OldPass#2026',
      newPassword: 'NewPass#2026', newPassword2: 'NewPass#2026', ip: '10.0.0.1',
    }, {
      ...ctx.baseDeps,
      invalidateSessions: async () => { throw new Error('session store timeout'); },
    });
    assert.equal(r.ok, true);
    assert.equal(r.code, 'SESSIONS_UNCONFIRMED');
    assert.equal(r.sessionsRevoked, false);
    assert.doesNotMatch(r.msg, /全部登录会话已失效/);
  } finally { ctx.cleanup(); }
});

// 3. 真实改密模块（负例）：字段精确校验拒绝非法类型、空密码、弱密码与新旧相同
test('03. [真模块·负例] 改密字段精确校验：拒绝非对象/非字符串/空当前密码/弱密码/与旧密相同', async () => {
  const ctx = makeTempAccountService();
  try {
    const rNull = await ctx.svc.changePassword(null, ctx.baseDeps);
    assert.equal(rNull.ok, false);
    assert.equal(rNull.code, 'VALIDATION');

    const rType = await ctx.svc.changePassword({ username: 'alice01', currentPassword: 12345, newPassword: 'NewPass#2026', newPassword2: 'NewPass#2026', ip: '10.0.0.1' }, ctx.baseDeps);
    assert.equal(rType.ok, false);
    assert.equal(rType.code, 'VALIDATION');

    const rWeak = await ctx.svc.changePassword({ username: 'alice01', currentPassword: 'OldPass#2026', newPassword: 'short', newPassword2: 'short', ip: '10.0.0.1' }, ctx.baseDeps);
    assert.equal(rWeak.ok, false);
    assert.equal(rWeak.code, 'PASSWORD_WEAK');

    const rSame = await ctx.svc.changePassword({ username: 'alice01', currentPassword: 'OldPass#2026', newPassword: 'OldPass#2026', newPassword2: 'OldPass#2026', ip: '10.0.0.1' }, ctx.baseDeps);
    assert.equal(rSame.ok, false);
    assert.equal(rSame.code, 'PASSWORD_SAME');
  } finally { ctx.cleanup(); }
});

// 4. 真实改密模块（负例）：连续 5 次错误密码触发 1 小时限速锁
test('04. [真模块·负例] 改密失败限速：连续 5 次错密后触发 VERIFY_LOCKED，即便输对旧密也被拦', async () => {
  const ctx = makeTempAccountService();
  try {
    for (let i = 0; i < 5; i++) {
      const bad = await ctx.svc.changePassword({
        username: 'alice01', currentPassword: 'Wrong#' + i,
        newPassword: 'NewPass#2026', newPassword2: 'NewPass#2026', ip: '10.0.0.9',
      }, ctx.baseDeps);
      assert.equal(bad.ok, false);
      assert.equal(bad.code, 'VERIFY_FAILED');
    }
    const locked = await ctx.svc.changePassword({
      username: 'alice01', currentPassword: 'OldPass#2026',
      newPassword: 'NewPass#2026', newPassword2: 'NewPass#2026', ip: '10.0.0.9',
    }, ctx.baseDeps);
    assert.equal(locked.ok, false);
    assert.equal(locked.code, 'VERIFY_LOCKED');
  } finally { ctx.cleanup(); }
});

// 5. 真实改密模块（负例）：同账号并发改密竞态保护
test('05. [真模块·负例] 并发改密竞态：同账号第二次并发请求返回 CONCURRENT_CHANGE，不发生状态撕裂', async () => {
  const ctx = makeTempAccountService();
  try {
    let release;
    const gate = new Promise((res) => { release = res; });
    const slowDeps = {
      ...ctx.baseDeps,
      verifyPassword: async (u, p) => { await gate; return ctx.baseDeps.verifyPassword(u, p); },
    };
    const p1 = ctx.svc.changePassword({ username: 'alice01', currentPassword: 'OldPass#2026', newPassword: 'NewPass#1111', newPassword2: 'NewPass#1111', ip: '10.0.0.1' }, slowDeps);
    const p2 = ctx.svc.changePassword({ username: 'alice01', currentPassword: 'OldPass#2026', newPassword: 'NewPass#2222', newPassword2: 'NewPass#2222', ip: '10.0.0.1' }, slowDeps);
    const r2 = await p2;
    assert.equal(r2.ok, false);
    assert.equal(r2.code, 'CONCURRENT_CHANGE');
    release();
    const r1 = await p1;
    assert.equal(r1.ok, true);
    assert.equal(ctx.users.get('alice01'), 'NewPass#1111');
  } finally { ctx.cleanup(); }
});

// 6. 真实安全页模板：包含 SESSIONS_UNCONFIRMED 不盲跳与无 localStorage 存密
test('06. [真模块] 账号安全页模板：区分 SESSIONS_UNCONFIRMED 不自动跳转且不把密码存进 localStorage', () => {
  const html = accountSecurityPageHtml({ deletionV3: true });
  assert.ok(html.includes('/license/api/account/change-password'));
  assert.ok(html.includes('SESSIONS_UNCONFIRMED'));
  assert.ok(!html.includes('localStorage'));
});

// 7. 真实注销模块：申请 7 天冷静期 -> 撤销申请恢复正常
test('07. [真模块] 账号注销冷静期与撤销：输入「注销」+ 正确密码进入 pending，冷静期内可撤销', async () => {
  const ctx = makeTempAccountService();
  try {
    const req = await ctx.svc.requestDeletion({
      username: 'alice01', password: 'OldPass#2026', confirmText: '注销', ip: '10.0.0.2',
    }, { verifyPassword: ctx.baseDeps.verifyPassword });
    assert.equal(req.ok, true);
    assert.equal(ctx.svc.deletionStatus('alice01').status, 'pending');

    const cancel = await ctx.svc.cancelDeletion({
      username: 'alice01', password: 'OldPass#2026', ip: '10.0.0.2',
    }, { verifyPassword: ctx.baseDeps.verifyPassword });
    assert.equal(cancel.ok, true);
    assert.equal(ctx.svc.deletionStatus('alice01').status, 'cancelled');
  } finally { ctx.cleanup(); }
});

// 8. 真实注销模块（负例）：二次确认文案不对或密码错时拒绝申请
test('08. [真模块·负例] 注销申请负例：未输入「注销」或密码错误时拒绝进入冷静期', async () => {
  const ctx = makeTempAccountService();
  try {
    const badConfirm = await ctx.svc.requestDeletion({
      username: 'alice01', password: 'OldPass#2026', confirmText: '删除', ip: '10.0.0.2',
    }, { verifyPassword: ctx.baseDeps.verifyPassword });
    assert.equal(badConfirm.ok, false);
    assert.equal(ctx.svc.deletionStatus('alice01').pending, false);

    const badPw = await ctx.svc.requestDeletion({
      username: 'alice01', password: 'WrongPass', confirmText: '注销', ip: '10.0.0.2',
    }, { verifyPassword: ctx.baseDeps.verifyPassword });
    assert.equal(badPw.ok, false);
    assert.equal(badPw.code, 'VERIFY_FAILED');
  } finally { ctx.cleanup(); }
});

// 9. 真实注销执行模块（外部清理为缺失/本地替身）：验证 fail-closed 记 NOT_RUN 绝不假报已删
test('09. [真模块+外部清理假件说明] 注销到期执行：缺少真实外部清理执行器时 fail-closed 记 NOT_RUN，绝不假报已删', async () => {
  const ctx = makeTempAccountService();
  try {
    const req = await ctx.svc.requestDeletion({
      username: 'alice01', password: 'OldPass#2026', confirmText: '注销', ip: '10.0.0.2',
    }, { verifyPassword: ctx.baseDeps.verifyPassword });
    assert.equal(req.ok, true);
    ctx.advance(15 * 24 * 3600 * 1000 + 1);
    // 故意不注入外部生产库清理步骤，验证真实模块的 fail-closed 行为
    const execOut = await ctx.svc.executeDue({ steps: {} });
    assert.equal(Array.isArray(execOut), true);
    assert.equal(execOut.length, 1);
    const notRunCount = execOut[0].steps.filter(s => s.result === 'NOT_RUN').length;
    assert.ok(notRunCount > 0, 'missing external cleanup executors must be recorded as NOT_RUN');
  } finally { ctx.cleanup(); }
});

// 10. 真实 Touch5 宿主与回执验签模块（OS 注入为本地替身）：P-256 签名验证 + 匹配器核验通过
test('10. [真模块+OS注入替身] Touch5 宿主与回执验签：有效 tap 动作产出真 P-256 签名并通过回执匹配器', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const hostKey = sha(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
  const binding = { account: 'alice01', device: 'dev-win-01', session: 'sess-01', revision: 'rev-1', hostKey };

  const host = createBoundTouchHost({
    binding,
    receiptPublicKey: publicKey,
    signReceipt: async (bytes) => crypto.sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
    isAllowed: () => true,
    // OS 级输入注入为本地内存替身，真实设备需真机驱动
    perform: async (action, data) => ({ applied: action === 'tap' && data.x >= 0, focus: 'editable' }),
  });
  assert.ok(host);

  const verifier = createHostReceiptVerifier(publicKey);
  const now = Math.floor(performance.timeOrigin + performance.now());
  const intent = { ...binding, id: '11111111-1111-4111-8111-111111111111', action: 'tap', deadline: now + 2000 };
  const payload = { x: 0.5, y: 0.5 };
  const receipt = await host(binding, intent, payload, new AbortController().signal);
  assert.ok(receipt && receipt.status === 'applied');

  const matcher = createReceiptMatcher(intent, {
    permits: () => true,
    isTrusted: (raw) => verifier(binding, intent, raw, raw, { x: 0.5, y: 0.5 }),
  });
  const matched = matcher(receipt, now + 10);
  assert.deepEqual(matched, { state: 'applied', openKeyboard: true });
});

// 11. 真实 Touch5 宿主（负例）：跨设备越权、重复 ID 重放、非法坐标均被拒绝
test('11. [真模块·负例] Touch5 宿主防越权/防重放：错设备 ID、重复操作 ID、非法动作均返回 null', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const hostKey = sha(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
  const binding = { account: 'alice01', device: 'dev-win-01', session: 'sess-01', revision: 'rev-1', hostKey };

  const host = createBoundTouchHost({
    binding,
    receiptPublicKey: publicKey,
    signReceipt: async (bytes) => crypto.sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
    isAllowed: () => true,
    perform: async () => ({ applied: true, focus: 'none' }),
  });

  const now = Math.floor(performance.timeOrigin + performance.now());
  const sig = new AbortController().signal;
  const wrongPeer = { ...binding, device: 'dev-other-99' };
  const intent = { ...binding, id: '22222222-2222-4222-8222-222222222222', action: 'tap', deadline: now + 2000 };

  assert.equal(await host(wrongPeer, intent, { x: 0.5, y: 0.5 }, sig), null, 'wrong peer rejected');
  assert.equal(await host(binding, { ...intent, action: 'shell_exec' }, { cmd: 'id' }, sig), null, 'unknown action rejected');
  assert.ok(await host(binding, intent, { x: 0.5, y: 0.5 }, sig), 'first valid intent passes');
  assert.equal(await host(binding, intent, { x: 0.5, y: 0.5 }, sig), null, 'replayed intent id rejected');
});

// 12. 真实 Touch5 宿主（负例）：授权撤销（isAllowed=false）或超时后立即拒绝
test('12. [真模块·负例] Touch5 宿主撤权/超时：isAllowed 返回 false 或超过 deadline 时拒绝执行', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const hostKey = sha(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
  const binding = { account: 'alice01', device: 'dev-win-01', session: 'sess-01', revision: 'rev-1', hostKey };

  let allowed = false;
  const host = createBoundTouchHost({
    binding,
    receiptPublicKey: publicKey,
    signReceipt: async (bytes) => crypto.sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
    isAllowed: () => allowed,
    perform: async () => ({ applied: true, focus: 'none' }),
  });

  const now = Math.floor(performance.timeOrigin + performance.now());
  const sig = new AbortController().signal;
  assert.equal(await host(binding, { ...binding, id: '33333333-3333-4333-8333-333333333333', action: 'tap', deadline: now + 2000 }, { x: 0.2, y: 0.2 }, sig), null);
  allowed = true;
  assert.equal(await host(binding, { ...binding, id: '44444444-4444-4444-8444-444444444444', action: 'tap', deadline: now - 10 }, { x: 0.2, y: 0.2 }, sig), null);
});

// 13. 本地替身测试（明确标注非真机绑机）：绑机令牌校验与越权负例
test('13. [本地替身·非真机] 设备绑机校验替身：拒绝空设备号与过期绑机令牌，不冒充真机自动绑机验收', () => {
  const bindings = new Map();
  function bindStub({ account, deviceId, tokenExpiresAt, now }) {
    if (!account || typeof deviceId !== 'string' || !deviceId.trim()) return { ok: false, code: 'INVALID_DEVICE' };
    if (now >= tokenExpiresAt) return { ok: false, code: 'TOKEN_EXPIRED' };
    bindings.set(deviceId, account);
    return { ok: true, mode: 'local-stub-only' };
  }
  assert.equal(bindStub({ account: 'alice01', deviceId: '', tokenExpiresAt: 2000, now: 1000 }).code, 'INVALID_DEVICE');
  assert.equal(bindStub({ account: 'alice01', deviceId: 'dev-1', tokenExpiresAt: 900, now: 1000 }).code, 'TOKEN_EXPIRED');
  assert.equal(bindStub({ account: 'alice01', deviceId: 'dev-1', tokenExpiresAt: 2000, now: 1000 }).ok, true);
});

// 14. 本地替身测试（明确标注非真实发信）：反馈表单防空/超长校验与本地入队替身
test('14. [本地替身·非真到信] 反馈投递替身：拦截空内容/超长正文，仅验证本地入队，不冒充真实邮件到达', () => {
  const outbox = [];
  function submitFeedbackStub({ contact, message }) {
    if (typeof message !== 'string' || message.trim().length < 5) return { ok: false, code: 'TOO_SHORT' };
    if (message.length > 2000) return { ok: false, code: 'TOO_LONG' };
    outbox.push({ contact: String(contact || ''), message: message.trim(), deliveredRealMail: false });
    return { ok: true, deliveredRealMail: false };
  }
  assert.equal(submitFeedbackStub({ contact: 'u@example.invalid', message: 'hi' }).code, 'TOO_SHORT');
  assert.equal(submitFeedbackStub({ contact: 'u@example.invalid', message: 'x'.repeat(2001) }).code, 'TOO_LONG');
  const okRes = submitFeedbackStub({ contact: 'u@example.invalid', message: '连接延迟测试反馈记录' });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.deliveredRealMail, false);
  assert.equal(outbox.length, 1);
});
