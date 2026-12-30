'use strict';
// Host injector interface implementation (round10): the host-side pieces
// round6/7 left as injected shells -- consent prompt/sign, input
// injection, receipts -- implemented over one correlated host channel.
//
// The channel is a request/response transport to the host agent running
// on the controlled machine:
//   transport.request(frame) -> Promise<frame>
//   {kind:'consent', id, challenge:{account,device,session,revision,
//     hostKey,scope,nonce,expiresAt}}
//     -> {kind:'consent-decision', id, decision, signature}
//        (host shows the prompt; one tap signs hostDecisionBytes with
//         the host P-256 key; owner.accept verifies -- this module
//         neither asks the user itself nor signs)
//   {kind:'inject', id, action, payload, binding}
//     -> {kind:'receipt', id, applied, editable, text}
//
// Receipts are observation, never a判定门槛 (ruling: 回执不作判定门槛
// 拒操作): whether an operation may run is decided only by host consent
// + upstreamPermits in touch-session-authority, before dispatch. A
// missing/late/invalid receipt therefore does NOT refuse, revoke or
// throttle anything: that one op honestly reports applied=false with
// code HOST_RECEIPT_UNCONFIRMED (nothing is fabricated), the session
// stays usable, and the next op is dispatched normally. Late and
// duplicate receipts are recorded for the observer and ignored.
//
// createSocketHostTransport is the concrete channel: newline-delimited
// JSON over a Unix socket to the host agent, size-capped, correlated by
// id, fail-closed when the socket is absent or drops (pending requests
// reject; the injector turns that into unconfirmed, never applied).
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { createHostConsentDriver } = require('./host-consent-prompt.cjs');
const { validatePayload, validateReceiptBody, UUID_RE } =
  require('./touch5-validate.cjs');

const CHOICES = new Set(['allow', 'deny', 'revoke']);
const MAX_FRAME_BYTES = 262144; // 64 KiB clipboard text + envelope

function createHostInjector({ transport, timeoutMs = 3500, onReceipt } = {}) {
  const ready = !!transport && typeof transport.request === 'function' &&
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0;
  const stats = { dispatched: 0, confirmed: 0, unconfirmed: 0, late: 0 };
  // Receipt provenance for the server.js receipt matcher isTrusted port:
  // id -> confirmed body, single-use, short-lived. This attests only
  // "this body really came back over the host channel for this id"; it
  // adds no permission judgement of its own.
  const confirmed = new Map();
  const CONFIRMED_TTL_MS = 30000;

  function note(kind, detail) {
    if (typeof onReceipt === 'function') {
      try { onReceipt(Object.freeze({ kind, ...detail })); } catch { /* observer */ }
    }
  }

  function remember(id, body) {
    const t = Date.now();
    for (const [k, v] of confirmed) if (v.until <= t) confirmed.delete(k);
    if (confirmed.size >= 512) return;
    confirmed.set(id, { body, until: t + CONFIRMED_TTL_MS });
  }

  // injector.apply(action, payload, binding, id?) -- the shape
  // touch5-host-input.cjs calls. Returns a receipt body; never throws.
  async function apply(action, payload, binding, id) {
    const clean = validatePayload(action, payload);
    if (!ready || !clean || !binding || typeof binding !== 'object') {
      return Object.freeze({ applied: false, editable: false, text: null,
        code: ready ? 'HOST_BAD_PAYLOAD' : 'HOST_INJECTOR_MISSING' });
    }
    const frameId = typeof id === 'string' && UUID_RE.test(id) ? id : randomUUID();
    stats.dispatched++;
    let settled = false;
    const answer = Promise.resolve()
      .then(() => transport.request(Object.freeze({
        kind: 'inject', id: frameId, action, payload: clean,
        binding: Object.freeze({
          account: binding.account, device: binding.device,
          session: binding.session, revision: binding.revision,
        }),
      })));
    // Late receipt after timeout: record and ignore; it must not
    // resurrect the op, block the session, or count as a refusal.
    answer.then(frame => {
      if (!settled) return;
      stats.late++;
      note('late-receipt', { id: frameId, action,
        applied: frame && frame.applied === true });
    }, () => { if (settled) note('late-error', { id: frameId, action }); });
    let frame = null;
    try {
      frame = await Promise.race([
        answer,
        new Promise(resolve => {
          const t = setTimeout(() => resolve(null), timeoutMs);
          t.unref?.();
        }),
      ]);
    } catch { frame = null; }
    settled = true;
    const body = frame && frame.kind === 'receipt' && frame.id === frameId
      ? validateReceiptBody(action, frame) : null;
    if (!body) {
      stats.unconfirmed++;
      note('unconfirmed', { id: frameId, action });
      return Object.freeze({ applied: false, editable: false, text: null,
        code: 'HOST_RECEIPT_UNCONFIRMED' });
    }
    stats.confirmed++;
    remember(frameId, body);
    note('confirmed', { id: frameId, action, applied: body.applied });
    return body;
  }

  // consentDriverFor(owner, binding): one host roundtrip per scope --
  // the host prompt returns the user's decision and its P-256 signature
  // together; the round6 driver shape (prompt then sign) is preserved,
  // sign() only hands back the signature the host already produced for
  // that exact challenge+decision.
  function consentDriverFor(owner, binding) {
    const answers = new Map(); // nonce -> {decision, signature}
    return createHostConsentDriver({
      owner,
      async prompt(challenge) {
        if (!ready) return null;
        let frame = null;
        try {
          frame = await Promise.race([
            Promise.resolve().then(() => transport.request(Object.freeze({
              kind: 'consent', id: randomUUID(),
              challenge: Object.freeze({ ...challenge }),
            }))),
            new Promise(resolve => {
              // Challenge itself expires in 15 s (host-control-consent);
              // stop waiting just inside that so accept() never sees a
              // stale signature presented as fresh.
              const wait = Math.max(1,
                Math.min(14000, challenge.expiresAt - Date.now()));
              const t = setTimeout(() => resolve(null), wait);
              t.unref?.();
            }),
          ]);
        } catch { frame = null; }
        if (!frame || frame.kind !== 'consent-decision' ||
            !CHOICES.has(frame.decision) ||
            typeof frame.signature !== 'string' ||
            !/^[A-Za-z0-9_-]{86}$/.test(frame.signature)) return null;
        answers.set(challenge.nonce,
          { decision: frame.decision, signature: frame.signature });
        return frame.decision;
      },
      async sign(challenge, decision) {
        const answer = answers.get(challenge.nonce);
        answers.delete(challenge.nonce);
        return answer && answer.decision === decision
          ? answer.signature : null;
      },
    });
  }

  // isTrusted(receipt) for touch5-receipt matcher: exact body match
  // against a confirmed host receipt, burned on first use.
  function trustReceipt(receipt) {
    if (!receipt || typeof receipt !== 'object' ||
        typeof receipt.id !== 'string') return false;
    const row = confirmed.get(receipt.id);
    if (!row) return false;
    confirmed.delete(receipt.id);
    if (row.until <= Date.now()) return false;
    const body = validateReceiptBody(receipt.action, receipt);
    return !!body && body.applied === row.body.applied &&
      body.editable === row.body.editable && body.text === row.body.text;
  }

  return Object.freeze({
    available: ready, apply, consentDriverFor, trustReceipt,
    stats: () => Object.freeze({ ...stats }),
  });
}

// NDJSON-over-Unix-socket transport to the host agent. Lazy connect,
// correlated by frame id, hard frame cap; any socket failure rejects
// pending requests and the next request retries the connect (the host
// agent may restart). No queueing while disconnected: fail closed fast.
function createSocketHostTransport({ socketPath, maxFrameBytes = MAX_FRAME_BYTES } = {}) {
  if (typeof socketPath !== 'string' || !socketPath.startsWith('/') ||
      !Number.isSafeInteger(maxFrameBytes) || maxFrameBytes <= 0) return null;
  let socket = null;
  let connecting = null;
  let buffer = Buffer.alloc(0);
  const pending = new Map(); // id -> {resolve, reject}
  const stats = { frames: 0, duplicates: 0, oversized: 0, reconnects: 0 };

  function drop(err) {
    const rows = [...pending.values()];
    pending.clear();
    buffer = Buffer.alloc(0);
    if (socket) { try { socket.destroy(); } catch { /* gone */ } socket = null; }
    for (const row of rows) row.reject(err || new Error('host channel closed'));
  }

  function onData(chunk) {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > maxFrameBytes * 2) {
      stats.oversized++;
      drop(new Error('host frame too large'));
      return;
    }
    let nl;
    while ((nl = buffer.indexOf(0x0a)) >= 0) {
      const line = buffer.subarray(0, nl);
      buffer = buffer.subarray(nl + 1);
      if (line.length === 0) continue;
      if (line.length > maxFrameBytes) { stats.oversized++; continue; }
      let frame;
      try { frame = JSON.parse(line.toString('utf8')); } catch { continue; }
      if (!frame || typeof frame !== 'object' ||
          typeof frame.id !== 'string') continue;
      const row = pending.get(frame.id);
      if (!row) { stats.duplicates++; continue; }
      pending.delete(frame.id);
      stats.frames++;
      row.resolve(frame);
    }
  }

  function connect() {
    if (socket && !socket.destroyed) return Promise.resolve(socket);
    if (connecting) return connecting;
    connecting = new Promise((resolve, reject) => {
      const s = net.createConnection(socketPath);
      const fail = err => { connecting = null; reject(err); };
      s.once('error', fail);
      s.once('connect', () => {
        s.off('error', fail);
        socket = s;
        connecting = null;
        stats.reconnects++;
        s.on('data', onData);
        s.on('error', err => drop(err));
        s.on('close', () => { if (socket === s) drop(); });
        resolve(s);
      });
    });
    return connecting;
  }

  async function request(frame) {
    if (!frame || typeof frame.id !== 'string') {
      throw new Error('host frame needs id');
    }
    const line = Buffer.from(JSON.stringify(frame) + '\n', 'utf8');
    if (line.length > maxFrameBytes) throw new Error('host frame too large');
    const s = await connect();
    return new Promise((resolve, reject) => {
      if (pending.has(frame.id)) {
        reject(new Error('duplicate host frame id'));
        return;
      }
      pending.set(frame.id, { resolve, reject });
      s.write(line, err => {
        if (err && pending.delete(frame.id)) reject(err);
      });
    });
  }

  return Object.freeze({
    request,
    close() { drop(new Error('host channel closed by owner')); },
    stats: () => Object.freeze({ ...stats, pending: pending.size }),
  });
}

module.exports = { createHostInjector, createSocketHostTransport, MAX_FRAME_BYTES };
