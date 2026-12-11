'use strict';
// Owns no database: all state and persistence belong to the forum service.
const ledger = require('./rejection-ledger');
function softDelete(it,type,reason,time) {
  if(it.deleted)return false;
  if(!String(reason||'').trim())throw Object.assign(new Error('REASON_REQUIRED'),{code:'REASON_REQUIRED'});
  it.deleted=true;it.title='';it.body='';it.deletedAt=time;
  if(Array.isArray(it.likes)) it.likes=[]; if('views' in it)it.views=0;
  it.deletionNotice={type,id:it.id,at:time,reason:String(reason).trim().slice(0,500),countChanged:false,accountRestrictionChanged:false};
  return true;
}
function createGovernance({ profiles, posts, replies, appeals, save, audit, clearViewHistory=()=>{}, now = Date.now }) {
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  function list() {
    return { ok: true, muted: Object.entries(profiles).filter(([,p])=>p.mute && (p.mute.permanent || p.mute.until > now())).map(([user, p]) => ({ user, mute: p.mute, rejects30d: ledger.active(p, now()), manualReview: p.manualGradientReview || null })), rejections: Object.entries(profiles).flatMap(([user,p])=>(p.rejectionLedger||[]).filter(e=>!e.reversal && now()>=e.at && now()-e.at<30*86400000).map(e=>({user,id:e.id,type:e.type,target:e.target,at:e.at}))), appeals: Object.values(appeals), content: [...Object.values(posts).map(p => ({ ...p, type: 'post' })), ...Object.values(replies).map(p => ({ ...p, type: 'reply' }))].map(p => ({ id: p.id, type: p.type, status: p.status, deleted: !!p.deleted, author: p.author, title: p.title || '', body: p.body || '' })) };
  }
  function apply(actor, input) {
    if (!actor || actor.role !== 'owner-session' || !actor.user) fail('OWNER_ONLY');
    if (!input || !String(input.reason || '').trim()) fail('REASON_REQUIRED');
    const p = profiles[input.user];
    if (input.action === 'unmute') {
      if (actor.user===input.user) fail('RECUSAL_REQUIRED');
      if (!p) fail('NOT_FOUND'); p.mute = { until: null, permanent: false };
      // Account bans, rejection counts and other restrictions stay independent.
      audit({ actor: actor.user, action: 'forum-unmute', author: input.user, detail: input.reason }); save('profiles');
      return { ok: true, mute: p.mute, accountRestrictionChanged: false, countChanged: false };
    }
    if (input.action === 'delete') {
      const db = input.type === 'reply' ? replies : posts; const it = db[input.id];
      if (!it) fail('NOT_FOUND');
      if (actor.user===it.author) fail('RECUSAL_REQUIRED');
      if (!it.deleted) {
        softDelete(it,input.type,input.reason,now()); if(input.type==='post')clearViewHistory(it.id);
        audit({ actor: actor.user, action: 'delete', targetType: input.type, targetId: it.id, author: it.author, detail: input.reason }); save(input.type === 'reply' ? 'replies' : 'posts');
      }
      return { ok: true, id: it.id, deleted: true, countChanged: false };
    }
    if (input.action === 'decide-appeal') {
      const a = appeals[input.appealId]; if (!a) fail('NOT_FOUND');
      if (actor.user===a.user) fail('RECUSAL_REQUIRED');
      if (!['approve', 'reject'].includes(input.decision)) fail('DECISION_REQUIRED');
      if (a.state === 'executed') return { ok: true, already: true, receipt: a.receipt };
      if (input.decision === 'approve') {
        const target = profiles[a.user]; if (!target) fail('NOT_FOUND');
        if (!a.muteSnapshot || a.muteSnapshot.until!==target.mute.until || a.muteSnapshot.permanent!==target.mute.permanent) fail('MUTE_REVIEW_REQUIRED');
        target.mute = { until: null, permanent: false }; save('profiles');
      }
      a.state = 'executed'; a.decision = input.decision; a.reason = String(input.reason).slice(0, 500); a.operator = actor.user; a.decidedAt = now(); a.receipt = 'forum-appeal:' + a.id;
      audit({ actor: actor.user, action: 'mute-appeal-' + input.decision, author: a.user, targetId: a.id, detail: a.reason }); save('appeals');
      return { ok: true, receipt: a.receipt, countChanged: false, accountRestrictionChanged: false };
    }
    // Historical numeric timestamps cannot safely identify an individual rejection.
    // Do not infer event identity or reset the whole count on an appeal/delete.
    if (input.action === 'correct-rejection') {
      if (actor.user===input.user) fail('RECUSAL_REQUIRED');
      const r=ledger.correct(p,input,actor,now()); if(!r.already) {save('profiles');audit({actor:actor.user,action:'rejection-overturned',author:input.user,targetId:input.id,detail:r.receipt});}
      return {ok:true,...r,count30d:ledger.active(p,now()),muteChanged:false};
    }
    fail('UNKNOWN_ACTION');
  }
  function appeal(user, input) {
    if (!user || !profiles[user] || !input || !String(input.reason || '').trim()) fail('INVALID_APPEAL');
    const open = Object.values(appeals).find(x => x.user === user && x.state === 'requested');
    if (open) return { ok: true, id: open.id, already: true };
    const id = require('crypto').randomUUID();
    const m=profiles[user].mute;if(!m || !(m.permanent || m.until>now())) fail('NO_ACTIVE_MUTE');
    appeals[id] = { id, user, muteSnapshot:{until:m.until,permanent:m.permanent}, reason: String(input.reason).slice(0, 500), state: 'requested', createdAt: now(), evidence: String(input.evidence || '').slice(0, 2000) };
    save('appeals'); return { ok: true, id };
  }
  function notices(user) {
    if (!user) fail('LOGIN_REQUIRED');
    return {ok:true,deletions:[...Object.values(posts),...Object.values(replies)].filter(x=>x.author===user && x.deletionNotice).map(x=>x.deletionNotice),
      appeals:Object.values(appeals).filter(x=>x.user===user).map(x=>({id:x.id,state:x.state,decision:x.decision,receipt:x.receipt,reason:x.state==='executed'?x.reason:null}))};
  }
  return { list, apply, appeal, notices };
}
function gradient(p, count, now, official) {
  if (official && count >= 3) { p.manualGradientReview = { count, at: now, state: 'PENDING' }; return; }
  if (count >= 8) { p.mute.permanent = true; p.mute.until = null; }
  else if (count >= 5) p.mute.until = Math.max(p.mute.until || 0, now + 30 * 86400000);
  else if (count >= 3) p.mute.until = Math.max(p.mute.until || 0, now + 7 * 86400000);
}
module.exports = { createGovernance, gradient, softDelete };
