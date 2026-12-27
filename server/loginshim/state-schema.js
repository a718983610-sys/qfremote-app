'use strict';
// D02c: schemas for the login shim's two authoritative local tables.
function plain(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
function emptyFreezeState() { return { accounts: {} }; }
function normalizeFreezeState(value) {
  if (!plain(value) || !plain(value.accounts)) throw new Error('freeze state requires accounts object');
  return Object.assign({}, value, { accounts: value.accounts });
}
function emptyAppealsState() { return { appeals: [] }; }
function normalizeAppealsState(value) {
  if (!plain(value) || !Array.isArray(value.appeals)) throw new Error('appeals state requires appeals array');
  // Old releases wrote occasional null rows; keep that explicit compatibility,
  // while rejecting a missing/wrong top-level table instead of resetting it.
  return Object.assign({}, value, { appeals: value.appeals.filter((a) => plain(a)) });
}
module.exports = { emptyFreezeState, normalizeFreezeState, emptyAppealsState, normalizeAppealsState };
