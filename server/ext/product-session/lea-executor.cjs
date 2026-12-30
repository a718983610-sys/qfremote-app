'use strict';

// LEA true execution-point executor (round10 candidate, 2026-12-29,
// NOT deployed, NOT merged, switch default off at the mount layer).
//
// Wires the lea-routes execute/batches dispatch through, in order:
//   ownership pre-check (foreign device -> 403 NOT_OWNED, no quota,
//     never queued)
//   -> per-key FIFO (api-queue, account+lea key id)
//   -> authorize (desk.aiUseBound: user switch ITEM_OFF / quota /
//     key expiry; QUOTA/KEY_EXPIRED/KEY_STOPPED pause that key and
//     return the switch-key prompt, nothing executes)
//   -> dispatch (the original lea handler body, injected as a
//     callback so envelope/job/idempotency semantics are unchanged)
//   -> receipt re-check (only revocation / key replacement / device
//     change / user switch turned off hide the receipt)
//
// No-judgement ruling: health, freshness, membership expiry, host
// receipt presence and whitelist/blacklist are never read here and
// never refuse an operation or hide a receipt. job.signals may carry
// them; they are deliberately ignored. Login control never enters
// this queue and is never quota-gated (loginControl below).

const { createApiQueue } = require('./api-queue.cjs');
const { authorizeLoginControl } = require('./api-settings-wiring.cjs');

function createLeaExecutor(deps) {
  const d = deps || {};
  const desk = d.desk || null;

  const queue = createApiQueue({
    authorize(job) {
      // Re-verify ownership inside the FIFO: revocation / rebind while
      // queued must stop this command before quota is touched.
      if (typeof job.verifyOwnership === 'function') {
        const own = job.verifyOwnership();
        if (!own || own.ok !== true) {
          return {
            ok: false, code: (own && own.code) || 'NOT_OWNED',
            switchKey: !!(own && own.switchKey),
            httpStatus: (own && own.httpStatus) || 403,
            reason: (own && own.reason) || '这把密钥不属于这台设备。',
          };
        }
      }
      // Idempotent replay / already-running duplicate: the lea handler
      // returns the cached receipt or 409 without executing, so quota
      // must not be consumed again.
      if (typeof job.skipAuthorize === 'function' && job.skipAuthorize()) {
        return { ok: true, metered: false, duplicate: true, quotaUsed: null, quotaTotal: null, quotaRemaining: null };
      }
      if (!desk || typeof desk.aiUseBound !== 'function') {
        return { ok: true, metered: false, deviceMatch: 'no-desk', quotaUsed: 0, quotaTotal: null, quotaRemaining: null };
      }
      if (Array.isArray(job.commands) && job.commands.length > 1
        && typeof desk.peekBoundSwitch === 'function') {
        const peek = desk.peekBoundSwitch(job.account, job.deviceId, job.commands);
        if (!peek.ok) return peek;
      }
      return desk.aiUseBound(job.account, job.deviceId, job.cost, job.command);
    },
    async execute(job, auth) {
      const out = await job.dispatch(job, auth);
      const check = checkReceipt(job, auth);
      if (!check.visible) {
        return { receipt: null, receiptHidden: check.code, item: check.item || null, captured: null,
          holdUntil: out && out.holdUntil ? out.holdUntil : null };
      }
      return { receipt: out, captured: out,
        holdUntil: out && out.holdUntil ? out.holdUntil : null };
    },
    replaceKey(args) {
      if (!desk || typeof desk.replaceKey !== 'function') return { ok: false, code: 'UNAVAILABLE' };
      return desk.replaceKey(args.account, args.oldId, args.entitlement);
    },
  });

  // Receipt re-check: desk row captured at authorize time (revoked /
  // replaced / device changed / switch off) plus any caller-supplied
  // lea-side check. Signals are not consulted.
  function checkReceipt(job, auth) {
    if (desk && typeof desk.checkBoundReceipt === 'function' && auth && auth.deskId) {
      const commands = Array.isArray(job.commands) && job.commands.length ? job.commands : [job.command];
      for (const command of commands) {
        const c = desk.checkBoundReceipt(job.account, auth.deskId, auth.deviceId, command);
        if (!c.visible) return c;
      }
    }
    if (typeof job.recheckReceipt === 'function') {
      const c = job.recheckReceipt(job, auth);
      if (c && c.visible === false) return c;
    }
    return { visible: true };
  }

  return {
    queue,
    // job: {account, keyId, deviceId, command, cost, signals?,
    //       verifyOwnership(), skipAuthorize(), dispatch(job,auth),
    //       recheckReceipt?(job,auth)}
    enqueue(job) {
      const j = job || {};
      if (typeof j.dispatch !== 'function') {
        return Promise.resolve({ ok: false, code: 'EXECUTOR_NOT_WIRED', executed: false, switchKey: false });
      }
      // Ownership pre-check before queueing: foreign device consumes
      // no quota and does not occupy the FIFO.
      if (typeof j.verifyOwnership === 'function') {
        const own = j.verifyOwnership();
        if (!own || own.ok !== true) {
          return Promise.resolve({
            ok: false, code: (own && own.code) || 'NOT_OWNED',
            httpStatus: (own && own.httpStatus) || 403,
            switchKey: !!(own && own.switchKey), executed: false,
            reason: (own && own.reason) || '这把密钥不属于这台设备。',
          });
        }
      }
      return queue.enqueue(Object.assign({}, j, { id: j.keyId }));
    },
    // For lea-routes inner receipt boundary (before success is cached):
    // same narrow check, callable mid-dispatch.
    checkReceipt,
    isPaused(account, keyId) { return queue.isPaused(keyId, account); },
    // Purchase of a new desk key completed: migrate settings+device,
    // quota/Pro on the new key, manual regenerated, old desk key dead
    // at once; clear the lea-key FIFO pause so the AI reconnecting
    // with the new key+manual can execute again.
    switchKey(args) {
      const a = args || {};
      const r = queue.switchKey({ account: a.account, oldId: a.oldDeskId, entitlement: a.entitlement });
      if (r && r.ok === true && a.keyId) queue.clearPause(a.account, a.keyId);
      return r;
    },
    // Logged-in user's own control: never queued, never quota/health/
    // freshness/expiry/receipt/list gated; only session ownership.
    loginControl(input) { return authorizeLoginControl(input || {}); },
  };
}

module.exports = { createLeaExecutor };
