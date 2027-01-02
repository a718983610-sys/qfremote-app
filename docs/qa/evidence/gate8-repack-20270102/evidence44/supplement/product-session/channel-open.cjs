'use strict';

/**
 * 把通道裁决映射成开会话时可直接照用的 HTTP 结果（供 ai-fast-routes 接线）。
 *
 * 与 fast-lane-gate 的 verifyTicket 输出对接：claim 来自已验签票据
 * {source, permanent, proUntil, revoked, account, deviceId, ...}。
 *
 * 返回值：
 *   { proceed: true }                      —— 继续走现有 fast/open 视频流路径
 *   { proceed:false, status, body }        —— 直接按 body 回给客户端
 */
const { decideChannel, CHANNEL_VIDEO, CHANNEL_SNAPSHOT } = require('./channel-choice.cjs');

function decideFastOpen({ claim, now, chosen = null } = {}) {
  const account = claim && typeof claim === 'object'
    ? {
        permanent: claim.permanent === true,
        proUntil: Number.isFinite(claim.proUntil) ? claim.proUntil : null,
        revoked: claim.revoked === true,
        pro: claim.permanent === true || (Number.isFinite(claim.proUntil) && claim.proUntil > now),
      }
    : null;
  const d = decideChannel({ account, now, chosen });
  if (d.action === 'refuse') {
    return {
      proceed: false,
      status: 403,
      body: { ok: false, code: 'ENTITLEMENT_UNKNOWN', ask: false, fast: false, video: false, reason: d.reason },
    };
  }
  if (d.action === 'ask') {
    // 有效 Pro 且未选过通道：不许默认开视频，要求客户端先问用户。
    return {
      proceed: false,
      status: 409,
      body: {
        ok: false, code: 'CHANNEL_CHOICE_REQUIRED', ask: true,
        choices: [CHANNEL_VIDEO, CHANNEL_SNAPSHOT],
        fast: false, video: false, reason: d.reason,
      },
    };
  }
  if (d.channel === CHANNEL_SNAPSHOT) {
    return {
      proceed: false,
      status: 200,
      body: {
        ok: true, channel: CHANNEL_SNAPSHOT, mode: 'snapshot',
        open: true, ask: false, fast: false, video: false,
        reason: d.reason, explicitFallback: true,
      },
    };
  }
  return { proceed: true };
}

module.exports = { decideFastOpen };
