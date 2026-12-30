'use strict';
/* QFRemote 邀请邮件 + 找回路由 — ext 接线候选（round3，隔离）
 * server.js 既有邀请路由（/growth/api/me|bind|claim-permanent-pro、
 * /admin/api/growth/*、注册 inviteCode 绑定）保持不动，本模块只补
 * 缺口路由，handler 工厂注入 server.js 既有 helper：
 *   createInviteRecoveryRoutes({ growthLedger, recovery, transport,
 *     resolveAuth, denyIfBanned, sendJson, readJsonBody, log, baseUrl })
 *   -> async handle(req, res, pathname) 返回 true 表示已处理。
 * 新增路由：
 *   POST /recovery/request        密码找回申请（公开，统一 ack 防枚举）
 *   POST /recovery/reset          令牌重置密码（公开，单次令牌）
 *   POST /recovery/email/bind     已登录申请绑定/换绑邮箱（发验证信）
 *   POST /recovery/email/verify   邮箱验证令牌落绑定（公开，单次令牌）
 *   POST /growth/api/invite-mail  已登录发送邀请邮件（活动开放才发）
 * 发信一律走注入 transport，模块内无真发信实现。
 */
const crypto = require('crypto');
const { isEmail } = require('./recovery-core');

function createInviteRecoveryRoutes(deps = {}) {
  const { growthLedger, recovery, transport, resolveAuth, denyIfBanned, sendJson, readJsonBody, log } = deps;
  const baseUrl = deps.baseUrl || 'https://app.qfremote.top';
  const mailCooldown = new Map(); // username -> last invite-mail ms

  async function handle(req, res, p) {
    const now = Date.now();
    if (req.method === 'POST' && p === '/recovery/request') {
      if (!recovery) return sendJson(res, 503, { ok: false, code: 'RECOVERY_UNAVAILABLE' }), true;
      const body = await readJsonBody(req);
      return sendJson(res, 200, await recovery.requestPasswordReset(body, now)), true;
    }
    if (req.method === 'POST' && p === '/recovery/reset') {
      if (!recovery) return sendJson(res, 503, { ok: false, code: 'RECOVERY_UNAVAILABLE' }), true;
      const body = await readJsonBody(req);
      const out = await recovery.resetPassword(body, now);
      return sendJson(res, out.ok ? 200 : 400, out), true;
    }
    if (req.method === 'POST' && p === '/recovery/email/verify') {
      if (!recovery) return sendJson(res, 503, { ok: false, code: 'RECOVERY_UNAVAILABLE' }), true;
      const body = await readJsonBody(req);
      const out = await recovery.verifyEmailBind(body, now);
      return sendJson(res, out.ok ? 200 : 400, out), true;
    }
    if (req.method === 'POST' && p === '/recovery/email/bind') {
      if (!recovery) return sendJson(res, 503, { ok: false, code: 'RECOVERY_UNAVAILABLE' }), true;
      const auth = await resolveAuth(req);
      if (!auth) return sendJson(res, 401, { ok: false, error: '请先登录后再使用。' }), true;
      if (denyIfBanned && denyIfBanned(res, auth.user)) return true;
      const body = await readJsonBody(req);
      const out = await recovery.requestEmailBind({ username: auth.user, email: body.email }, now);
      return sendJson(res, out.ok ? 200 : 400, out), true;
    }
    if (req.method === 'POST' && p === '/growth/api/invite-mail') {
      if (!growthLedger) return sendJson(res, 503, { ok: false, code: 'GROWTH_UNAVAILABLE', msg: '邀请活动账本暂不可用，请稍后再试。' }), true;
      const auth = await resolveAuth(req);
      if (!auth) return sendJson(res, 401, { ok: false, error: '请先登录后再使用。' }), true;
      if (denyIfBanned && denyIfBanned(res, auth.user)) return true;
      const st = growthLedger.activity(now);
      if (st.state !== 'open') return sendJson(res, 200, { ok: false, code: 'ACTIVITY_CLOSED', msg: st.msg }), true;
      const body = await readJsonBody(req);
      const to = String(body.email || '').trim().toLowerCase();
      if (!isEmail(to)) return sendJson(res, 400, { ok: false, code: 'VALIDATION', msg: '邮箱格式不正确。' }), true;
      const last = mailCooldown.get(auth.user) || 0;
      if (now - last < 60e3) return sendJson(res, 429, { ok: false, code: 'RATE_LIMITED', msg: '发送太频繁，请稍后再试。' }), true;
      const ensured = growthLedger.ensureInviteCode(auth.user, now);
      if (!ensured.ok) return sendJson(res, 200, ensured), true;
      if (!transport || typeof transport.send !== 'function') {
        return sendJson(res, 503, { ok: false, code: 'MAIL_UNAVAILABLE', msg: '邮件发送暂不可用，可复制邀请码手动分享。', code: ensured.code }), true;
      }
      const reference = 'inv_' + crypto.randomBytes(8).toString('hex');
      try {
        await transport.send({
          to,
          subject: '邀请您使用 QFRemote',
          text:
            `${auth.user} 邀请您使用 QFRemote。\n` +
            `注册链接：${baseUrl}/register?invite=${ensured.code}\n` +
            `邀请码：${ensured.code}（普通邀新与星耀创始者活动，截止 2030-01-01 北京时间含当天）\n` +
            `编号：${reference}`,
          reference,
        });
      } catch (e) {
        if (log) log({ ev: 'invite-mail-failed', user: auth.user, reference, err: String(e && e.message || e) });
        return sendJson(res, 502, { ok: false, code: 'MAIL_FAILED', msg: '邮件发送失败，可复制邀请码手动分享。', inviteCode: ensured.code, reference }), true;
      }
      mailCooldown.set(auth.user, now);
      return sendJson(res, 200, { ok: true, code: 'INVITE_MAIL_SENT', inviteCode: ensured.code, reference }), true;
    }
    return false;
  }

  return { handle };
}

module.exports = { createInviteRecoveryRoutes };
