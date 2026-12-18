'use strict';
// Main process. Renderer sees opaque selected-row and frame cursors only;
// identity, ticket, proof, requested operation and TLS client stay here.
const {randomBytes,createHash}=require('node:crypto');
const {REPLY_SCHEMA,AUDIENCE,VIEW_MIME,SEGMENT_MIME,validId,positive}=require('./product-native-client.cjs');
const MAX_FRAME=960*540*4, MAX_JSON=65536;
const none=Object.freeze({state:'unavailable'});
const slot=()=>randomBytes(16).toString('hex');
const label=s=>typeof s==='string'&&!!s&&s.length<=128&&s.trim()===s&&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(s);
function must(ok) { if(!ok)throw new Error('native authorization unavailable'); }
function sync(v) {
  if(typeof v?.then!=='function')return v;
  Promise.resolve(v).catch(()=>{});
  throw new Error('native authorization unavailable');
}
function shape(v,keys) {
  must(v && typeof v==='object' && !Array.isArray(v) && Reflect.ownKeys(v).length===keys.length &&
    keys.every(k=>Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)||{},'value')));
}
const revision=s=>typeof s==='string'&&s.trim()===s&&s.split('.').length===4&&s.split('.').every(n=>
  /^[1-9][0-9]*$/.test(n)&&positive(Number(n)));
function scope({id,binding_revision,access_revision,valid_until_unix},lease) {
  const valid=valid_until_unix*1000;
  must(validId(id)&&positive(binding_revision)&&revision(access_revision)&&positive(valid_until_unix)&&
    positive(valid)&&valid>Date.now()&&valid<=lease.expiresAtMs);
  return Object.freeze({id,binding_revision,access_revision,valid_until_unix});
}
function matches(a,b) {return a.id===b.id && a.binding_revision===b.binding_revision && a.access_revision===b.access_revision;}
const META=['ok','schema','audience','channel','request_nonce','login','view_available'];
const DEVICE=['id','binding_revision','access_revision','valid_until_unix'];
const CARD=['id','name','platform','online','busy','binding_revision','access_revision','valid_until_unix'];

function parseReply(bytes,nonce,lease,action) {
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const data=JSON.parse(text);
  const dir=action.action==='directory';
  shape(data,[...META,...(dir?['devices','nextAfter']:['device'])]);
  must(data.ok===true && data.schema===REPLY_SCHEMA && data.audience===AUDIENCE && data.channel==='software' &&
    typeof data.request_nonce==='string' && data.request_nonce===nonce && nonce.length===64 && /^[a-f0-9]+$/.test(nonce) &&
    typeof data.view_available==='boolean');
  const actual=data.login;
  shape(actual,['account_id','login_id','login_generation','expires_at_ms']);
  const login={account_id:actual.account_id,login_id:actual.login_id,login_generation:actual.login_generation,expires_at_ms:actual.expires_at_ms};
  must(login.account_id===lease.account_id && login.login_id===lease.login_id && login.login_generation===lease.login_generation &&
    login.expires_at_ms===lease.expiresAtMs && lease.expiresAtMs>Date.now());
  const norm={ok:true,schema:REPLY_SCHEMA,audience:AUDIENCE,channel:'software',request_nonce:nonce,login,
    view_available:data.view_available};
  let result;
  if(dir){
    const after=action.after??null;
    let tail=after, directoryRevision=null;
    must(Array.isArray(data.devices)&&data.devices.length<=32);
    const rows=data.devices.map(r=>{
      shape(r,CARD);
      const {id,name,platform,online,busy}=r;
      must(label(name)&&label(platform)&&typeof online==='boolean'&&typeof busy==='boolean'&&(tail===null||tail<id));
      const device=scope(r,lease);
      const rev=device.access_revision.split('.').at(-1);
      if(directoryRevision!==null)must(rev===directoryRevision);
      directoryRevision=rev; tail=id;
      return {id,name,platform,online,busy,binding_revision:device.binding_revision,
        access_revision:device.access_revision,valid_until_unix:device.valid_until_unix};
    });
    norm.devices=rows;norm.nextAfter=data.nextAfter;
    must(norm.nextAfter===null || (rows.length===32 && norm.nextAfter===tail));
    result={rows,nextAfter:norm.nextAfter,directoryRevision,viewAvailable:data.view_available};
  }else{
    shape(data.device,DEVICE);
    norm.device=scope(data.device,lease);
    must(action.deviceId===norm.device.id && data.view_available);
    result=norm.device;
  }
  // Exact provider projection. Reject duplicate fields (including IDs and
  // nonce) and alternate type encodings; all bounds checked before IPC.
  must(JSON.stringify(norm)===text);
  return result;
}

// Lab only: both trusted ends must explicitly opt in; the shipping entry
// point never passes this option. No transition may renew a login.
const SERIES_MS=75_000,MAX_SEGMENTS=12;
function createViewer(source,notify,options) {
  const bounded=options?.isolatedWindowsSegments===true;
  function series(lease){
    const wall=Date.now(),mono=performance.now();
    const end=Math.min(wall+SERIES_MS,lease.expiresAtMs);
    return {wall,mono,end,until:mono+end-wall,seen:new Set(),count:0,previous:null};
  }
  function checkSeries(op){
    if(!op.series)return;
    const s=op.series,wall=Date.now(),mono=performance.now();
    must(wall>=s.wall&&mono>=s.mono&&wall<s.end&&mono<s.until&&mono<op.permissionUntil&&
      (!op.mediaEnds||(wall<op.mediaEnds&&mono<op.mediaUntil))&&!op.body?.aborted);
    s.wall=wall;s.mono=mono;
  }
  let disposed=false,pending=null,lease=null,dir=null,suspended=null,unsubscribe=null;
  function current(){
    if(disposed || !unsubscribe)return null;
    try{
      const l=sync(source.current());
      if(l&&(!bounded||/^https:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(l.origin))&&Object.isFrozen(l)&&l.schema===REPLY_SCHEMA&&l.channel==='software' &&
         validId(l.account_id)&&validId(l.login_id)&&positive(l.login_generation)&&
         positive(l.expiresAtMs)&&l.expiresAtMs>Date.now())return l;
    }catch(_){}
    return null;
  }
  function shutdown(){
    const op=pending;pending=null;
    if(!op)return;
    clearTimeout(op.timer);op.cancel.abort();
    for(const b of op.bodies)try{b.destroy();}catch(_){}
    op.bodies.clear();op.rest=null;op.turn=null;
  }
  function stop(){
    dir=null;lease=null;suspended=null;shutdown();
    return {state:'stopped'};
  }
  function invalidate(){stop();if(!disposed)notify('unavailable');}
  if(source&&['current','post','subscribe'].every(k=>typeof source[k]==='function')){
    try{
      const end=sync(source.subscribe(invalidate));
      if(typeof end==='function')unsubscribe=end;
    }catch(_){}
  }
  const monitor=setInterval(()=>{
    if(pending?.series){try{check(pending);}catch{invalidate();}return;}
    if(lease&&current()!==lease)invalidate();
    else if(pending?.scope&&Date.now()>=pending.validThrough)invalidate();
    else if(suspended&&(Date.now()>=suspended.validThrough || performance.now()>=suspended.until))invalidate();
  },125);
  monitor.unref();
  function dispose(){
    if(disposed)return;
    disposed=true;clearInterval(monitor);stop();
    try{unsubscribe?.();}catch(_){}
    unsubscribe=null;
  }
  function begin(l,ms){
    lease=l;
    const op={lease:l,cancel:new AbortController(),deadline:performance.now()+ms,bodies:new Set(),last:0n,painted:false};
    pending=op;
    op.timer=setTimeout(()=>{if(pending===op)invalidate();},ms);op.timer.unref();
    return op;
  }
  function check(op){
    checkSeries(op);
    must(pending===op && !op.cancel.signal.aborted && performance.now()<op.deadline &&
      current()===op.lease && lease===op.lease && (!op.scope || Date.now()<op.validThrough));
  }
  async function until(op,promise) {
    const sig=op.cancel.signal;
    let stopWaiting;
    const stopped=new Promise((_,reject)=>{
      stopWaiting=()=>reject(new Error('cancelled'));
      if(sig.aborted)stopWaiting();else sig.addEventListener('abort',stopWaiting,{once:true});
    });
    try{const result=await Promise.race([promise,stopped]);check(op);return result;}
    finally{sig.removeEventListener('abort',stopWaiting);}
  }
  async function open(op,action){
    check(op);
    const media=action.action==='view'||action.action==='segment';
    const expected=action.action==='segment'?SEGMENT_MIME:action.action==='view'?VIEW_MIME:/^application\/json(?:;\s*charset=utf-8)?$/i;
    const started=Promise.resolve(source.post(op.lease,Object.freeze(action),op.cancel.signal)).then(r=>{
      try{
        check(op);
        const type=r.headers.get('content-type'), cache=r.headers.get('cache-control');
        must((media?type===expected:expected.test(type)) &&
          typeof cache==='string'&&/(?:^|,)\s*no-store\s*(?:,|$)/i.test(cache) &&
          r.headers.get('cross-origin-resource-policy')==='same-origin'&&!r.headers.has('content-encoding')&&
          typeof r.body?.destroy==='function'&&typeof r.body[Symbol.asyncIterator]==='function');
        const size=r.headers.get('content-length');
        if(!media)must(typeof size==='string'&&/^[1-9][0-9]*$/.test(size)&&Number(size)<=MAX_JSON);
        else must(size===undefined); // native media is a bounded incremental stream
        if(expected===SEGMENT_MIME){
          const grant=r.headers.get('qfr-grant-tag'),until=r.headers.get('qfr-read-until');
          const now=Date.now(),limit=Number(until)*1000;
          must(r.headers.get('trailer')==='QFR-Segment-Closed'&&
            typeof r.nonce==='string'&&/^[0-9a-f]{64}$/.test(r.nonce)&&
            typeof grant==='string'&&/^[0-9a-f]{64}$/.test(grant)&&!/^0+$/.test(grant)&&
            !op.series.seen.has(grant)&&typeof until==='string'&&/^[1-9][0-9]{0,12}$/.test(until)&&
            positive(limit)&&now<limit&&limit<=now+20_000&&limit<=op.validThrough);
          op.series.seen.add(grant);
          op.mediaEnds=limit;op.mediaUntil=performance.now()+(limit-now);
          op.nonce=r.nonce;op.grant=grant;op.body=r.body;
        }
        op.bodies.add(r.body);
        return {...r,size:media?null:Number(size),stream:r.body[Symbol.asyncIterator]()};
      }catch(e){try{r.body.destroy();}catch(_){}throw e;}
    });
    return until(op,started);
  }
  async function json(op,action){
    const r=await open(op,action);
    try{
      const bytes=new Uint8Array(r.size);let at=0;
      for(;;){
        const {value,done}=await until(op,r.stream.next());
        if(done)break;
        must(value instanceof Uint8Array && value.length>0 && at+value.length<=bytes.length);
        bytes.set(value,at);at+=value.length;
      }
      check(op);must(at===bytes.length);
      return parseReply(bytes,r.nonce,op.lease,action);
    }finally{op.bodies.delete(r.body);r.body.destroy();}
  }
  async function directory(l,after,prevRevision) {
    if(pending||!l||current()!==l)return none;
    stop();const op=begin(l,5500);
    try{
      const data=await json(op,after?{action:'directory',after}:{action:'directory'});
      check(op);
      if(prevRevision&&data.directoryRevision)must(prevRevision===data.directoryRevision);
      const selections=new Map();
      const devices=data.rows.map(d=>{
        const key=slot(),available=d.online&&!d.busy&&data.viewAvailable;
        if(available)selections.set(key,scope(d,l));
        return {id:d.id,name:d.name,platform:d.platform,online:d.online,busy:d.busy,available,slot:key};
      });
      dir={selections,after:data.nextAfter,revision:data.directoryRevision};
      shutdown();
      return {state:'directory',devices,more:data.nextAfter!==null};
    }catch(_){if(pending===op)stop();return none;}
  }
  async function take(op,size,allowEnd=false){
    const out=new Uint8Array(size);
    for(let at=0;at<size;){
      if(!op.rest?.length){
        const {done,value}=await until(op,op.stream.next());
        if(done&&allowEnd&&at===0&&op.last>0n)return null;
        must(!done&&value instanceof Uint8Array&&value.length>0&&value.length<=MAX_FRAME+20);
        op.rest=value;
      }
      const n=Math.min(op.rest.length,size-at);
      out.set(op.rest.subarray(0,n),at);op.rest=op.rest.subarray(n);at+=n;
    }
    return out;
  }
  async function revalidate(op,strictDeadline=true){
    check(op);
    const verified=await json(op,{action:'revalidate',deviceId:op.scope.id});
    check(op);
    must(matches(op.scope,verified)&&(!op.series||!strictDeadline||verified.valid_until_unix===op.scope.valid_until_unix));
    op.validThrough=Math.min(op.validThrough,verified.valid_until_unix*1000);
    check(op);
  }
  function retired(op){
    // Bare EOF, a stale receipt, or a lost connection is never a renewal.
    const t=op.body.rawTrailers;
    must(op.painted&&op.last>0n&&op.body.complete===true&&op.body.readableEnded===true&&
      !op.body.aborted&&Array.isArray(t)&&t.length===2&&t[0].toLowerCase()==='qfr-segment-closed'&&
      t[1]===op.nonce+'.'+op.grant+'.'+op.last.toString());
    check(op);
    if(op.series.count>=MAX_SEGMENTS){stop();return {state:'ended'};}
    // Renderer owes a clear acknowledgement. Issue no further request first.
    op.series.previous=createHash('sha256').update(t[1]).digest('hex');
    op.awaitingClear=true;op.turn=slot();
    return {state:'renewing',turn:op.turn};
  }
  async function restart(op){
    try{
      check(op);must(op.awaitingClear);op.awaitingClear=false;
      const fresh=await json(op,{action:'revalidate',deviceId:op.scope.id});
      check(op);must(matches(op.scope,fresh));
      // No authority increment by the client. The server attests a newly
      // verified policy deadline while both previous proofs are still live.
      const s=op.series,l=op.lease;
      shutdown();
      return start(fresh,l,fresh.valid_until_unix*1000,s);
    }catch(_){if(pending===op)stop();return none;}
  }
  async function readFrame(op){
    try{
      check(op);
      const header=await take(op,20,true);check(op);
      if(!header){
        if(op.series)return retired(op);
        stop();return {state:'ended'};
      }
      const data=new DataView(header.buffer);
      const seq=data.getBigUint64(4),width=data.getUint32(12),height=data.getUint32(16);
      must(data.getUint32(0)===0x51465631&&seq>op.last&&seq<=BigInt(Number.MAX_SAFE_INTEGER)&&
        width>=1&&width<=960&&height>=1&&height<=540);
      const pixels=await take(op,width*height*4);
      check(op);
      // The view wire sends pixels, not a login or scope receipt. Revalidate
      // again after the first full raster to cover the window between native
      // preflight and opening the TLS stream. The server gates each later frame.
      // The isolated series revalidates even a later locally buffered frame
      // before presenting it. A rollover may already have committed the next
      // expiry, but it never stretches this segment's existing deadline.
      if(!op.last||op.series)await revalidate(op,!op.last);
      check(op);
      op.last=seq;op.turn=slot();
      return {state:'frame',id:op.scope.id,width,height,pixels,turn:op.turn};
    }catch(_){if(pending===op)stop();return none;}
  }
  async function start(s,l,cap=s.valid_until_unix*1000,chain=null){
    if(pending||!l||l!==current()||Date.now()>=cap){stop();return none;}
    if(bounded&&!chain)chain=series(l);
    const limit=bounded?Math.min(20000,chain.until-performance.now(),chain.end-Date.now(),cap-Date.now()):20000;
    if(limit<=0){stop();return none;}
    dir=null;const op=begin(l,limit);op.scope=s;op.validThrough=cap;
    try{
      if(bounded){
        op.series=chain;op.permissionUntil=performance.now()+cap-Date.now();
        must(++chain.count<=MAX_SEGMENTS);check(op);
      }
      if(!bounded||chain.count===1)await revalidate(op);
      const response=await open(op,bounded?
        {action:'segment',deviceId:s.id,bindingRevision:s.binding_revision,
          accessRevision:s.access_revision,previous:chain.previous,validUntil:s.valid_until_unix}:{action:'view',deviceId:s.id});
      check(op);op.stream=response.stream;
      return readFrame(op);
    }catch(_){if(pending===op)stop();return none;}
  }
  function hide(){
    const op=pending;
    if(!bounded && op?.painted && current()===op.lease && performance.now()<op.deadline && Date.now()<op.validThrough){
      suspended={lease:op.lease,scope:op.scope,validThrough:op.validThrough,until:op.deadline};
      shutdown();return true;
    }
    stop();return false;
  }
  return Object.freeze({
    list:()=>directory(current(),null,null),
    next:()=>dir?.after ? directory(lease,dir.after,dir.revision):none,
    view(k){
      const s=dir?.selections.get(k);
      return s?start(s,lease):none;
    },
    pull(cursor){
      const op=pending;
      if(!op?.turn||op.turn!==cursor)return none;
      op.turn=null;
      if(op.awaitingClear)return restart(op);
      op.painted=true;
      return readFrame(op);
    },
    resume(){
      const s=suspended;suspended=null;
      // No cached native stream or Web continuation. Only the original
      // current logical login/permission can attempt one fresh connection.
      return s&&performance.now()<s.until?start(s.scope,s.lease,s.validThrough):none;
    },
    hide,stop,dispose,
  });
}
module.exports={createViewer};
