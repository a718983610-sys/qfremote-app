'use strict';

// Same-device web keepalive. No 90-second cap. Explicit disconnect,
// revocation, and expiry never reconnect and never switch devices.
// A request header cannot grant control. Control on a resume-same
// decision requires a real host-control consent that permits input
// for this same device. A client inputReady flag is not a grant.
// A resume never replays input that was queued before the drop.
const { isHostControlConsent } = require('./host-control-consent.cjs');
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
    replayed: 0,
    staleInput: 'dropped',
    droppedInput: 0,
  };
}

function dropStaleInput(queue) {
  const dropped = Array.isArray(queue) ? queue.length : 0;
  return { queue: [], dropped, replayed: 0 };
}

function sealControl(decision, consent) {
  const stale = dropStaleInput(consent && consent.staleInput);
  const locked = {
    ...decision,
    readOnly: true,
    controllable: false,
    controlChannel: 'builtin',
    replayed: 0,
    staleInput: 'dropped',
    droppedInput: stale.dropped,
  };
  if (!decision || decision.action !== 'resume-same') return locked;
  const owner = consent && consent.owner;
  const binding = consent && consent.binding;
  const deviceId = typeof decision.deviceId === 'string' ? decision.deviceId : '';
  if (!deviceId || !binding || binding.device !== deviceId) return locked;
  if (!isHostControlConsent(owner)) return locked;
  let allowed = false;
  try { allowed = owner.permits('input', binding) === true; }
  catch (e) { allowed = false; }
  if (!allowed) return locked;
  return {
    ...decision,
    readOnly: false,
    controllable: true,
    controlChannel: 'host-consent',
    replayed: 0,
    staleInput: 'dropped',
    droppedInput: stale.dropped,
  };
}

function decideKeepalive(state, event, consent) {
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
    return sealControl({ ...out, action: 'stay-disconnected', reason: 'no-device' }, consent);
  }
  if (RESUME_EVENTS.has(event) || event === 'still-connected') {
    return sealControl({ ...out, action: 'resume-same', reason: event, autoReconnect: true, deviceId: out.deviceId }, consent);
  }
  return sealControl({ ...out, action: 'stay-disconnected', reason: 'unhandled' }, consent);
}

function decideHeldResume(state, consent) {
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
  return sealControl({ ...out, action: 'resume-same', reason: 'device-online', retry: false, attempts, autoReconnect: true }, consent);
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

function stateFromHeaders(headers) {
  const event = headerOne(headers, 'x-qfr-keepalive-event');
  if (event === undefined) return { apply: false };
  if (event === null || event.length === 0 || event.length > 64) {
    return { apply: true, bad: true };
  }
  const deviceHeader = headerOne(headers, 'x-qfr-keepalive-device');
  const deviceId = typeof deviceHeader === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(deviceHeader) ? deviceHeader : '';
  return {
    apply: true,
    bad: false,
    event,
    state: {
      connected: true,
      deviceId,
      authAlive: event !== 'auth-revoked' && event !== 'auth-expired',
      authExpired: event === 'auth-expired',
      deviceInDirectory: event !== 'device-missing',
      deviceOnline: event !== 'device-offline',
      userStopped: event === 'user-disconnect',
      attempts: 0,
    },
  };
}

function evaluateKeepaliveHeaders(headers) {
  const parsed = stateFromHeaders(headers);
  if (!parsed.apply) return { apply: false, allow: true };
  if (parsed.bad) return { apply: true, allow: false, reason: 'bad-event' };
  // Headers never carry consent. A client header cannot open the control channel.
  const decision = decideKeepalive(parsed.state, parsed.event);
  const held = decideHeldResume(parsed.state);
  const allow = decision.action === 'resume-same'
    && decision.controllable === false
    && held.action === 'resume-same'
    && held.controllable === false;
  return { apply: true, allow, decision, held };
}

function evaluateKeepaliveResume(headers, consentFor) {
  const parsed = stateFromHeaders(headers);
  if (!parsed.apply) return { apply: false, allow: true };
  if (parsed.bad) return { apply: true, allow: false, reason: 'bad-event' };
  let consent = null;
  if (typeof consentFor === 'function') {
    try {
      const value = consentFor(parsed.state.deviceId);
      if (value && typeof value === 'object' && typeof value.then !== 'function') consent = value;
    } catch (e) { consent = null; }
  }
  const decision = decideKeepalive(parsed.state, parsed.event, consent);
  const held = decideHeldResume(parsed.state, consent);
  const allow = decision.action === 'resume-same' && held.action === 'resume-same';
  return { apply: true, allow, decision, held, controlFromHeader: false };
}

module.exports = {
  decideKeepalive,
  decideHeldResume,
  evaluateKeepaliveHeaders,
  evaluateKeepaliveResume,
  RESUME_EVENTS,
  HELD_RESUME_MAX_ATTEMPTS,
  HELD_RESUME_BACKOFF_MS,
};
