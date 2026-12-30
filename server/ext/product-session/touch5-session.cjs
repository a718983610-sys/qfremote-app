'use strict';
// Candidate for server/ext/product-session/touch5-session.cjs (missing today;
// server.js L2350 requires createTouchSessionBroker from it).
//
// server.js call shape:
//   const gate = requireHostControl(sessionAuthority, hostOwnerFor, onRetire);
//   const create = gate && createTouchSessionBroker({ authority: gate.authority, host: hostInput });
//   port = create(handle); // server wraps port.watchRevocation via gate.watch
//
// authority: { current(handle) -> binding|null,
//              permits(handle, scope, expectedBinding) -> boolean }
//   binding = { account, device, session, revision, hostKey } (strings,
//   as produced for host-control-consent.cjs).
// host (hostInput): { apply({ id, action, payload, binding }) ->
//                     { applied, editable, text } | Promise<...> }
//   The real injector is candidate/host/touch5-host-input.cjs. A missing or
//   malformed host makes the factory return null (fail-closed: server.js
//   then exposes no createTouchSession at all).
//
// Port: { binding, permits(scope), begin(action), finish(id, action, payload),
//         status(), close() }  -- begin/finish mirror the Dart QfrTouchPort
// two-phase contract: begin mints a single-use UUID, finish consumes it
// within ttlMs (default 4000, matching the client gate), re-checks authority
// + consent, validates the payload, and returns the host's true receipt.
// finish never fabricates applied=true: host failure yields applied=false.
const { randomUUID } = require('node:crypto');
const { SCOPES, permissionFor, validatePayload, validateReceiptBody } =
  require('./touch5-validate.cjs');

const BINDING_FIELDS = ['account', 'device', 'session', 'revision', 'hostKey'];
const sameBinding = (a, b) => !!a && !!b && BINDING_FIELDS.every(k => a[k] === b[k]);
const validBinding = b => !!b && typeof b === 'object' &&
  BINDING_FIELDS.every(k => typeof b[k] === 'string' && b[k].length > 0 && b[k].length <= 256) &&
  /^[a-f0-9]{64}$/.test(b.hostKey);

function createTouchSessionBroker({ authority, host, now = Date.now, ttlMs = 4000, maxPending = 8 } = {}) {
  if (!authority || typeof authority.current !== 'function' ||
      typeof authority.permits !== 'function' ||
      !host || typeof host.apply !== 'function' ||
      typeof now !== 'function' || !(ttlMs > 0) || !(maxPending >= 1)) return null;

  return function create(handle) {
    if (!handle || typeof handle !== 'object') return null;
    let binding;
    try { binding = authority.current(handle); } catch { return null; }
    if (!validBinding(binding)) return null;
    binding = Object.freeze(Object.fromEntries(BINDING_FIELDS.map(k => [k, binding[k]])));
    const publicBinding = Object.freeze({
      account: binding.account, device: binding.device,
      session: binding.session, revision: binding.revision,
    });
    const pending = new Map();
    let closed = false;
    let leftHeld = false;

    const live = () => {
      if (closed) return false;
      try { return sameBinding(authority.current(handle), binding); } catch { return false; }
    };
    const permits = scope => SCOPES.includes(scope) && live() &&
      (() => { try { return authority.permits(handle, scope, binding) === true; } catch { return false; } })();

    async function releaseLeft(reason) {
      if (!leftHeld) return;
      leftHeld = false;
      try {
        await host.apply({ id: randomUUID(), action: 'leftUp', payload: Object.freeze({}),
          binding: publicBinding, reason });
      } catch { /* best effort: revocation path must not throw */ }
    }

    const port = {
      binding: publicBinding,
      permits,
      begin(action) {
        const permission = permissionFor(action);
        if (!permission || !permits(permission)) return null;
        for (const [id, row] of pending) if (now() >= row.deadline) pending.delete(id);
        if (pending.size >= maxPending) return null;
        const id = randomUUID();
        pending.set(id, { action, deadline: now() + ttlMs });
        return id;
      },
      async finish(id, action, payload) {
        const row = pending.get(id);
        pending.delete(id); // single use, whatever happens next
        const fail = Object.freeze({ ...publicBinding, id: typeof id === 'string' ? id : '',
          action: typeof action === 'string' ? action : '', applied: false, editable: false, text: null });
        if (!row || row.action !== action || now() >= row.deadline) return fail;
        const permission = permissionFor(action);
        const clean = validatePayload(action, payload);
        if (!permission || !clean || !permits(permission)) {
          if (!live()) await releaseLeft('authority-lost');
          return fail;
        }
        let body = null;
        try {
          const remaining = Math.max(1, row.deadline - now());
          const result = await Promise.race([
            Promise.resolve().then(() => host.apply(
              { id, action, payload: clean, binding: publicBinding })),
            new Promise(resolve => { const t = setTimeout(() => resolve(null), remaining); t.unref?.(); }),
          ]);
          body = validateReceiptBody(action, result);
        } catch { body = null; }
        if (!body) return fail;
        if (body.applied && action === 'leftDown') leftHeld = true;
        if (body.applied && action === 'leftUp') leftHeld = false;
        return Object.freeze({ ...publicBinding, id, action, ...body });
      },
      status() {
        const revoked = !live();
        if (revoked && leftHeld) void releaseLeft('revoked');
        return Object.freeze({
          revoked,
          permits: Object.freeze(revoked ? [] : SCOPES.filter(s => permits(s))),
          binding: publicBinding,
        });
      },
      async close() {
        if (closed) return;
        closed = true;
        pending.clear();
        await releaseLeft('close');
      },
    };
    return Object.freeze(port);
  };
}

module.exports = { createTouchSessionBroker };
