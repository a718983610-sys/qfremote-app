'use strict';

// Same-device web keepalive. No 90-second cap. Explicit disconnect,
// revocation, and expiry never reconnect and never switch devices.
// This decision is read-only. It does not open a control channel.
const RESUME_EVENTS = new Set(['background', 'app-switch', 'idle', 'network-recovery']);
const HELD_RESUME_MAX_ATTEMPTS = 5;
const HELD_RESUME_BACKOFF_MS = Object.freeze([2000, 4000, 8000, 16000, 32000]);

function base(state) {
  const deviceId = state && typeof state.deviceId === 'string' ? state.deviceId : '';
  return {
    deviceId,
    autoReconnect: false,
    relogin: false,
    reselect: false,
    switchDevice: false,
    readOnly: true,
    controllable: false,
  };
}

function decideKeepalive(state, event) {
  const out = base(state);
  if (!state || state.userStopped === true || event === 'user-disconnect') {
    return { ...out, action: 'stay-disconnected', reason: 'user-disconnect' };
  }
  if (state.authExpired === true || event === 'auth-expired') {
    return { ...out, action: 'stop-to-list', reason: 'auth-expired', deviceId: '' };
  }
  if (state.authAlive !== true || event === 'auth-revoked') {
    return { ...out, action: 'stop-to-list', reason: 'auth-revoked', deviceId: '' };
  }
  if (state.deviceInDirectory !== true || event === 'device-missing') {
    return { ...out, action: 'stop-to-list', reason: 'device-missing', deviceId: '' };
  }
  if (event === 'device-offline') {
    return { ...out, action: 'wait', reason: 'device-offline' };
  }
  if (!out.deviceId || state.connected !== true && !RESUME_EVENTS.has(event)) {
    return { ...out, action: 'stay-disconnected', reason: 'no-device' };
  }
  if (RESUME_EVENTS.has(event) || event === 'still-connected') {
    return { ...out, action: 'resume-same', reason: event, autoReconnect: true, deviceId: out.deviceId };
  }
  return { ...out, action: 'stay-disconnected', reason: 'unhandled' };
}

function decideHeldResume(state) {
  const out = base(state);
  const attempts = Number(state && state.attempts) || 0;
  if (!state || state.userStopped === true) {
    return { ...out, action: 'stay-disconnected', reason: 'user-disconnect', retry: false, attempts };
  }
  if (state.authExpired === true) {
    return { ...out, action: 'stop-to-list', reason: 'auth-expired', retry: false, attempts, deviceId: '' };
  }
  if (state.authAlive !== true) {
    return { ...out, action: 'stop-to-list', reason: 'auth-revoked', retry: false, attempts, deviceId: '' };
  }
  if (state.deviceInDirectory === false) {
    return { ...out, action: 'stop-to-list', reason: 'device-missing', retry: false, attempts, deviceId: '' };
  }
  if (state.deviceOnline !== true) {
    if (attempts >= HELD_RESUME_MAX_ATTEMPTS) {
      return { ...out, action: 'stop-to-list', reason: 'retry-exhausted', retry: false, attempts };
    }
    const delayMs = HELD_RESUME_BACKOFF_MS[Math.min(attempts, HELD_RESUME_BACKOFF_MS.length - 1)];
    return { ...out, action: 'wait-backoff', reason: 'device-offline', retry: true, delayMs, attempts: attempts + 1 };
  }
  return { ...out, action: 'resume-same', reason: 'device-online', retry: false, attempts, autoReconnect: true };
}

function headerOne(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  const value = headers[name];
  if (value == null) return undefined;
  if (Array.isArray(value)) {
    if (value.length !== 1 || typeof value[0] !== 'string') return null;
    return value[0];
  }
  return typeof value === 'string' ? value : null;
}

function evaluateKeepaliveHeaders(headers) {
  const event = headerOne(headers, 'x-qfr-keepalive-event');
  if (event === undefined) return { apply: false, allow: true };
  if (event === null || event.length === 0 || event.length > 64) {
    return { apply: true, allow: false, reason: 'bad-event' };
  }
  const deviceHeader = headerOne(headers, 'x-qfr-keepalive-device');
  const deviceId = typeof deviceHeader === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(deviceHeader) ? deviceHeader : '';
  const state = {
    connected: true,
    deviceId,
    authAlive: event !== 'auth-revoked' && event !== 'auth-expired',
    authExpired: event === 'auth-expired',
    deviceInDirectory: event !== 'device-missing',
    deviceOnline: event !== 'device-offline',
    userStopped: event === 'user-disconnect',
    attempts: 0,
    controlGranted: true,
  };
  const decision = decideKeepalive(state, event);
  const held = decideHeldResume(state);
  const allow = decision.action === 'resume-same'
    && decision.controllable === false
    && held.action === 'resume-same'
    && held.controllable === false;
  return { apply: true, allow, decision, held };
}

module.exports = {
  decideKeepalive,
  decideHeldResume,
  evaluateKeepaliveHeaders,
  RESUME_EVENTS,
  HELD_RESUME_MAX_ATTEMPTS,
  HELD_RESUME_BACKOFF_MS,
};
