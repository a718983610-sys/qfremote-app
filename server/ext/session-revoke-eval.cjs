'use strict';

// 删号步骤 revoke-sessions 的判定。invalidateAllSessions 从不返回 ok，
// 它的确认信号是 allRevoked：由 buildInvalidationReceipt 按 webPush 计算，
// 只有 mcForceCloseUserSessions 回 pushed:true 且 detail 属于
// closed-and-restored / no-active-sessions / already-locked 才为 true
// （decideWebForceClose 在没有在线会话时直接回 no-active-sessions）。
// closed-restore-unconfirmed、svc-config-unavailable、skipped-guarded-admin 等都不算确认。
const CONFIRMABLE_WEB_DETAILS = new Set(['closed-and-restored', 'no-active-sessions', 'already-locked']);

function isWebPushConfirmed(wp) {
  if (!wp || typeof wp !== 'object' || Array.isArray(wp)) return false;
  if (wp.ok === false || wp.pushed !== true || wp.error) return false;
  return CONFIRMABLE_WEB_DETAILS.has(wp.detail);
}

function evaluateSessionRevocation(res) {
  if (!res || typeof res !== 'object' || Array.isArray(res)) return { ok: false, code: 'SESSION_REVOKE' };
  if (res.ok === false || res.error) return { ok: false, code: 'SESSION_REVOKE' };
  if (res.allRevoked !== true) return { ok: false, code: 'SESSION_REVOKE' };
  // allRevoked 为 true 但带回的 webPush 本身不可确认时，同样不认。
  if (Object.prototype.hasOwnProperty.call(res, 'webPush') && !isWebPushConfirmed(res.webPush)) {
    return { ok: false, code: 'SESSION_REVOKE' };
  }
  return { ok: true, revokedXids: res.revokedXids || 0, extSessionsCleared: res.extSessionsCleared || 0 };
}

module.exports = { evaluateSessionRevocation, isWebPushConfirmed };
