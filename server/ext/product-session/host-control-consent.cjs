'use strict';
const {KeyObject,randomUUID,verify}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {canon,sha}=require('./local-authority-wire.cjs');
const scopes=new Set(['input','clipboard:read-host','clipboard:write-host']);
const choices=new Set(['allow','deny','revoke']);
const fields=['account','device','session','revision','hostKey'];
const grants=new WeakMap();
const issuedOwners=new WeakSet();
const same=(a,b)=>!!a&&!!b&&fields.every(k=>a[k]===b[k]);
const time=()=>Math.floor(performance.timeOrigin+performance.now());
const verifyShape=b=>b&&fields.every(k=>typeof b[k]==='string'&&b[k].length>0&&b[k].length<=256)&&/^[a-f0-9]{64}$/.test(b.hostKey);

function hostDecisionBytes(challenge,choice) {
  return Buffer.from('qfr.host-control-consent/1\n'+canon([
    ...fields.map(k=>challenge[k]),challenge.scope,challenge.nonce,challenge.expiresAt,choice
  ]), 'utf8');
}

// Private in-process composer. The caller must pin the device's public key and
// supply server-owned live binding + the actual view retirement callback. Only
// the trusted native prompt may sign; this module neither asks nor signs.
function createHostControlConsent({hostPublicKey,binding,current,retireView,now=time}={}) {
  if(!verifyShape(binding)||typeof current!=='function'||typeof retireView!=='function'||typeof now!=='function'||
     !(hostPublicKey instanceof KeyObject)||hostPublicKey.type!=='public'||hostPublicKey.asymmetricKeyType!=='ec')return null;
  const {crv,x,y}=hostPublicKey.export({format:'jwk'});
  if(crv!=='P-256'||sha(Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]))!==binding.hostKey)return null;
  const bind=Object.freeze(Object.fromEntries(fields.map(k=>[k,binding[k]])));
  const pending=new Map(), allowed=new Map(), listeners=new Set();
  let closed=false, timer;
  const close=()=>{
    if(closed)return;
    closed=true;clearTimeout(timer);allowed.clear();pending.clear();
    for(const cb of listeners) { try { cb(); } catch {} }
    listeners.clear();
    try { retireView(bind); } catch { /* authorization was already withdrawn */ }
  };
  const valid=()=>{
    if(closed)return false;
    try {
      if(same(current(),bind)&&Number.isSafeInteger(now())&&[...allowed.values()].every(end=>now()<end))return true;
    }catch{}
    close();return false;
  };
  const watch=()=>{
    clearTimeout(timer);
    const end=Math.min(...allowed.values());
    if(Number.isFinite(end)) {
      timer=setTimeout(()=>{if(valid())watch();},Math.max(1,end-now()));
      timer.unref?.();
    }
  };
  const owner=Object.freeze({
    prepare(scope){
      if(!scopes.has(scope)||!valid())return null;
      const c=Object.freeze({...bind,scope,nonce:randomUUID(),expiresAt:now()+15000});
      pending.set(scope,c);return c;
    },
    accept(c,decision,signature){
      try {
        const issued=pending.get(c?.scope);
        if(!issued||!valid()||now()>=issued.expiresAt||!choices.has(decision)||!same(c,issued)||
           c.nonce!==issued.nonce||c.expiresAt!==issued.expiresAt||typeof signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(signature))return null;
        const bytes=Buffer.from(signature,'base64url'), message=hostDecisionBytes(issued,decision);
        if(bytes.length!==64||bytes.toString('base64url')!==signature||
           !verify('sha256',message,{key:hostPublicKey,dsaEncoding:'ieee-p1363'},bytes)||!valid())return null;
        pending.delete(issued.scope);
        const receipt=Object.freeze({scope:issued.scope,decision,digest:sha(Buffer.concat([message,bytes]))});
        if(decision==='revoke'||(decision==='deny'&&allowed.has(issued.scope)))close();
        else if(decision==='allow') {allowed.set(issued.scope,now()+120000);watch();}
        return receipt;
      }catch{return null;}
    },
    permits(scope,b){return same(b,bind)&&valid()&&allowed.has(scope);},
    invalidate:close
  });
  grants.set(owner,{bind,valid,listen(fn){if(!valid())return false;listeners.add(fn);return ()=>listeners.delete(fn);}});
  issuedOwners.add(owner);
  return owner;
}

function requireHostControl(upstream,ownerFor,onRetire) {
  if(typeof upstream?.current!=='function'||typeof upstream?.permits!=='function'||
     typeof ownerFor!=='function'||typeof onRetire!=='function')return null;
  const linked=new WeakMap();
  function read(handle){
    if(!handle||typeof handle!=='object')return null;
    try {
      const b=upstream.current(handle),o=ownerFor(handle),meta=grants.get(o);
      if(!meta||!same(b,meta.bind)||!meta.valid()){
        linked.get(handle)?.invalidate();return null;
      }
      const prior=linked.get(handle);
      // A new consented session for the same handle replaces the owner:
      // invalidate the old grant and relink, instead of refusing forever
      // (touch close -> reopen otherwise resurrects nothing and 403s).
      if(prior&&prior!==o){prior.invalidate();linked.delete(handle);}
      if(!linked.has(handle)) {
        if(!meta.listen(()=>onRetire(handle)))return null;
        linked.set(handle,o);
      }
      return {b,o};
    }catch{linked.get(handle)?.invalidate();return null;}
  }
  return Object.freeze({authority:Object.freeze({
    current(handle){return read(handle)?.b??null;},
    permits(handle,scope,expected){
      const v=read(handle);
      return !!v&&same(v.b,expected)&&upstream.permits(handle,scope,expected)===true&&v.o.permits(scope,expected);
    }
  }),watch(handle,b,listener){
    const view=read(handle), publicFields=fields.slice(0,4);
    if(!view||typeof listener!=='function'||!b||!publicFields.every(k=>b[k]===view.b[k]))return null;
    const notice=Object.freeze(Object.fromEntries(publicFields.map(k=>[k,view.b[k]])));
    return grants.get(view.o).listen(()=>listener(notice))||null;
  }});
}
function isHostControlConsent(owner) {
  return !!owner && typeof owner === 'object' && issuedOwners.has(owner);
}
module.exports={createHostControlConsent,hostDecisionBytes,requireHostControl,isHostControlConsent};
