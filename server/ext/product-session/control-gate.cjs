'use strict';

// Product path for keyboard, mouse, snapshot, and connect.
// The only refusal is: this session does not belong to the logged-in account.
// Health, freshness, expiry, host receipt, whitelist, and blacklist are not read.
// license-core.js is not modified. lea-core admit() is not called.

const SITES = [
  { id: 'view-channel', file: 'server/webapp/entry-contract.js', change: 'expired no longer forces snapshot' },
  { id: 'permission-expiry', file: 'server/ext/permission-settings.js', change: 'ctx.expired no longer refuses input' },
  { id: 'tile-health', file: 'server/webapp/tile-plane.js', change: 'severe RTT no longer drops a tile' },
  { id: 'receipt', file: 'server/ext/product-session/host-receipt.cjs', change: 'decideControl does not read the receipt' },
  { id: 'whitelist', file: 'server/ext/lea/lea-core.js', change: 'admit no longer returns NOT_WHITELISTED; the key still has to belong to this login and this device' },
  { id: 'fast-lane', file: 'server/ext/product-session/fast-lane-gate.js', change: 'decideControl does not read the fast-lane ticket' },
  { id: 'keepalive-stale', file: 'server/ext/product-session/web-keepalive-policy.cjs', change: 'input queued before a drop is still not replayed; live control does not use that as a freshness deny' },
];

function norm(value) {
  return String(value || '').trim().toLowerCase();
}

function decideControl(input) {
  input = input || {};
  const account = norm(input.account);
  const sessionAccount = norm(input.sessionAccount == null ? input.account : input.sessionAccount);
  if (!input.loggedIn || !account) return { ok: false, code: 'LOGIN', refusedBy: 'session' };
  if (!sessionAccount || sessionAccount !== account) return { ok: false, code: 'FOREIGN', refusedBy: 'session' };
  if (input.owned === false && input.shared !== true) return { ok: false, code: 'UNBOUND', refusedBy: 'session' };
  return {
    ok: true,
    code: 'OWNED',
    account,
    op: input.op || 'connect',
    ignored: ['health', 'freshness', 'expired', 'receipt', 'whitelist', 'blacklist'],
  };
}

module.exports = { SITES, decideControl };
