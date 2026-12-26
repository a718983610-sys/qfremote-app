'use strict';

/**
 * 远程双通道选择裁决（2026-12-26 站长口径）。
 *
 * 规则：
 *  - 权益跟「绑定 API 密钥对应的账号」绑定，不写进密钥本身；每次连接联网查账号 Pro。
 *  - 有效 Pro：必须先问用户走「快速视频流」还是「快照流」，用户选了才开。
 *  - 用户此前已选定视频流（如主聊 Muse 远程）：不再重复问，直接开视频流。
 *  - 普通会员 / Pro 过期 / 已撤销：不询问，直接快照流，且必须带原因码，不静默回退。
 *  - 两条通道各自都要权限校验；请求头、正文 proActive、本地标记、旧票都不能代替联网结果。
 */

const CHANNEL_VIDEO = 'video';
const CHANNEL_SNAPSHOT = 'snapshot';

const REASON = Object.freeze({
  PRO_ACTIVE: 'PRO_ACTIVE',
  PRO_EXPIRED: 'PRO_EXPIRED',
  PRO_REVOKED: 'PRO_REVOKED',
  NOT_PRO: 'NOT_PRO',
  ENTITLEMENT_UNKNOWN: 'ENTITLEMENT_UNKNOWN',
});

function decideChannel({ account, now, chosen = null, canUseSnapshot = true } = {}) {
  const a = account && typeof account === 'object' ? account : null;
  const snapshotOnly = (reason) => ({
    action: 'open',
    channel: CHANNEL_SNAPSHOT,
    ask: false,
    reason,
    // 过期/无 Pro 必须显式说明为何没走视频流，禁止静默回退。
    explicitFallback: true,
  });
  if (!a) return { action: 'refuse', channel: null, ask: false, reason: REASON.ENTITLEMENT_UNKNOWN };
  if (a.revoked === true) return snapshotOnly(REASON.PRO_REVOKED);
  // 永久 Pro 恒有效；限期 Pro 只认 proUntil（过期后即便带上旧的 pro:true 也不算有效）。
  const proActive =
    a.permanent === true ||
    (Number.isFinite(a.proUntil) ? a.proUntil > now : a.pro === true);
  if (!proActive) {
    const reason = Number.isFinite(a.proUntil) && a.proUntil <= now ? REASON.PRO_EXPIRED : REASON.NOT_PRO;
    return snapshotOnly(reason);
  }
  if (chosen === CHANNEL_VIDEO) {
    return { action: 'open', channel: CHANNEL_VIDEO, ask: false, reason: REASON.PRO_ACTIVE };
  }
  if (chosen === CHANNEL_SNAPSHOT) {
    return { action: 'open', channel: CHANNEL_SNAPSHOT, ask: false, reason: REASON.PRO_ACTIVE };
  }
  if (!canUseSnapshot) {
    // 无快照权限的 Pro 也必须先问，不能替用户选。
    return { action: 'ask', channel: null, ask: true, reason: REASON.PRO_ACTIVE };
  }
  // 有效 Pro 且未选过：必须询问，不能默认开视频。
  return { action: 'ask', channel: null, ask: true, reason: REASON.PRO_ACTIVE };
}

module.exports = { decideChannel, CHANNEL_VIDEO, CHANNEL_SNAPSHOT, REASON };
