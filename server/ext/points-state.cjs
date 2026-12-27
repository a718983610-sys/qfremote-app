'use strict';
// D02d: points ledger is authoritative balance/spend history, not a cache.
// Keep the user map required; per-user record validation remains in
// pointsSnapshot so a malformed outstanding redemption is never zero-filled.
function emptyPointsState() { return { users: {} }; }
function normalizePointsState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !value.users || typeof value.users !== 'object' || Array.isArray(value.users)) {
    throw new Error('points state requires users object');
  }
  return value;
}
module.exports = { emptyPointsState, normalizePointsState };
