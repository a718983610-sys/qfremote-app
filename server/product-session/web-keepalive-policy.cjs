'use strict';

// Same-device web keepalive. No 90-second cap. Explicit disconnect and
// revoked/missing authorization never reconnect, and never switch devices.
const RESUME_EVENTS = new Set(['background', 'app-switch', 'idle', 'network-recovery']);

function decideKeepalive(state, event) {
  const deviceId = state && typeof state.deviceId === 'string' ? state.deviceId : '';
  const base = {
    deviceId,
    autoReconnect: false,
    relogin: false,
    reselect: false,
    switchDevice: false,
  };
  if (!state || state.userStopped === true || event === 'user-disconnect') {
    return { ...base, action: 'stay-disconnected', reason: 'user-disconnect' };
  }
  if (state.authAlive !== true || event === 'auth-revoked') {
    return { ...base, action: 'stop-to-list', reason: 'auth-revoked', deviceId: '' };
  }
  if (state.deviceInDirectory !== true || event === 'device-missing') {
    return { ...base, action: 'stop-to-list', reason: 'device-missing', deviceId: '' };
  }
  if (!deviceId || state.connected !== true && !RESUME_EVENTS.has(event)) {
    return { ...base, action: 'stay-disconnected', reason: 'no-device' };
  }
  if (RESUME_EVENTS.has(event) || event === 'still-connected') {
    return { ...base, action: 'resume-same', reason: event, autoReconnect: true, deviceId };
  }
  return { ...base, action: 'stay-disconnected', reason: 'unhandled' };
}

module.exports = { decideKeepalive, RESUME_EVENTS };
