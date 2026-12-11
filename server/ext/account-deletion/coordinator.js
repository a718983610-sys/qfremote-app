'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const DAY = 86400000;
const STEPS = ['protect', 'revoke', 'settle', 'unlink', 'purge', 'reconcile'];
function createDeletionCoordinator({ dir, owner, authority, now = Date.now }) {
  if (!dir || !owner) throw new Error('deletion configuration required');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'operations.json');
  const busy = new Set();
  function fail(code) { throw Object.assign(new Error(code), { code }); }
  function load() {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!s.plans || !s.operations) fail('JOURNAL_INVALID');
      return s;
    } catch (e) { if (e.code === 'ENOENT') return { plans: {}, operations: {} }; throw e; }
  }
  function save(s) {
    const tmp = file + '.' + crypto.randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  function ownerOnly(actor) {
    if (!actor || actor.user !== owner || actor.role !== 'owner' || actor.source !== 'management-session' || actor.recentPasswordVerified !== true) fail('OWNER_ONLY');
  }
  function ready() {
    if (!authority || !['snapshot', ...STEPS, 'restore'].every(k => typeof authority[k] === 'function')) fail('AUTHORITY_MAPPING_UNAVAILABLE');
  }
  function digest(v) { return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex'); }
  async function snapshot(target) {
    ready();
    const s = await authority.snapshot(target);
    if (!s || !s.stableId || !s.username || s.protected !== false || !s.version || s.ready !== true) fail('PROTECTED_OR_UNVERIFIED_TARGET');
    return s;
  }
  async function preflight(actor, target) {
    ownerOnly(actor);
    const snap = await snapshot(target);
    if (snap.username === owner || snap.stableId === owner) fail('PROTECTED_TARGET');
    const s = load();
    const active = Object.values(s.operations).find(o => o.stableId === snap.stableId && !['CLOSED', 'CLOSED_WITH_RESTRICTED_RETENTION', 'CANCELED'].includes(o.state));
    if (active) return { operationId: active.id, state: active.state, already: true };
    const id = crypto.randomUUID();
    s.plans[id] = { id, operator: actor.user, stableId: snap.stableId, username: snap.username, digest: digest(snap), expiresAt: now() + 300000, impact: snap.impact };
    save(s);
    return { planId: id, username: snap.username, impact: snap.impact, expiresAt: s.plans[id].expiresAt };
  }
  async function confirm(actor, input) {
    ownerOnly(actor); ready();
    const s = load(); const p = s.plans[input.planId];
    if (!p || p.operator !== actor.user || now() >= p.expiresAt) fail('PLAN_EXPIRED');
    if (p.operationId) return { operationId: p.operationId, already: true };
    if (input.target !== p.stableId || input.confirmName !== p.username || !String(input.reason || '').trim() || !String(input.authorityBasis || '').trim()) fail('SECOND_CONFIRMATION_REQUIRED');
    const snap = await snapshot(p.stableId);
    if (digest(snap) !== p.digest) fail('PLAN_CHANGED');
    const latest = load(); const current = latest.plans[p.id];
    if (current.operationId) return { operationId: current.operationId, already: true };
    // Concurrent independently issued preflight plans must join the same operation.
    const existing = Object.values(latest.operations).find(o => o.stableId === p.stableId && o.state !== 'CANCELED');
    if (existing) { current.operationId = existing.id; save(latest); return { operationId: existing.id, already: true }; }
    const id = crypto.randomUUID();
    latest.operations[id] = { id, stableId: p.stableId, state: 'AUTHORIZATION_REVOCATION_PENDING', operator: actor.user, planId: p.id, reason: String(input.reason).slice(0, 500), authorityBasis: String(input.authorityBasis).slice(0, 500), createdAt: now(), recoveryUntil: input.immediatePersonalDeletion === true ? now() : now() + 7 * DAY, results: {}, irreversible: false };
    current.operationId = id; save(latest);
    // Protection is not reported successful until its authority confirms it.
    return execute(actor, id);
  }
  function checkedReceipt(step, r) {
    if (!r || r.ok !== true || typeof r.receiptId !== 'string' || !r.receiptId || !Number.isSafeInteger(r.count) || r.count < 0) fail('UNCONFIRMED_' + step);
    const kept = r.retained || [];
    if (!Array.isArray(kept) || kept.some(x => !x.category || !x.basis || !x.purpose || !x.access || !Number.isFinite(x.expiresAt) || x.expiresAt <= now())) fail('RETENTION_CONTRACT_REQUIRED');
    // Receipts contain a strict metadata projection, never adapter payloads/secrets.
    return { receiptId: r.receiptId, count: r.count, retained: kept.map(x => ({ category: x.category, basis: x.basis, purpose: x.purpose, access: x.access, expiresAt: x.expiresAt })), at: now() };
  }
  async function execute(actor, id) {
    ownerOnly(actor); ready();
    if (busy.has(id)) return { operationId: id, state: 'IN_PROGRESS' };
    busy.add(id);
    try {
      let s = load(); let o = s.operations[id];
      if (!o) fail('NOT_FOUND');
      if (['CLOSED', 'CLOSED_WITH_RESTRICTED_RETENTION', 'CANCELED'].includes(o.state)) return view(o);
      for (const step of STEPS) {
        s = load(); o = s.operations[id];
        if (o.results[step]) continue;
        if (step === 'purge' && now() < o.recoveryUntil) { o.state = 'RECOVERY_WINDOW'; save(s); return view(o); }
        if (step === 'purge') { o.irreversible = true; o.state = 'PURGING'; save(s); }
        const r = await authority[step]({ stableId: o.stableId, operationId: id, idempotencyKey: id + ':' + step, planId: o.planId });
        const receipt = checkedReceipt(step, r);
        if (step === 'reconcile' && (!r.invariants || ['activeLogin', 'activeTokens', 'activeRemote', 'activeShares', 'activeSlots', 'unjustifiedPersonalData', 'lostObligations', 'thirdPartyDamage'].some(k => r.invariants[k] !== 0) || r.backupResurrectionBlocked !== true)) fail('RECONCILIATION_INCOMPLETE');
        s = load(); o = s.operations[id]; o.results[step] = receipt; o.state = step === 'protect' ? 'QUARANTINED' : 'RECONCILING'; save(s);
      }
      s = load(); o = s.operations[id]; o.state = Object.values(o.results).some(r => r.retained.length) ? 'CLOSED_WITH_RESTRICTED_RETENTION' : 'CLOSED'; o.completedAt = now(); save(s); return view(o);
    } catch (e) {
      const s = load(); const o = s.operations[id];
      if (o) { o.state = 'PARTIAL_FAILURE'; o.failure = { code: /^\w+$/.test(e.code || '') ? e.code : 'AUTHORITY_FAILURE', at: now() }; save(s); }
      throw e;
    } finally { busy.delete(id); }
  }
  async function restore(actor, id) {
    ownerOnly(actor); ready(); if (busy.has(id)) fail('IN_PROGRESS');
    busy.add(id);
    try {
      const s = load(); const o = s.operations[id];
      if (!o || o.irreversible || now() >= o.recoveryUntil || o.state === 'CANCELED') fail('RESTORE_FORBIDDEN');
      const r = await authority.restore({ stableId: o.stableId, operationId: id, idempotencyKey: id + ':restore', restoreOldAuthorization: false });
      if (!r || r.ok !== true || r.oldAuthorizationRestored !== false || !r.receiptId) fail('RESTORE_UNCONFIRMED');
      const latest = load(); const restored = latest.operations[id]; restored.state = 'CANCELED'; restored.restoredAt = now(); restored.restoreReceipt = r.receiptId; save(latest); return view(restored);
    } finally { busy.delete(id); }
  }
  function view(o) { return { operationId: o.id, state: o.state, results: o.results, recoveryUntil: o.recoveryUntil, failure: o.failure || null }; }
  function status(actor, id) { ownerOnly(actor); const o = load().operations[id]; if (!o) fail('NOT_FOUND'); return view(o); }
  return { preflight, confirm, execute, restore, status };
}
module.exports = { createDeletionCoordinator, STEPS };
