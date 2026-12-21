'use strict';

// 3.0 candidate only. No route, timer, disk adapter, or production account writer.
// Storage must atomically compare and replace a single account record across workers.
const DAY=86400000;
const STEPS=Object.freeze([
  'disable-account','sessions','device-bindings','fingerprint-bindings','key-entitlements',
  'registration-ledger','account-restrictions','profiles','friends-forum',
  'points','retained-orders-audit','delete-account',
]);
const validID=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(value);
const validTime=value=>Number.isSafeInteger(value)&&value>0&&Number.isFinite(new Date(value).getTime());

function createDeletionV3({now=Date.now,read,write,verifyRequest,currentSubject}) {
  if (![now,read,write,verifyRequest,currentSubject].every(x=>typeof x==='function')) throw TypeError('deletion authority unavailable');
  const busy=new Set();
  function load(account) {
    if(!validID(account)) throw Error('invalid account');
    const r=read(account);
    if(r===null)return null;
    if(!r||r.version!==3||r.account!==account||!validID(r.subject)||
      !validTime(r.requestedAt)||r.executeAfter!==r.requestedAt+15*DAY||!validTime(r.executeAfter)||
      !['pending','cancelled','executing','executed'].includes(r.status)||
      (r.startedAt!==undefined&&(!validTime(r.startedAt)||r.startedAt<r.executeAfter))||
      !Array.isArray(r.done)||!r.done.every((id,i)=>id===STEPS[i])||
      (r.status==='executed'&&r.done.length!==STEPS.length)) throw Error('invalid record');
    return structuredClone(r);
  }
  function persist(account,prior,next) { write(account,prior,structuredClone(next)); }
  function stamp() {
    const t=now();if(!validTime(t))throw Error('bad clock');return t;
  }
  function status(account) {
    try {
      const r=load(account);
      if(!r)return {status:'none'};
      const visible=r.status==='executing'?'uncertain':
        r.status==='pending'&&(r.startedAt!==undefined||r.done.length>0)?'cleanup_pending':r.status;
      return {status:visible,requestedAt:r.requestedAt,executeAfter:r.executeAfter};
    } catch {return {status:'blocked'};}
  }
  async function request(input) {
    const account=input?.account;
    if(input?.confirmText!=='注销'||!validID(account))return {status:'invalid_confirmation'};
    try {
      // A repeated request needs the same verified identity as a new request.
      // Read the current record only after the asynchronous verification.
      const trusted=await verifyRequest(input);
      if(!validID(trusted?.subject)||await currentSubject(account)!==trusted.subject)return {status:'blocked'};
      const prior=load(account);
      if(prior&&(prior.subject!==trusted.subject||prior.status==='executing'||prior.status==='executed'))
        return {status:'blocked'};
      if(prior?.status==='pending'){
        const status=prior.startedAt!==undefined||prior.done.length>0?'cleanup_pending':'pending';
        return {status,requestedAt:prior.requestedAt,executeAfter:prior.executeAfter};
      }
      const requestedAt=stamp(),executeAfter=requestedAt+15*DAY;
      if(!validTime(executeAfter))return {status:'blocked'};
      const rec={version:3,account,subject:trusted.subject,requestedAt,executeAfter,status:'pending',done:[]};
      persist(account,prior,rec);
      return {status:'pending',requestedAt,executeAfter};
    } catch {return {status:'blocked'};}
  }
  // Trusted login issuer calls this synchronously after successful *fresh* login
  // verification and before issuing the login receipt. Never call on refresh, /me or user data.
  function onVerifiedLogin(account,subject) {
    try {
      const r=load(account);
      if(!r||r.subject!==subject||r.status==='cancelled')return {status:'no_match'};
      if(r.status==='executing'||r.status==='executed'||r.startedAt!==undefined||r.done.length>0)return {status:'too_late'};
      const t=stamp();
      if(t>=r.executeAfter)return {status:'too_late'};
      persist(account,r,{...r,status:'cancelled',cancelledAt:t});
      return {status:'cancelled'};
    } catch {return {status:'blocked'};}
  }
  async function runDue(account,steps) {
    if(busy.has(account))return {status:'in_progress'};
    busy.add(account);
    let claimed;
    try {
      const r=load(account);
      if(r?.status==='executing')return {status:'uncertain'};
      if(r?.status!=='pending')return {status:'not_due'};
      const t=stamp();
      if(r.startedAt===undefined&&r.done.length===0&&t<r.executeAfter)return {status:'not_due'};
      if(!steps||!STEPS.every(id=>typeof steps[id]==='function')||await currentSubject(account)!==r.subject)
        return {status:'blocked'};
      // Durable claim wins versus login cancellation or another worker.
      // Interrupted execution may have side effects: explicitly reconcile; never auto-replay it.
      claimed={...r,status:'executing',startedAt:r.startedAt??Math.max(t,r.executeAfter)};
      persist(account,r,claimed);
      for(const id of STEPS.slice(claimed.done.length)) {
        const ref=Object.freeze({account,subject:claimed.subject});
        if(await currentSubject(account)!==ref.subject)return {status:'uncertain'};
        let receipt;
        try {receipt=await steps[id](ref);}catch {}
        if(receipt?.ok!==true){
          // Only a definitive no-effect failure permits resuming automatically.
          // Unknown outcomes (throw/time-out) require reconciliation first.
          if(receipt?.ok!==false||receipt.noEffect!==true)return {status:'uncertain'};
          persist(account,claimed,{...claimed,status:'pending'});
          return {status:'incomplete',step:id};
        }
        const next={...claimed,done:[...claimed.done,id]};
        if(id===STEPS.at(-1)){next.status='executed';next.executedAt=stamp();}
        persist(account,claimed,next);
        claimed=next;
      }
      return {status:'executed'};
    } catch {return {status:claimed?'uncertain':'blocked'};}
    finally {busy.delete(account);}
  }
  return Object.freeze({request,status,onVerifiedLogin,runDue});
}
module.exports={DAY,STEPS,createDeletionV3};
