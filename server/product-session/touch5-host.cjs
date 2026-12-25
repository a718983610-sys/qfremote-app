'use strict';

// Isolated, in-process adapter around the host's trusted local authorization
// and foreground-action callbacks. Never accepts a URL, network listener,
// self-asserted device identity, arbitrary command, or credentials.
const {KeyObject,verify}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {canon,sha}=require('./local-authority-wire.cjs');
const {normalizeTouchPayload,touchScope}=require('./touch5-session.cjs');
const bindFields=['account','device','session','revision','hostKey'];
const identity=x=>typeof x==='string'&&x.length>0&&x.length<=256;
const matches=(a,b)=>b&&bindFields.every(k=>a[k]===b[k]);
const timestamp=()=>Math.floor(performance.timeOrigin+performance.now());
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function pin(key) {
  if(!(key instanceof KeyObject)||key.type!=='public'||key.asymmetricKeyType!=='ec')return null;
  const {crv,x,y}=key.export({format:'jwk'});
  return crv==='P-256'?sha(Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')])):null;
}
function receiptBytes(op,receipt,data) {
  return Buffer.from('qfr.host-touch-receipt/1\n'+canon([
    ...bindFields.map(k=>op[k]),op.id,op.deadline,op.action,sha(JSON.stringify(data)),receipt.status,receipt.editable,
    op.action==='copy'?receipt.text:null
  ]));
}
const clipboardText=x=>typeof x==='string'&&x.length<=65536&&Buffer.byteLength(x)<=65536;
function createHostReceiptVerifier(receiptPublicKey) {
  const fp=pin(receiptPublicKey);
  if(!fp)return null;
  return (binding,op,raw,snapshot,data)=>{
    try {
      if(fp!==binding.hostKey||!matches(binding,op)||!matches(op,snapshot)||
         snapshot.id!==op.id||snapshot.action!==op.action||snapshot.status!=='applied'||
         typeof snapshot.editable!=='boolean'||(op.action==='copy'&&!clipboardText(snapshot.text)))return false;
      const signature=raw?.signature;
      if(typeof signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(signature))return false;
      const bytes=Buffer.from(signature,'base64url');
      return bytes.length===64&&bytes.toString('base64url')===signature&&
        verify('sha256',receiptBytes(op,snapshot,data),{key:receiptPublicKey,dsaEncoding:'ieee-p1363'},bytes);
    }catch{return false;}
  };
}
function createBoundTouchHost({binding,receiptPublicKey,signReceipt,isAllowed,perform}={}) {
  const fp=pin(receiptPublicKey);
  if(!binding||!fp||binding.hostKey!==fp||!bindFields.every(k=>identity(binding[k]))||
     ![signReceipt,isAllowed,perform].every(f=>typeof f==='function'))return null;
  const pinned=Object.freeze(Object.fromEntries(bindFields.map(k=>[k,binding[k]])));
  const spent=new Set();let inFlight=false;
  return async (peer,intent,payload,signal)=>{
    try{
      if(inFlight||spent.size>=4096||!matches(pinned,peer)||!matches(pinned,intent)||!signal)return null;
      const op=Object.freeze({...pinned,id:intent.id,action:intent.action,deadline:intent.deadline});
      const scope=touchScope(op.action);
      const allowed=()=>scope&&!signal.aborted&&timestamp()<op.deadline&&isAllowed(pinned,scope)===true;
      if(!Number.isSafeInteger(op.deadline)||op.deadline>timestamp()+4000||
         typeof op.id!=='string'||!uuid.test(op.id)||spent.has(op.id)||!allowed())return null;
      const data=normalizeTouchPayload(op.action,payload);
      if(!data)return null;
      inFlight=true;
      spent.add(op.id);
      const hostReceivedAt=timestamp();
      let timing=null;
      try{
        // Local native callback owns user consent/foreground enforcement at
        // the actual effect and must honor abort; completion is not assumed.
        const hostPerformStartAtMs=timestamp();
        const res=await perform(op.action,Object.freeze(data),signal);
        const hostPerformEndAtMs=timestamp();
        timing={hostReceivedAtMs:hostReceivedAt,hostPerformStartAtMs,hostPerformEndAtMs,hostPerformMs:Math.max(0,hostPerformEndAtMs-hostPerformStartAtMs)};
        if(!allowed()||res?.applied!==true)return null;
        const r={...pinned,id:op.id,action:op.action,status:'applied',editable:op.action==='tap'&&res.focus==='editable'};
        if(op.action==='copy') {
          if(!clipboardText(res.text))return null;
          r.text=res.text;
        }
        const bytes=await signReceipt(receiptBytes(op,r,data));
        if(!allowed()||!Buffer.isBuffer(bytes)||bytes.length!==64)return null;
        return Object.freeze({...r,signature:bytes.toString('base64url'),...(['scroll','move'].includes(op.action)&&timing?{timing}:{})});
      } finally {inFlight=false;}
    }catch{return null;}
  };
}
module.exports={createBoundTouchHost,createHostReceiptVerifier};
