'use strict';
// Opt-in composition only. No listener, production path, credential read or ledger opener.
const { createEngine } = require('../friends/support/support');

const CHANNELS = new Set(['software', 'web', 'qfclash']);
const DENIALS = new Set(['G1', 'G2', 'G3', 'G4', 'G5', 'BAN_PERM', 'BAN_UNTIL', 'DEVICE_BANNED', 'DEVICE_REVIEW']);
const fail = code => ({ ok: false, code });
const validUser = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;

function createK2Wiring({ licenseCore, store, resolvePrincipal, aiChannel = null, clock = Date.now } = {}) {
  if (!licenseCore || typeof licenseCore.evaluate !== 'function' || typeof licenseCore.buildStatusView !== 'function') {
    throw new TypeError('K2 requires the authoritative license core instance');
  }
  if (typeof resolvePrincipal !== 'function' || typeof clock !== 'function') {
    throw new TypeError('K2 requires a trusted principal resolver and clock');
  }
  for (const method of ['getSession', 'putSession', 'putTicket', 'openTicketOf', 'allTickets', 'appendMessage', 'appendUnhit']) {
    if (!store || typeof store[method] !== 'function') throw new TypeError('K2 requires a support store');
  }
  if (aiChannel !== null && (typeof aiChannel.ask !== 'function' || typeof aiChannel.enabled !== 'function')) {
    throw new TypeError('K2 requires an explicit AI channel or null');
  }

  async function subject(context) {
    try {
      const principal = await resolvePrincipal(context);
      return principal && validUser(principal.username) ? principal.username : null;
    } catch (_) { return null; }
  }

  function validRequest(request) {
    if (!request || !CHANNELS.has(request.channel)) return false;
    const hasDevice = request.deviceCode !== undefined || request.platform !== undefined;
    if (!hasDevice) return true;
    return request.channel === 'software' && typeof request.deviceCode === 'string' &&
      request.deviceCode.trim().length > 0 && request.deviceCode.length <= 256 &&
      !/[\x00-\x1f\x7f]/.test(request.deviceCode) && ['pc', 'mobile'].includes(request.platform);
  }

  async function decision(username, request) {
    if (!validRequest(request)) return { available: false, allowed: false, code: 'BAD_REQUEST' };
    try {
      const at = clock();
      if (!validTime(at)) throw new Error('clock unavailable');
      const ctx = { channel: request.channel };
      if (request.deviceCode !== undefined) Object.assign(ctx, { deviceCode: request.deviceCode, platform: request.platform });
      const value = await licenseCore.evaluate(username, at, ctx);
      // A malformed or unknown decision must not become permission. No shadow bypass.
      if (!value || typeof value.allow !== 'boolean' ||
          (value.allow ? value.code !== 'OK' : !DENIALS.has(value.code))) throw new Error('invalid authority response');
      const result = { available: true, allowed: value.allow, code: value.code,
        subject: username, channel: request.channel, checkedAt: at };
      for (const key of ['trial', 'forceLogout', 'slotReserved', 'slotAlready']) {
        if (typeof value[key] === 'boolean') result[key] = value[key];
      }
      for (const key of ['trialExpiresMs', 'keyExpiresMs', 'endsAt']) {
        if (validTime(value[key])) result[key] = value[key];
      }
      return result;
    } catch (_) {
      return { available: false, allowed: false, code: 'ENTITLEMENT_UNAVAILABLE' };
    }
  }

  const unavailable = async () => ({ available: false });
  const providers = {
    getFreeze: unavailable, getAppeal: unavailable, getBan: unavailable, getPoints: unavailable,
    verifyPassword: unavailable,
    async getLicenseState(username) {
      if (!validUser(username)) return { available: false };
      try {
        const at = clock();
        if (!validTime(at)) return { available: false };
        const view = await licenseCore.buildStatusView(username, at);
        if (!view || view.username !== username || typeof view.displayStatus !== 'string') return { available: false };
        // Same authority; never pass state(), keys, grants, passwords or raw exception text.
        const result = { available: true, found: true };
        for (const key of ['displayStatus', 'planName', 'maskedKey', 'webBy']) {
          if (view[key] === null || typeof view[key] === 'string') result[key] = view[key];
        }
        for (const key of ['trialExpiresMs', 'keyExpiresMs']) {
          if (view[key] === null || validTime(view[key])) result[key] = view[key];
        }
        for (const key of ['webEnabled', 'everBanned']) {
          if (typeof view[key] === 'boolean') result[key] = view[key];
        }
        if (view.activeBan && typeof view.activeBan.code === 'string') {
          result.activeBanCode = view.activeBan.code;
          result.banLink = view.activeBan.permanent === true || ['B6', 'B7', 'B9'].includes(view.activeBan.code.toUpperCase());
        }
        return result;
      } catch (_) { return { available: false }; }
    }
  };
  const engine = createEngine({ store, providers, aiChannel });
  const active = new Set();

  async function authorize(context, request) {
    const username = await subject(context);
    if (!username) return { available: false, allowed: false, code: 'UNAUTHENTICATED' };
    return decision(username, request);
  }

  async function openSession(context, request) {
    const username = await subject(context);
    if (!username) return fail('UNAUTHENTICATED');
    // AI sessions bind a channel, not hardware identifiers or caller-supplied member flags.
    if (!request || !CHANNELS.has(request.channel) || request.deviceCode !== undefined || request.platform !== undefined) return fail('BAD_REQUEST');
    const access = await decision(username, { channel: request.channel });
    if (!access.allowed) return { ...fail(access.code), entitlement: access };
    try {
      const session = engine.newSession('user', username);
      session.k2 = { version: 1, channel: request.channel };
      store.putSession(session);
      return { ok: true, sessionId: session.id, entitlement: access };
    } catch (_) { return fail('SUPPORT_UNAVAILABLE'); }
  }

  async function reply(context, request) {
    const username = await subject(context);
    if (!username) return fail('UNAUTHENTICATED');
    if (!request || typeof request.sessionId !== 'string' || !/^sup_[a-f0-9]{18}$/.test(request.sessionId) ||
        typeof request.text !== 'string' || !request.text.trim() || request.text.length > 2000) return fail('BAD_REQUEST');
    let session;
    try { session = store.getSession(request.sessionId); }
    catch (_) { return fail('SUPPORT_UNAVAILABLE'); }
    // Identical error for unknown, foreign, anonymous and legacy/unbound sessions.
    if (!session || session.id !== request.sessionId || session.kind !== 'user' || session.user !== username ||
        !session.k2 || session.k2.version !== 1 || !CHANNELS.has(session.k2.channel) ||
        (session.verifiedAccount && session.verifiedAccount !== username)) return fail('SESSION_UNAVAILABLE');
    if (active.has(session.id)) return fail('SESSION_BUSY');
    active.add(session.id);
    try {
      // Never cache a login-time grant; expiry/ban/read failure closes this request.
      const access = await decision(username, { channel: session.k2.channel });
      if (!access.allowed) return { ...fail(access.code), entitlement: access };
      const messages = await engine.handleText(session, request.text);
      if (!Array.isArray(messages) || !messages.length || messages.some(row => !row || typeof row.kind !== 'string' || typeof row.text !== 'string')) {
        return fail('SUPPORT_UNAVAILABLE');
      }
      const projected = messages.map(row => {
        const result = { role: 'bot', kind: row.kind, text: row.text };
        for (const key of ['entryId', 'channel', 'model', 'ticketId']) {
          if (row[key] === null || typeof row[key] === 'string') result[key] = row[key];
        }
        if (Array.isArray(row.options)) result.options = row.options
          .filter(option => option && typeof option.id === 'string' && typeof option.label === 'string')
          .map(({ id, label }) => ({ id, label }));
        return result;
      });
      return { ok: true, sessionId: session.id, entitlement: access,
        source: projected.every(row => row.kind === 'ai') ? 'ai' : 'support', messages: projected };
    } catch (_) { return fail('SUPPORT_UNAVAILABLE'); }
    finally { active.delete(session.id); }
  }

  return Object.freeze({ authorize, openSession, reply });
}

module.exports = { createK2Wiring };
