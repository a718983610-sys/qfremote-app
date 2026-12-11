'use strict';
// Owns no database: all state and persistence belong to the forum service.
function createGovernance({ profiles, posts, replies, appeals, save, audit, now = Date.now }) {
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  function list() {
    return { ok: true, muted: Object.entries(profiles).map(([user, p]) => ({ user, mute: p.mute, rejects30d: (p.rejectEvents || []).filter(t => now() - t < 30 * 86400000).length, manualReview: p.manualGradientReview || null })), appeals: Object.values(appeals), content: [...Object.values(posts).map(p => ({ ...p, type: 'post' })), ...Object.values(replies).map(p => ({ ...p, type: 'reply' }))].map(p => ({ id: p.id, type: p.type, status: p.status, deleted: !!p.deleted, author: p.author, title: p.title || '', body: p.body || '' })) };
  }
  function apply(actor, input) {
    if (!actor || actor.role !== 'owner-session' || !actor.user) fail('OWNER_ONLY');
    if (!input || !String(input.reason || '').trim()) fail('REASON_REQUIRED');
    const p = profiles[input.user];
    if (input.action === 'unmute') {
      if (!p) fail('NOT_FOUND'); p.mute = { until: null, permanent: false };
      // Account bans, rejection counts and other restrictions stay independent.
      audit({ actor: actor.user, action: 'forum-unmute', author: input.user, detail: input.reason }); save('profiles');
      return { ok: true, mute: p.mute, accountRestrictionChanged: false, countChanged: false };
    }
    if (input.action === 'delete') {
      const db = input.type === 'reply' ? replies : posts; const it = db[input.id];
      if (!it) fail('NOT_FOUND');
      if (!it.deleted) {
        it.deleted = true; it.title = ''; it.body = ''; it.deletedAt = now();
        audit({ actor: actor.user, action: 'delete', targetType: input.type, targetId: it.id, author: it.author, detail: input.reason }); save(input.type === 'reply' ? 'replies' : 'posts');
      }
      return { ok: true, id: it.id, deleted: true, countChanged: false };
    }
    if (input.action === 'decide-appeal') {
      const a = appeals[input.appealId]; if (!a) fail('NOT_FOUND');
      if (!['approve', 'reject'].includes(input.decision)) fail('DECISION_REQUIRED');
      if (a.state === 'executed') return { ok: true, already: true, receipt: a.receipt };
      if (input.decision === 'approve') {
        const target = profiles[a.user]; if (!target) fail('NOT_FOUND');
        target.mute = { until: null, permanent: false }; save('profiles');
      }
      a.state = 'executed'; a.decision = input.decision; a.reason = String(input.reason).slice(0, 500); a.operator = actor.user; a.decidedAt = now(); a.receipt = 'forum-appeal:' + a.id;
      audit({ actor: actor.user, action: 'mute-appeal-' + input.decision, author: a.user, targetId: a.id, detail: a.reason }); save('appeals');
      return { ok: true, receipt: a.receipt, countChanged: false, accountRestrictionChanged: false };
    }
    // Historical numeric timestamps cannot safely identify an individual rejection.
    // Do not infer event identity or reset the whole count on an appeal/delete.
    if (input.action === 'correct-rejection') fail('REJECTION_IDENTITY_REQUIRED');
    fail('UNKNOWN_ACTION');
  }
  function appeal(user, input) {
    if (!user || !profiles[user] || !input || !String(input.reason || '').trim()) fail('INVALID_APPEAL');
    const open = Object.values(appeals).find(x => x.user === user && x.state === 'requested');
    if (open) return { ok: true, id: open.id, already: true };
    const id = require('crypto').randomUUID();
    appeals[id] = { id, user, reason: String(input.reason).slice(0, 500), state: 'requested', createdAt: now(), evidence: String(input.evidence || '').slice(0, 2000) };
    save('appeals'); return { ok: true, id };
  }
  return { list, apply, appeal };
}
function gradient(p, count, now, official) {
  if (official && count >= 3) { p.manualGradientReview = { count, at: now, state: 'PENDING' }; return; }
  if (count >= 8) { p.mute.permanent = true; p.mute.until = null; }
  else if (count >= 5) p.mute.until = Math.max(p.mute.until || 0, now + 30 * 86400000);
  else if (count >= 3) p.mute.until = Math.max(p.mute.until || 0, now + 7 * 86400000);
}
module.exports = { createGovernance, gradient };
