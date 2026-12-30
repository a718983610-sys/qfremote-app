'use strict';

// Production wiring for API settings (candidate, 2026-12-28).
// One key carries account + device + permission switches + Pro + quota +
// manual. Switches default all-on, user-editable, effective immediately.
// Quota/Pro are entitlement: server-supplied at generate/replace time from
// the purchased key, never from a user request body. Expired or
// quota-exhausted keys stop AI use and prompt a key switch; they never
// refuse a logged-in user's own keyboard/mouse/snapshot/connect.

const { decideControl } = require('./control-gate.cjs');

// Strip entitlement fields from a user settings body before it reaches
// the desk. Only master/items/openAll are user settings.
function sanitizeSettingsBody(body) {
  const b = body && typeof body === 'object' ? body : {};
  const out = {};
  if (b.openAll === true) out.openAll = true;
  if (typeof b.master === 'boolean') out.master = b.master;
  if (b.items && typeof b.items === 'object') out.items = b.items;
  return out;
}

// Adapter: license-core proState (frozen, read-only) -> desk entitlement.
// quotaTotal must come from the purchased key's quota record; license-core
// has no AI quota field today, so the caller passes purchasedQuota (null =
// no cap) until the purchase side records one. Never invent a quota here.
function entitlementFromLicense(proState, purchasedQuota) {
  return {
    quotaTotal: purchasedQuota === undefined ? null : purchasedQuota,
    pro: { active: !!(proState && proState.proActive === true) },
  };
}

// Single entry for an AI command on a key: verifies the secret, enforces
// the key-bound item switch, consumes quota, and returns switchKey=true
// with QUOTA / KEY_EXPIRED / KEY_STOPPED when the AI must close the old
// key and reconnect with a new key + new manual.
function authorizeAiCommand(desk, { account, id, secret, command, cost } = {}) {
  if (!desk || typeof desk.aiUse !== 'function') {
    return { ok: false, code: 'UNAVAILABLE', switchKey: false };
  }
  return desk.aiUse(account, id, secret, cost, command);
}

// The logged-in user's own control path. Quota/expiry/health/receipt/
// lists are deliberately not inputs: only session ownership refuses.
function authorizeLoginControl(input) {
  return decideControl(input || {});
}

module.exports = {
  sanitizeSettingsBody,
  entitlementFromLicense,
  authorizeAiCommand,
  authorizeLoginControl,
};
