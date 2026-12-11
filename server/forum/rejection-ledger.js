'use strict';
const {randomUUID} = require('crypto');
const WINDOW = 30 * 86400000;
const recent = (at,time) => Number.isFinite(at) && at <= time && time-at < WINDOW;
function record(p,type,target,at) {
  const row = {id:randomUUID(), type, target:String(target), at};
  (p.rejectionLedger ||= []).push(row);
  return row;
}
function active(p,time) {
  return (p.rejectEvents||[]).filter(t=>recent(t,time)).length
    + (p.rejectionLedger||[]).filter(e=>!e.reversal && recent(e.at,time)).length;
}
function correct(p,input,actor,time) {
  const fail = code => {throw Object.assign(new Error(code),{code});};
  const matches=(p?.rejectionLedger||[]).filter(e=>e.id===input.eventId && e.type===input.type && e.target===String(input.id));
  if(matches.length!==1) fail('REJECTION_IDENTITY_REQUIRED');
  const e=matches[0];
  if(e.reversal) return {already:true,receipt:e.reversal.receipt};
  if(!recent(e.at,time)) fail('EVENT_OUTSIDE_WINDOW');
  if(input.decision!=='overturn' || !String(input.reason||'').trim() || !String(input.evidence||'').trim()) fail('EVIDENCED_DECISION_REQUIRED');
  e.reversal={receipt:randomUUID(), at:time, actor:actor.user, reason:input.reason.trim().slice(0,500), evidence:input.evidence.trim().slice(0,1000)};
  return {already:false,receipt:e.reversal.receipt};
}
module.exports={record,active,correct};
