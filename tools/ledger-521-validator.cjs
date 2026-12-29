'use strict';

// Candidate-only validator/importer for a future authentic 521 per-item ledger.
// Rules (RULINGS.md):
// - Never fabricate IDs or rows when the authentic source file is absent.
// - Never close items (no write-off / 不销账): every imported entry is tagged
//   candidate-only and rejected if it attempts to mark items closed/accepted.
// - Never mutate the frozen rollup baseline counts (31 / 54 / 217).

const fs = require('node:fs');

const FROZEN_ROLLUP = Object.freeze({ total: 521, c1: 31, c2: 54, c3: 217 });
const FORBIDDEN_STATUSES = new Set(['closed', 'accepted', 'written-off', '销账', '正式通过']);
const ALLOWED_CANDIDATE_STATUSES = new Set(['open', 'candidate', 'blocked', 'out-of-scope', 'unverified']);

function validateEntry(entry, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { ok: false, code: 'BAD_ROW', index };
  }
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const title = typeof entry.title === 'string' ? entry.title.trim() : '';
  const status = typeof entry.status === 'string' ? entry.status.trim().toLowerCase() : '';
  if (!id || !title) return { ok: false, code: 'MISSING_FIELDS', index };
  if (FORBIDDEN_STATUSES.has(status)) return { ok: false, code: 'CLOSURE_FORBIDDEN', index, id };
  if (!ALLOWED_CANDIDATE_STATUSES.has(status)) return { ok: false, code: 'BAD_STATUS', index, id };
  if (entry.closed === true || entry.writeOff === true || entry.accepted === true) return { ok: false, code: 'CLOSURE_FORBIDDEN', index, id };
  return {
    ok: true,
    row: {
      id,
      title,
      status,
      candidateOnly: true,
      closed: false,
      evidence: Array.isArray(entry.evidence) ? entry.evidence.filter((e) => typeof e === 'string' && e.trim()) : [],
    },
  };
}

function validateLedgerPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, code: 'LEDGER_SOURCE_MISSING', rollup: FROZEN_ROLLUP };
  }
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    return { ok: false, code: 'LEDGER_SOURCE_MISSING', rollup: FROZEN_ROLLUP };
  }
  if (payload.closedCount != null && payload.closedCount !== 0) return { ok: false, code: 'CLOSURE_FORBIDDEN', rollup: FROZEN_ROLLUP };
  if (Object.prototype.hasOwnProperty.call(payload, 'rollup')) {
    const r = payload.rollup;
    if (!r || typeof r !== 'object' || Array.isArray(r) || r.total !== FROZEN_ROLLUP.total || r.c1 !== FROZEN_ROLLUP.c1 || r.c2 !== FROZEN_ROLLUP.c2 || r.c3 !== FROZEN_ROLLUP.c3) {
      return { ok: false, code: 'ROLLUP_MUTATION_FORBIDDEN', rollup: FROZEN_ROLLUP };
    }
  }
  const seen = new Set();
  const normalized = [];
  for (let i = 0; i < payload.items.length; i++) {
    const v = validateEntry(payload.items[i], i);
    if (!v.ok) return Object.assign({ rollup: FROZEN_ROLLUP }, v);
    if (seen.has(v.row.id)) return { ok: false, code: 'DUPLICATE_ID', id: v.row.id, index: i, rollup: FROZEN_ROLLUP };
    seen.add(v.row.id);
    normalized.push(v.row);
  }
  return {
    ok: true,
    code: 'CANDIDATE_IMPORTED',
    candidateOnly: true,
    closedCount: 0,
    count: normalized.length,
    rollup: FROZEN_ROLLUP,
    items: normalized,
  };
}

function loadAndValidateLedgerFile(filePath) {
  if (!filePath || typeof filePath !== 'string' || !fs.existsSync(filePath)) {
    return { ok: false, code: 'LEDGER_SOURCE_MISSING', rollup: FROZEN_ROLLUP };
  }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (e) { return { ok: false, code: 'LEDGER_PARSE_ERROR', rollup: FROZEN_ROLLUP }; }
  return validateLedgerPayload(parsed);
}

module.exports = {
  FROZEN_ROLLUP,
  validateEntry,
  validateLedgerPayload,
  loadAndValidateLedgerFile,
};
