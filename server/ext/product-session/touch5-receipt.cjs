'use strict';
// Candidate for server/ext/product-session/touch5-receipt.cjs (missing today;
// server.js L2334 requires createReceiptMatcher from it).
//
// server.js call shape:
//   const pending = createReceiptMatcher(
//     { account, device, session, revision, action, id, deadline },
//     { permits, isTrusted });
//   consume = receipt => pending(receipt, nowMs);
//
// Semantics defined here (no prior implementation existed to match):
//  - single use: the first consume attempt burns the matcher, pass or fail,
//    so receipts cannot be probed/replayed against it;
//  - receipt must echo account/device/session/revision/action/id exactly,
//    applied === true, editable boolean, text copy-only <= 64 KiB UTF-8;
//  - nowMs must be before deadline (server.js sets begin + 4000 ms);
//  - policy.permits(permission, frozenBinding) === true re-checked at
//    consume time (revocation between begin and finish fails closed);
//  - policy.isTrusted(receipt) === true: the composition's proof that this
//    receipt really came from the authenticated host channel, not a client.
// Returns the frozen normalized receipt, or null. Never throws.
const { UUID_RE, permissionFor, isPlainObject, exactKeys, validateReceiptBody } =
  require('./touch5-validate.cjs');

const BINDING_FIELDS = ['account', 'device', 'session', 'revision'];
const RECEIPT_KEYS = [...BINDING_FIELDS, 'action', 'id', 'applied', 'editable', 'text'];

function createReceiptMatcher(expected, policy) {
  const dead = () => null;
  if (!isPlainObject(expected) || !isPlainObject(policy) ||
      typeof policy.permits !== 'function' || typeof policy.isTrusted !== 'function') return dead;
  const permission = permissionFor(expected.action);
  if (!permission || typeof expected.id !== 'string' || !UUID_RE.test(expected.id) ||
      !Number.isSafeInteger(expected.deadline) ||
      !BINDING_FIELDS.every(k => typeof expected[k] === 'string' &&
        expected[k].length > 0 && expected[k].length <= 256)) return dead;
  const binding = Object.freeze(Object.fromEntries(BINDING_FIELDS.map(k => [k, expected[k]])));
  let used = false;
  return function consume(receipt, nowMs) {
    if (used) return null;
    used = true;
    try {
      if (!Number.isSafeInteger(nowMs) || nowMs >= expected.deadline) return null;
      if (!isPlainObject(receipt) || !exactKeys(receipt,
          [...BINDING_FIELDS, 'action', 'id', 'applied', 'editable'], ['text'])) return null;
      if (!BINDING_FIELDS.every(k => receipt[k] === binding[k]) ||
          receipt.action !== expected.action || receipt.id !== expected.id) return null;
      const body = validateReceiptBody(expected.action, receipt);
      if (!body || body.applied !== true) return null;
      if (policy.permits(permission, binding) !== true) return null;
      if (policy.isTrusted(receipt) !== true) return null;
      return Object.freeze({ ...binding, action: expected.action, id: expected.id, ...body });
    } catch {
      return null;
    }
  };
}

module.exports = { createReceiptMatcher };
