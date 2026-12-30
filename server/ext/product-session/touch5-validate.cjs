'use strict';
// Shared touch action/payload validation. Mirrors the Dart client contract in
// qf_native_touch5.dart + product_native_page.dart (round5 wiring contract).
// Deployment: copy beside touch5-session.cjs in server/ext/product-session/;
// the host candidate requires it by relative path in this candidate tree.
const ACTIONS = Object.freeze([
  'tap', 'key', 'copy', 'paste', 'doubleTap', 'right', 'scroll',
  'move', 'click', 'doubleClick', 'rightClick', 'leftDown', 'leftUp',
]);
const ACTION_SET = new Set(ACTIONS);
const SCOPES = Object.freeze(['input', 'clipboard:read-host', 'clipboard:write-host']);
const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_TEXT_BYTES = 65536;

function permissionFor(action) {
  if (action === 'copy') return 'clipboard:read-host';
  if (action === 'paste') return 'clipboard:write-host';
  return ACTION_SET.has(action) ? 'input' : null;
}
function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}
function exactKeys(obj, required, optional = []) {
  const keys = Object.keys(obj);
  return required.every(k => Object.hasOwn(obj, k)) &&
    keys.every(k => required.includes(k) || optional.includes(k));
}
const finite = v => typeof v === 'number' && Number.isFinite(v);
const unit = v => finite(v) && v >= 0 && v <= 1;
const clampStep = v => finite(v) && Math.abs(v) <= 1200;
function textOk(v, { allowEmpty = false } = {}) {
  return typeof v === 'string' && (allowEmpty || v.length > 0) &&
    Buffer.byteLength(v, 'utf8') <= MAX_TEXT_BYTES;
}

// Returns a frozen normalized payload, or null. Extra keys are rejected so a
// client cannot smuggle fields the host injector never agreed to interpret.
function validatePayload(action, payload) {
  if (!ACTION_SET.has(action) || !isPlainObject(payload)) return null;
  switch (action) {
    case 'tap': case 'doubleTap': case 'right':
      return exactKeys(payload, ['x', 'y']) && unit(payload.x) && unit(payload.y)
        ? Object.freeze({ x: payload.x, y: payload.y }) : null;
    case 'scroll': {
      if (!exactKeys(payload, ['x', 'y', 'delta'], ['axis']) ||
          !unit(payload.x) || !unit(payload.y) ||
          !clampStep(payload.delta) || payload.delta === 0 ||
          (payload.axis !== undefined && payload.axis !== 'x' && payload.axis !== 'y')) return null;
      const out = { x: payload.x, y: payload.y, delta: payload.delta };
      if (payload.axis !== undefined) out.axis = payload.axis;
      return Object.freeze(out);
    }
    case 'key': case 'paste':
      return exactKeys(payload, ['text']) && textOk(payload.text)
        ? Object.freeze({ text: payload.text }) : null;
    case 'move':
      return exactKeys(payload, ['dx', 'dy']) && clampStep(payload.dx) &&
          clampStep(payload.dy) && (payload.dx !== 0 || payload.dy !== 0)
        ? Object.freeze({ dx: payload.dx, dy: payload.dy }) : null;
    default: // copy/click/doubleClick/rightClick/leftDown/leftUp
      return exactKeys(payload, []) ? Object.freeze({}) : null;
  }
}

// Host/broker receipt body: applied/editable must be real booleans reported by
// the injector; text is copy-only and size-bounded. Anything else -> null.
function validateReceiptBody(action, body) {
  if (!ACTION_SET.has(action) || !isPlainObject(body)) return null;
  if (typeof body.applied !== 'boolean' || typeof body.editable !== 'boolean') return null;
  const text = body.text === undefined ? null : body.text;
  if (action === 'copy') {
    if (body.applied && !textOk(text, { allowEmpty: true })) return null;
    if (!body.applied && text !== null) return null;
  } else if (text !== null) return null;
  return Object.freeze({ applied: body.applied, editable: body.editable, text });
}

module.exports = {
  ACTIONS, SCOPES, UUID_RE, MAX_TEXT_BYTES,
  permissionFor, isPlainObject, exactKeys, textOk,
  validatePayload, validateReceiptBody,
};
