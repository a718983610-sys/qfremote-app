'use strict';
/* QFRemote 找回（密码找回 / 邮箱绑定验证）— ext 接线候选（round3，隔离）
 * 现状：main 886c7bd8 / Grok f7f0b23f 无自助找回路由、无发信代码；
 * 账号邮箱已有两处来源（控制台 DB user.email、lic.getContact），
 * server.js accountEmail() 已合并；改密落点已有 hashPassword +
 * setPasswordHashViaSpool + invalidateAllSessions（account-selfservice
 * 同款依赖注入）。本模块只补：令牌签发/消费 + 可替换 transport 发信。
 * 纪律：令牌明文只进邮件、不落盘（只存 SHA-256）；30 分钟过期；
 * 单次消费；新发作废旧令牌；猜错 5 次烧毁；账号+用途双绑定；
 * 对外统一文案防枚举（账号不存在/邮箱不匹配/限频回同一 ack）；
 * transport 注入：async send({to,subject,text,reference})，生产接
 * 东京反馈中继同类通道，测试注入假 transport；发送失败记
 * deliveryFailed 并明示于审计、ack 仍统一，用户可重新申请
 * （失败后免冷却）。重置成功吊销全部会话；重置本身不取消注销
 * （15 天内正常登录才取消，沿用 login-cancel 钩子口径）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TTL_MS = 30 * 60e3;
const MAX_ATTEMPTS = 5;
const COOLDOWN_MS = 60e3;
const UNIFORM_ACK = { ok: true, code: 'RECOVERY_ACK', msg: '如果账号与绑定邮箱匹配，找回邮件已发送，请查收（30 分钟内有效）。' };
const isEmail = (e) => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const norm = (u) => String(u || '').trim().toLowerCase();

function createRecovery(deps = {}) {
  const dataDir = deps.dataDir || null;
  const transport = deps.transport || null; // { send({to,subject,text,reference}) }
  const lookupEmail = deps.lookupEmail || (() => null);       // (username)->email|null
  const accountExists = deps.accountExists || (() => false);
  const setContact = deps.setContact || null;                 // (username,email,now)
  const hashPassword = deps.hashPassword || null;
  const setPasswordHash = deps.setPasswordHash || null;
  const invalidateSessions = deps.invalidateSessions || null;
  const validateNewPassword = deps.validateNewPassword || null; // 复用 account-selfservice-core
  const baseUrl = deps.baseUrl || 'https://app.qfremote.top';
  const log = deps.log || (() => {});
  const file = dataDir ? path.join(dataDir, 'recovery-tokens.json') : null;

  let store = { tokens: {}, audit: [] }; // key: username|purpose -> rec（只存哈希）
  if (file) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(file)) store = Object.assign(store, JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) { log({ ev: 'recovery-store-load-error', err: String(e && e.message || e) }); }
  }
  function save() {
    if (!file) return;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, file);
  }
  function audit(ev) { store.audit.push(ev); if (store.audit.length > 2000) store.audit = store.audit.slice(-2000); }

  async function issue({ username, purpose, to, now, subject, buildText }) {
    const token = crypto.randomBytes(32).toString('base64url');
    const reference = 'rec_' + crypto.randomBytes(8).toString('hex');
    const key = username + '|' + purpose;
    store.tokens[key] = {
      username, purpose, to, tokenHash: sha256(token), reference,
      issuedAt: now, expiresAt: now + TTL_MS, attempts: 0, consumedAt: null, delivery: 'pending',
    };
    audit({ ev: 'recovery-issued', username, purpose, reference, at: now }); save();
    let delivered = false;
    if (transport && typeof transport.send === 'function') {
      try {
        await transport.send({ to, subject, text: buildText(token, reference), reference });
        delivered = true;
      } catch (e) {
        log({ ev: 'recovery-delivery-failed', username, purpose, reference, err: String(e && e.message || e) });
      }
    }
    store.tokens[key].delivery = delivered ? 'sent' : 'failed';
    audit({ ev: delivered ? 'recovery-sent' : 'recovery-delivery-failed', username, purpose, reference, at: now });
    save();
    return { reference, delivered };
  }

  // 密码找回申请：无论账号是否存在/邮箱是否匹配/是否限频，对外同一 ack。
  async function requestPasswordReset(input, now) {
    const username = norm(input && input.username);
    const email = norm(input && input.email);
    const key = username + '|password-reset';
    const prev = store.tokens[key];
    const cooling = prev && !prev.consumedAt && prev.delivery !== 'failed' && now - prev.issuedAt < COOLDOWN_MS;
    let issued = false;
    if (username && isEmail(email) && !cooling && accountExists(username)) {
      const bound = norm(lookupEmail(username) || '');
      if (bound && bound === email) {
        await issue({
          username, purpose: 'password-reset', to: email, now,
          subject: 'QFRemote 密码找回',
          buildText: (token, reference) =>
            `您正在找回 QFRemote 账号 ${username} 的密码。\n` +
            `重置链接（30 分钟内有效，只能使用一次）：${baseUrl}/recovery/reset?u=${encodeURIComponent(username)}&token=${token}\n` +
            `编号：${reference}\n如非本人操作请忽略本邮件，密码不会被修改。`,
        });
        issued = true;
      }
    }
    audit({ ev: 'recovery-request', username, issued, cooling: !!cooling, at: now }); save();
    return { ...UNIFORM_ACK };
  }

  function verifyToken(username, purpose, token, now) {
    const key = username + '|' + purpose;
    const rec = store.tokens[key];
    const fail = (code) => ({ ok: false, code, msg: '链接无效或已过期，请重新申请。' });
    if (!rec || typeof token !== 'string' || !token) return fail('TOKEN_INVALID');
    if (rec.consumedAt) return fail('TOKEN_USED');
    if (now >= rec.expiresAt) return fail('TOKEN_EXPIRED');
    const given = Buffer.from(sha256(token), 'hex');
    const want = Buffer.from(rec.tokenHash, 'hex');
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      rec.attempts += 1;
      if (rec.attempts >= MAX_ATTEMPTS) { rec.consumedAt = now; rec.burned = true; }
      audit({ ev: 'recovery-token-mismatch', username, purpose, attempts: rec.attempts, at: now }); save();
      return fail('TOKEN_INVALID');
    }
    return { ok: true, rec, key };
  }

  async function resetPassword(input, now) {
    const username = norm(input && input.username);
    const v = verifyToken(username, 'password-reset', input && input.token, now);
    if (!v.ok) return v;
    const pw = String((input && input.newPassword) || '');
    const pw2 = String((input && input.newPassword2) || '');
    if (validateNewPassword) {
      const check = validateNewPassword(pw, pw2, username, null);
      if (!check.ok) return { ok: false, code: check.code, msg: check.msg }; // 不消费令牌，可改后重试
    } else if (pw.length < 8 || pw !== pw2) {
      return { ok: false, code: 'PASSWORD_WEAK', msg: '新密码至少 8 位且两次输入须一致。' };
    }
    if (!hashPassword || !setPasswordHash) return { ok: false, code: 'RESET_UNAVAILABLE', msg: '重置服务暂不可用，请稍后再试。' };
    const { salt, hash } = await hashPassword(pw);
    const out = await setPasswordHash(username, salt, hash);
    if (!out || !out.ok) return { ok: false, code: 'RESET_FAILED', msg: '重置失败，请重新申请。' };
    v.rec.consumedAt = now; // 单次消费，成功后立即作废
    let sessions = null;
    if (invalidateSessions) { try { sessions = await invalidateSessions(username); } catch (e) { sessions = { ok: false }; } }
    audit({ ev: 'recovery-reset-done', username, reference: v.rec.reference, at: now }); save();
    return { ok: true, code: 'RESET_DONE', msg: '密码已重置，全部登录会话已吊销，请用新密码登录。', sessionsRevoked: sessions, deletionCancelled: false };
  }

  // 邮箱绑定/换绑：已登录用户申请，向新邮箱发验证令牌；验证后才落 contact。
  async function requestEmailBind(input, now) {
    const username = norm(input && input.username);
    const email = norm(input && input.email);
    if (!username || !isEmail(email)) return { ok: false, code: 'VALIDATION', msg: '邮箱格式不正确。' };
    const key = username + '|email-bind';
    const prev = store.tokens[key];
    if (prev && !prev.consumedAt && prev.delivery !== 'failed' && now - prev.issuedAt < COOLDOWN_MS) {
      return { ok: true, code: 'EMAIL_BIND_ACK', msg: '验证邮件已发送，请查收（30 分钟内有效）。', cooled: true };
    }
    const { delivered } = await issue({
      username, purpose: 'email-bind', to: email, now,
      subject: 'QFRemote 绑定邮箱验证',
      buildText: (token, reference) =>
        `您正在为 QFRemote 账号 ${username} 绑定邮箱 ${email}，绑定后可用于密码找回。\n` +
        `验证链接（30 分钟内有效，只能使用一次）：${baseUrl}/recovery/email/verify?u=${encodeURIComponent(username)}&token=${token}\n` +
        `编号：${reference}\n如非本人操作请忽略本邮件。`,
    });
    return { ok: true, code: 'EMAIL_BIND_ACK', msg: '验证邮件已发送，请查收（30 分钟内有效）。', delivered };
  }

  async function verifyEmailBind(input, now) {
    const username = norm(input && input.username);
    const v = verifyToken(username, 'email-bind', input && input.token, now);
    if (!v.ok) return v;
    if (!setContact) return { ok: false, code: 'BIND_UNAVAILABLE', msg: '绑定服务暂不可用。' };
    await setContact(username, v.rec.to, now);
    v.rec.consumedAt = now;
    audit({ ev: 'email-bound', username, email: v.rec.to, at: now }); save();
    return { ok: true, code: 'EMAIL_BOUND', email: v.rec.to, msg: '邮箱已绑定，可用于密码找回。' };
  }

  return { requestPasswordReset, resetPassword, requestEmailBind, verifyEmailBind, _store: () => store };
}

module.exports = { createRecovery, TTL_MS, MAX_ATTEMPTS, COOLDOWN_MS, UNIFORM_ACK, isEmail };
