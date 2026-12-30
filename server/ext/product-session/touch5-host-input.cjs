'use strict';
// Candidate host-side input adapter: the `hostInput` the broker calls.
// The actual OS injection (SendInput / clipboard / editable-focus probe on
// the controlled Windows host) is an injected `injector`; this module owns
// validation and honest receipts around it:
//
//   injector.apply(action, payload, binding)
//     -> { applied, editable, text }   (sync or Promise)
//     applied:  true only if the input really landed on the host;
//     editable: true only if the host probed an editable focus after the
//               action (drives the Android keyboard popup) -- required
//               boolean whenever applied is true, never guessed here;
//     text:     copy only, the host clipboard text (<= 64 KiB UTF-8).
//
// Fail-closed rules:
//  - no injector (or no apply function): available=false and every apply
//    returns applied=false / HOST_INJECTOR_MISSING. Nothing is faked.
//  - injector throws, times out, or returns an incomplete receipt
//    (e.g. applied=true without a boolean editable): applied=false.
//  - payload is re-validated host-side; the broker is not trusted blindly.
//  - releaseAll() lifts a held left button (revocation/disconnect path:
//    the client's leftUp may no longer be sendable after revocation).
const { validatePayload, validateReceiptBody } = require('./touch5-validate.cjs');

const fail = code => Object.freeze({ applied: false, editable: false, text: null, code });

function createHostInput({ injector, timeoutMs = 3500 } = {}) {
  const applyFn = typeof injector === 'function' ? injector
    : injector && typeof injector.apply === 'function' ? injector.apply.bind(injector) : null;
  let leftHeld = false;

  async function apply({ id, action, payload, binding } = {}) {
    if (!applyFn) return fail('HOST_INJECTOR_MISSING');
    const clean = validatePayload(action, payload);
    if (!clean) return fail('HOST_BAD_PAYLOAD');
    let result = null;
    try {
      result = await Promise.race([
        Promise.resolve().then(() => applyFn(action, clean, binding, id)),
        new Promise(resolve => { const t = setTimeout(() => resolve(null), timeoutMs); t.unref?.(); }),
      ]);
    } catch { result = null; }
    const body = validateReceiptBody(action, result);
    if (!body) return fail('HOST_RECEIPT_INCOMPLETE');
    if (body.applied && action === 'leftDown') leftHeld = true;
    if (body.applied && action === 'leftUp') leftHeld = false;
    return body;
  }

  async function releaseAll(binding) {
    if (!leftHeld) return false;
    leftHeld = false;
    if (!applyFn) return false;
    try {
      const body = validateReceiptBody('leftUp',
        await applyFn('leftUp', Object.freeze({}), binding));
      return !!body?.applied;
    } catch { return false; }
  }

  return Object.freeze({ available: !!applyFn, apply, releaseAll, get leftHeld() { return leftHeld; } });
}

module.exports = { createHostInput };
