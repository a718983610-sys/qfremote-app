'use strict';
// Server-side host frame relay (round12): the cross-machine leg
// between the Tokyo server and the host agent on the user's machine.
//
// Topology (round11 residual 1): round10's Unix socket cannot cross
// machines. This relay implements the exact transport contract
// round10's host-injector consumes -- transport.request(frame) ->
// Promise<frame> -- but moves frames over an abstract message
// channel (LEA session / bridge; see relay-wire.cjs for the channel
// contract and the candidate TCP binding) to the host-side
// forwarder, which hands them to the round11 agent's local listener.
//
// Rules carried over unchanged:
//  - Only frames inside a signed allow scope are forwarded. The
//    relay keeps an allow registry fed by consent-decision frames
//    returning over the channel: an 'allow' decision registers
//    (binding, scope) for 120 s (the round10 grant lifetime);
//    'deny'/'revoke' clear it. An inject whose action's scope has
//    no live registry entry is answered locally with
//    applied=false, code=HOST_NO_LIVE_GRANT and never crosses the
//    channel. The host agent re-checks its own grant gate on
//    arrival (round11), so the relay registry is a forwarding
//    filter, never an authority: it cannot mint permission, and
//    consent + upstreamPermits remain the only判定 in
//    touch-session-authority.
//  - Receipts pass through verbatim and are never a判定门槛: a lost
//    or late receipt settles that one request as unconfirmed via
//    the injector's existing path; the relay refuses nothing
//    afterwards, revokes nothing, throttles nothing.
//  - Consent challenges are forwarded only for the pinned hostKey
//    of this device; a challenge naming another key is refused
//    locally (no prompt on the wrong machine, no signature).
//
// Disconnect / reconnect: pending injects settle as errors on
// disconnect (the injector reports HOST_RECEIPT_UNCONFIRMED) and
// are NEVER replayed after reconnect -- a replayed inject could
// double-apply input. Pending consent challenges likewise settle
// and are never resent (15 s challenge expiry; resending would
// re-prompt). The consent binding survives reconnect through the
// registry: entries keep their absolute expiry across a channel
// drop, and the reconnect handshake exchanges registry digests
// (binding+scope+expiresAt) with the forwarder so both sides agree
// which allows are still live. An allow that expired during the
// outage is dead on both sides; nothing is resurrected.
const { randomUUID } = require('node:crypto');
const { encodeFrame, createReassembler, createSendQueue } =
  require('./relay-wire.cjs');

const GRANT_MS = 120000; // round10 allow lifetime
const SCOPES = new Set(['input', 'clipboard:read-host',
                        'clipboard:write-host']);
// Same action->scope mapping as touch5-validate scopeForAction.
function scopeForAction(action) {
  if (action === 'copy') return 'clipboard:read-host';
  if (action === 'paste') return 'clipboard:write-host';
  return 'input';
}
const bindingKey = b => [b.account, b.device, b.session, b.revision]
  .join('|');

function createHostFrameRelay({ leaDeviceId, pinnedHostKey,
                                maxPending = 64, now = Date.now } = {}) {
  if (typeof leaDeviceId !== 'string' || !leaDeviceId ||
      typeof pinnedHostKey !== 'string' || !pinnedHostKey) return null;
  let channel = null;
  let queue = null;
  let epoch = 0;
  const pending = new Map();   // frame id -> {resolve, reject, kind}
  const registry = new Map();  // bindingKey|scope -> expiresAt
  const stats = { forwarded: 0, refusedNoGrant: 0, refusedHostKey: 0,
                  backpressured: 0, disconnects: 0, handshakes: 0,
                  receipts: 0, decisions: 0 };

  function liveRegistry() {
    const t = now();
    const out = [];
    for (const [key, expiresAt] of registry) {
      if (expiresAt <= t) { registry.delete(key); continue; }
      const cut = key.lastIndexOf('|');
      out.push({ binding: key.slice(0, cut), scope: key.slice(cut + 1),
                 expiresAt });
    }
    return out;
  }
  function settleAll(err) {
    const rows = [...pending.values()];
    pending.clear();
    for (const row of rows) row.reject(err);
  }

  function onFrame(frame) {
    if (!frame || typeof frame !== 'object') return;
    if (frame.kind === 'relay-hello-ack') {
      // Forwarder reports the grants its host agent still holds.
      // Intersect, never union: an allow lives only if BOTH sides
      // still hold it unexpired. The forwarder cannot resurrect a
      // grant the server side has dropped or let expire.
      const theirs = new Map();
      for (const g of Array.isArray(frame.grants) ? frame.grants : []) {
        if (g && typeof g.binding === 'string' && SCOPES.has(g.scope) &&
            Number.isSafeInteger(g.expiresAt)) {
          theirs.set(g.binding + '|' + g.scope, g.expiresAt);
        }
      }
      const t = now();
      for (const [key, expiresAt] of registry) {
        const other = theirs.get(key);
        if (!other || other <= t || expiresAt <= t) registry.delete(key);
        else registry.set(key, Math.min(expiresAt, other));
      }
      stats.handshakes++;
      return;
    }
    const row = typeof frame.id === 'string' ? pending.get(frame.id) : null;
    if (frame.kind === 'consent-decision' && row && row.challenge) {
      const c = row.challenge;
      const key = bindingKey(c) + '|' + c.scope;
      if (frame.decision === 'allow') {
        registry.set(key, now() + GRANT_MS);
      } else if (frame.decision === 'deny' ||
                 frame.decision === 'revoke') {
        if (frame.decision === 'revoke') {
          for (const k of registry.keys()) {
            if (k.startsWith(bindingKey(c) + '|')) registry.delete(k);
          }
        } else registry.delete(key);
      }
      stats.decisions++;
    }
    if (frame.kind === 'receipt') stats.receipts++;
    if (!row) return; // late/duplicate: injector records, relay drops
    pending.delete(frame.id);
    row.resolve(frame);
  }

  // Attach a fresh channel (initial connect or reconnect). Any
  // previous channel's pending work settles as unconfirmed first.
  function attachChannel(next) {
    if (channel) {
      settleAll(new Error('host relay channel replaced'));
      try { channel.close(); } catch { /* gone */ }
    }
    channel = next;
    epoch++;
    queue = createSendQueue({ channel });
    if (typeof channel.onDrain === 'function') {
      channel.onDrain(() => queue.notifyDrain());
    }
    const reassembler = createReassembler({ onFrame });
    channel.onMessage(msg => reassembler.feed(msg));
    channel.onClose(() => {
      if (channel !== next) return;
      channel = null;
      queue = null;
      stats.disconnects++;
      // Never replay: pending injects/consents settle now; the
      // registry keeps absolute expiries for the reconnect
      // handshake intersection.
      settleAll(new Error('host relay channel closed'));
    });
    // Handshake: identify device + pinned key + live registry.
    const hello = { kind: 'relay-hello', id: randomUUID(), epoch,
      leaDeviceId, pinnedHostKey, grants: liveRegistry() };
    for (const msg of encodeFrame(hello)) queue.enqueue('consent', msg);
    return epoch;
  }

  function sendFrame(frame, lane) {
    const msgs = encodeFrame(frame);
    if (!msgs) return false;
    for (const msg of msgs) {
      if (!queue.enqueue(lane, msg)) return false;
    }
    return true;
  }

  // transport.request(frame) -- round10 host-injector contract.
  async function request(frame) {
    if (!frame || typeof frame.id !== 'string') {
      throw new Error('host frame needs id');
    }
    if (frame.kind === 'consent') {
      const c = frame.challenge || {};
      if (c.hostKey !== pinnedHostKey || !SCOPES.has(c.scope)) {
        stats.refusedHostKey++;
        return { kind: 'error', id: frame.id,
                 code: 'HOST_KEY_MISMATCH' };
      }
    } else if (frame.kind === 'inject') {
      const scope = scopeForAction(frame.action);
      const key = frame.binding &&
        bindingKey(frame.binding) + '|' + scope;
      const expiresAt = key ? registry.get(key) : null;
      if (!expiresAt || expiresAt <= now()) {
        if (key) registry.delete(key);
        stats.refusedNoGrant++;
        return { kind: 'receipt', id: frame.id, applied: false,
                 editable: false, text: null,
                 code: 'HOST_NO_LIVE_GRANT' };
      }
    } else {
      throw new Error('relay forwards consent/inject only');
    }
    if (!channel || !queue) throw new Error('host relay not connected');
    if (pending.size >= maxPending) {
      stats.backpressured++;
      if (frame.kind === 'inject') {
        return { kind: 'receipt', id: frame.id, applied: false,
                 editable: false, text: null,
                 code: 'HOST_RELAY_BACKPRESSURE' };
      }
      throw new Error('host relay backpressure');
    }
    if (pending.has(frame.id)) throw new Error('duplicate host frame id');
    const lane = frame.kind === 'consent' ? 'consent' : 'inject';
    return new Promise((resolve, reject) => {
      pending.set(frame.id, { resolve, reject, kind: frame.kind,
        challenge: frame.kind === 'consent' ? frame.challenge : null });
      if (!sendFrame(frame, lane)) {
        pending.delete(frame.id);
        stats.backpressured++;
        if (frame.kind === 'inject') {
          resolve({ kind: 'receipt', id: frame.id, applied: false,
                    editable: false, text: null,
                    code: 'HOST_RELAY_BACKPRESSURE' });
        } else reject(new Error('host relay backpressure'));
        return;
      }
      stats.forwarded++;
    });
  }

  return Object.freeze({
    request, attachChannel,
    connected: () => !!channel,
    registry: liveRegistry,
    stats: () => Object.freeze({ ...stats, pending: pending.size,
      epoch }),
    close() {
      if (channel) { const c = channel; channel = null; c.close(); }
      settleAll(new Error('host relay closed by owner'));
    },
  });
}

module.exports = { createHostFrameRelay, scopeForAction, GRANT_MS };
