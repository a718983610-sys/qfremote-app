'use strict';

// Direct-use decisions for the product sentence:
// install, log in, and the computer binds itself; the phone on the same
// account connects with one tap. No pair code, no typed device code, no
// port, no plugin. A drop reconnects until the user disconnects.
// Generating a key writes the manual for an already-bound device beside it.
// This file does not grant LEA admit, and it does not change license freeze.

// round11 canonical device identity: the lea binding ledger key --
// bare node id (MeshCentral 'node//' prefix stripped, trimmed). Every
// comparison/issuance in the desk path uses this form only.
function canonicalDeviceId(id) {
  const s = String(id || '').trim();
  return s.startsWith('node//') ? s.slice(6).trim() : s;
}

function norm(account) {
  return String(account || '').trim().toLowerCase();
}

function decideOwnedGrant({ account, deviceId, ownedIds } = {}) {
  const me = norm(account);
  if (!me) return { ok: false, code: 'VALIDATION', reason: '没有登录账号。' };
  const ids = [...new Set((Array.isArray(ownedIds) ? ownedIds : [])
    .map(canonicalDeviceId).filter(Boolean))];
  const requested = canonicalDeviceId(deviceId);
  if (!requested) {
    if (ids.length === 1) return { ok: true, account: me, deviceId: ids[0], picked: 'only' };
    if (ids.length === 0) {
      return {
        ok: false,
        code: 'NO_BOUND_DEVICE',
        reason: '还没有电脑登录绑定。安装后登录会自动绑上，不用填设备码。',
      };
    }
    return { ok: false, code: 'CHOOSE_DEVICE', devices: ids.slice(), reason: '这个账号有多台已绑定电脑，点其中一台，不要另填设备码。' };
  }
  if (!ids.includes(requested)) return { ok: false, code: 'NOT_OWNED', reason: '这台设备不在当前账号已绑定的电脑里。' };
  return { ok: true, account: me, deviceId: requested, picked: 'chosen' };
}

function decidePhoneConnect(input) {
  input = input || {};
  const account = norm(input.account);
  if (!input.loggedIn || !account) return { ok: false, code: 'LOGIN', needsPair: false, needsDeviceCode: false, needsPort: false, needsPlugin: false, reason: '请先登录。' };
  if (input.owned !== true && input.shared !== true) {
    return { ok: false, code: 'UNBOUND', needsPair: false, needsDeviceCode: false, needsPort: false, needsPlugin: false, reason: '同账号下还没有这台已绑定电脑。' };
  }
  if (input.online === false) {
    return { ok: false, code: 'OFFLINE', needsPair: false, needsDeviceCode: false, needsPort: false, needsPlugin: false, reason: '电脑离线。恢复在线后同账号直接点连接，不用配对。' };
  }
  return {
    ok: true,
    code: 'CONNECT',
    account,
    needsPair: false,
    needsDeviceCode: false,
    needsPort: false,
    needsPlugin: false,
    reason: '同账号点连接即可。不看配对码、设备码、端口或插件。',
  };
}

// Network drops keep trying. The user, a dead login, or a missing device stops it.
function decideSessionHold(state) {
  state = state || {};
  if (state.userStopped === true) return { action: 'stop', reason: 'user-disconnect', retry: false, exhausts: false };
  if (state.authExpired === true) return { action: 'stop', reason: 'auth-expired', retry: false, exhausts: false };
  if (state.authAlive !== true) return { action: 'stop', reason: 'auth-revoked', retry: false, exhausts: false };
  if (state.deviceInDirectory === false) return { action: 'stop', reason: 'device-missing', retry: false, exhausts: false };
  if (state.deviceOnline === false) return { action: 'reconnect', reason: 'device-offline', retry: true, exhausts: false };
  return { action: 'stay', reason: 'connected', retry: false, exhausts: false };
}

module.exports = { decideOwnedGrant, decidePhoneConnect, decideSessionHold, canonicalDeviceId };
