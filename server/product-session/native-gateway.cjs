'use strict';

// Opt-in strictly native auth adapter. Not a browser cookie translator, login
// or token issuer, transport bootstrap, or generic remote operation endpoint.
// Only a separately provisioned Software-only subprocess transport can open
// media. Missing native worker and identity source stay unavailable.
const {KeyObject}=require('node:crypto');
const {sha,checkId,fields,requireTrue,sync}=require('./local-authority-wire.cjs');
const {createSignedAuthorityPorts}=require('./signed-authority-ports.cjs');
const {createVerifiedAccountSource}=require('./authority-boundary.cjs');
const {bindNativeReplayGuard}=require('./native-replay-guard.cjs');
const {bindSoftwareReadonlyProcessTransport}=require('./readonly-worker.cjs');
const {once}=require('node:events');
const {NATIVE_PATH,AUDIENCE,SCHEMA,MAX_BODY,signedLease,verifyRequest,action}=require('./native-wire.cjs');

const PRODUCTION='https://app.qfremote.top';
const MAX_PENDING=12,PAGE_SIZE=32,DEADLINE_MS=5500;
const VIEWS_MAX=4,VIEW_DEADLINE_MS=20_000,CHECK_MS=200,PULL_MS=4500,CLOSE_MS=1400;
const VIEW_MIME='application/vnd.qfr.view-rgba.v1';
const SEGMENT_MIME='application/vnd.qfr.segment-rgba.v1',CUT_AFTER_MS=6700;
const SERIES_MS=75_000,MAX_SEGMENTS=12,LOGIN_TICKET_LIMIT_MS=90_000;
const LIVE_FIELDS=['token_id','subject','audience','application','channel','expires_at_ms','proof_key_sha256','account_id','login_id','login_generation'];
const DECISION_FIELDS=['account_id','login_id','login_generation','binding_revision','session_expires_at','device_id','capabilities'];
const IDENT=['account_id','login_id','login_generation'];
const same=(a,b,names)=>names.every(k=>a[k]===b[k]);
const labels=x=>typeof x==='string'&&x.length>0&&x.length<=128&&x===x.trim()&&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(x);
const loopback=s=>s==='127.0.0.1'||s==='::ffff:127.0.0.1';
const faults=Object.freeze({
  bad:[400,'BAD_REQUEST'],
  auth:[401,'NATIVE_AUTH_REQUIRED'],
  denied:[403,'NATIVE_ACCESS_DENIED'],
  body:[413,'BODY_TOO_LARGE'],
  unavailable:[503,'NATIVE_AUTHORITY_UNAVAILABLE'],
  noView:[503,'NATIVE_VIEW_UNAVAILABLE'],
});
const fail=t=>{throw faults[t];};
const check=(result,t)=>{if(!result)fail(t);};

function requireNativeTransport(req,mode,host) {
  const headers=req.headersDistinct,method=req.method;
  check(method==='POST'&&req.url===NATIVE_PATH,'bad');
  check(req.socket.encrypted===true&&(!mode||mode==='production'||loopback(req.socket.remoteAddress)),'denied');
  check(headers?.host?.length===1&&headers.host[0]===host,'denied');
  for(const k of Object.keys(headers)) {
    // Native clients do not use an iframe, fetch/CORS, WebSocket, forwarded
    // identity, old browser Cookie or previous Web-only continuity handles.
    if(/^(?:origin|referer|cookie2?|forwarded|upgrade|x-forwarded-.*|sec-.*|x-qfr-view-.*|x-qfr-native-(?!proof$).*)$/i.test(k))
      fail('denied');
  }
  check(headers.authorization?.length===1&&headers['x-qfr-native-proof']?.length===1,'auth');
  return headers;
}
async function boundedBody(req,headers,signal) {
  const one=headers['content-length'];
  const type=headers['content-type'];
  check(one?.length===1&&/^(?:[1-9][0-9]{0,8})$/.test(one[0])&&type?.length===1&&
    /^application\/json(?:;\s*charset=utf-8)?$/i.test(type[0])&&
    !headers['content-encoding']&&!headers['transfer-encoding']&&!headers.expect&&!headers.trailer,'bad');
  const expected=Number(one[0]);
  check(expected<=MAX_BODY,'body');
  const list=[];let got=0;
  const destroy=()=>req.destroy();
  signal.addEventListener('abort',destroy,{once:true});
  try {
    for await(const c of req) {
      got+=c.length;check(got<=MAX_BODY,'body');list.push(c);
    }
  }finally{signal.removeEventListener('abort',destroy);}
  check(req.complete&&got===expected&&!signal.aborted,'bad');
  return Buffer.concat(list);
}
function waitFor(promise,signal) {
  if(signal.aborted){Promise.resolve(promise).catch(()=>{});return Promise.reject(faults.unavailable);}
  let stopped;
  const cancel=new Promise((_,reject)=>{
    stopped=()=>reject(faults.unavailable);
    signal.addEventListener('abort',stopped,{once:true});
  });
  return Promise.race([promise,cancel]).finally(()=>signal.removeEventListener('abort',stopped));
}
function metadata(input,selected) {
  const card=fields(input,['id','name','platform','online','busy','capabilities']);
  check(card.id===selected&&labels(card.name)&&labels(card.platform)&&typeof card.online==='boolean'&&
    typeof card.busy==='boolean'&&Array.isArray(card.capabilities)&&
    card.capabilities.length===1&&card.capabilities[0]==='ViewDesktop','unavailable');
  return {id:card.id,name:card.name,platform:card.platform,online:card.online,busy:card.busy};
}

function frameRecord(raw,last) {
  let f;
  try{f=fields(raw,['relayId','generation','sequence','width','height','rgba']);}catch{fail('noView');}
  check(typeof f.relayId==='string'&&/^(?!0{32}$)[a-f0-9]{32}$/.test(f.relayId)&&f.generation===1&&
    Number.isSafeInteger(f.sequence)&&f.sequence>0&&(!last||last.relayId===f.relayId&&last.sequence<f.sequence)&&
    Number.isSafeInteger(f.width)&&f.width>0&&f.width<=960&&Number.isSafeInteger(f.height)&&f.height>0&&f.height<=540&&
    Buffer.isBuffer(f.rgba)&&f.rgba.length===f.width*f.height*4,'noView');
  const out=Buffer.allocUnsafe(20+f.rgba.length);
  out.write('QFV1');out.writeBigUInt64BE(BigInt(f.sequence),4);
  out.writeUInt32BE(f.width,12);out.writeUInt32BE(f.height,16);f.rgba.copy(out,20);
  return {out,relayId:f.relayId,sequence:f.sequence};
}

function createProductNativeGateway(cfg) {
  try {
    const {mode,origin,issuer,deployment,publicKey,readNativeSession,fetchSelected,verifierConfig}=cfg;
    checkId(issuer);checkId(deployment);
    requireTrue(!/^fixture-/i.test(issuer) && !/^fixture-/i.test(deployment));
    requireTrue((mode==='production'&&origin===PRODUCTION)||
      (mode==='isolated'&&typeof origin==='string'&&/^https:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)));
    requireTrue(URL.canParse(origin)&&new URL(origin).origin===origin&&typeof readNativeSession==='function'&&
      typeof fetchSelected==='function'&&readNativeSession!==fetchSelected&&publicKey instanceof KeyObject&&
      publicKey.type==='public'&&publicKey.asymmetricKeyType==='ed25519'&&
      verifierConfig?.channel==='software'&&verifierConfig.deployment===deployment&&
      !Object.values(verifierConfig.pins).includes(issuer));
    const digest=sha(publicKey.export({type:'spki',format:'der'}));
    const original=verifierConfig.keyByRole;
    requireTrue(Object.values(original).every(k=>k instanceof KeyObject &&
      sha(k.export({type:'spki',format:'der'}))!==digest));
    const trust=Object.freeze({mode,origin,issuer,deployment,publicKey});
    const used=bindNativeReplayGuard(cfg.replay,trust);
    const authority=createSignedAuthorityPorts(verifierConfig);
    requireTrue(authority);
    const p=authority.ports, host=new URL(origin).host;
    const softwareOpen=bindSoftwareReadonlyProcessTransport(cfg.softwareView);
    const {validateLiveBinding}=cfg;
    if(softwareOpen&&mode==='production')requireTrue(typeof validateLiveBinding==='function');
    const viewing=new Set();
    // Local proof-of-concept only. The product configuration cannot enable it.
    const publish=mode==='isolated'&&cfg.isolatedWindowsSegments===true&&
      typeof cfg.publishIsolatedProjection==='function'?cfg.publishIsolatedProjection:null;
    const spent=new Map(),chains=new Map();
    // One in-process series per original Windows credential. Never a bearer
    // token: every action still requires the pinned, signed login, a fresh
    // device proof and a new authoritative decision, not merely this hash.
    function claimSeries(c,a){
      const wall=Date.now(),mono=performance.now(),key=sha(c.token_id);
      for(const [id,old] of chains)if(old.purge<=mono&&old.expires<=wall)chains.delete(id);
      const holder=sha(JSON.stringify(c));
      const scope=sha(JSON.stringify([a.deviceId,a.accessRevision,a.bindingRevision]));
      let active=chains.get(key);
      if(!active){
        check(a.previous===null&&chains.size<256,'denied');
        const expires=c.expires_at_unix*1000,end=Math.min(expires,wall+SERIES_MS);
        active={holder,scope,wall,end,mono,until:mono+(end-wall),purge:mono+LOGIN_TICKET_LIMIT_MS,expires,count:0,seen:new Set()};
        chains.set(key,active);
      }else{
        check(active.holder===holder&&active.scope===scope&&active.previous&&active.previous===a.previous&&
          active.valid===a.validUntil&&wall<active.continueUntil&&mono<active.continueMono,'denied');
      }
      check(active.count<MAX_SEGMENTS&&wall>=active.wall&&wall<active.end&&mono>=active.mono&&mono<active.until,'denied');
      active.count++;active.previous=null;
      return active;
    }
    function acceptSegment(chain,{tag,until}){
      const now=performance.now();
      for(const [key,end] of spent)if(end<=now)spent.delete(key);
      if(spent.size>=256||spent.has(tag)||chain.seen.has(tag)||chain.seen.size>=MAX_SEGMENTS||p.clock()>=until)return false;
      chain.seen.add(tag);
      spent.set(tag,now+VIEW_DEADLINE_MS);
      return true;
    }
    let pending=0;

    function current(claims,signal) {
      check(!signal.aborted,'unavailable');
      const t=p.clock();
      check(claims.issued_at_unix<=t&&claims.expires_at_unix>t,'auth');
      // This is an explicit connection to the authenticated software login
      // provider. It MUST attest the open native generation and ticket id;
      // the snapshot cannot supply this condition about itself.
      let live,handle;
      try{
        live=fields(sync(readNativeSession(claims.session_hash)),LIVE_FIELDS);
        check(same(live,claims,[...IDENT,'token_id','audience','application','channel'])&&labels(live.subject)&&
          live.proof_key_sha256===sha(Buffer.from(claims.proof_key,'base64url'))&&
          Number.isSafeInteger(live.expires_at_ms)&&live.expires_at_ms>=claims.expires_at_unix*1000&&
          live.expires_at_ms>Date.now(),'auth');
        handle=p.resolveVerifiedLogin(Object.freeze({sessionHash:claims.session_hash,subject:live.subject,
          expiresAtMs:live.expires_at_ms}),t);
      }catch{fail('auth');}
      check(handle&&same(claims,handle,IDENT),'auth');
      return {...handle,expires_at_ms:live.expires_at_ms};
    }
    function page(ctx,after) {
      const list=p.readBindingPage(ctx.loginHandle,after,PAGE_SIZE);
      check(list&&same(list,ctx,IDENT)&&Number.isSafeInteger(list.revision)&&list.revision>0&&
        Array.isArray(list.ids)&&list.ids.length<=PAGE_SIZE&&typeof list.hasMore==='boolean'&&
        (!list.hasMore||list.ids.length===PAGE_SIZE),'unavailable');
      let tail=after;
      for(const id of list.ids){checkId(id);check(tail===null||id>tail,'unavailable');tail=id;}
      return {revision:list.revision,ids:[...list.ids],nextAfter:list.hasMore?tail:null};
    }
    function permission(ctx,id,claims) {
      if(validateLiveBinding!==undefined)
        check(sync(validateLiveBinding(ctx.account_id,id))===true,'denied');
      let checkpoint;
      const source=createVerifiedAccountSource(authority.pins,{
        clock:p.clock,readVerifiedGrant:p.readVerifiedGrant,
        readCheckpoint(...args){checkpoint=p.readCheckpoint(...args);return checkpoint;}
      });
      const decision=source.resolve(id,{loginHandle:ctx.loginHandle,channel:'software'});
      if(!decision.ok) fail(decision.code==='SOURCE_UNAVAILABLE'?'unavailable':'denied');
      const a=fields(decision.verified_access,DECISION_FIELDS);
      check(checkpoint&&same(a,ctx,IDENT)&&a.device_id===id&&a.capabilities.length===1&&
        a.capabilities[0]==='ViewDesktop','denied');
      const session_expires_at=Math.min(a.session_expires_at,claims.expires_at_unix,Math.floor(ctx.expires_at_ms/1000));
      check(session_expires_at>p.clock(),'auth');
      const access=Object.freeze({...a,session_expires_at,capabilities:Object.freeze(['ViewDesktop'])});
      return {access,observed:checkpoint.observed_at_unix,mapping:checkpoint.mapping_revision,license:checkpoint.license_revision,
        revocation:checkpoint.revocation_sequence};
    }
    function scope(access,id,directoryRevision) {
      return {id,binding_revision:access.access.binding_revision,
        access_revision:[access.mapping,access.license,access.revocation,directoryRevision].join('.'),
        valid_until_unix:access.access.session_expires_at};
    }
    function sameAccess(a,b) {
      return same(a,b,['mapping','license','revocation']) &&
        same(a.access,b.access,[...IDENT,'device_id','binding_revision','session_expires_at']);
    }
    function leaseInfo(c,ctx) {
      return Object.fromEntries([...IDENT.map(k=>[k,c[k]]),
        ['expires_at_ms',Math.min(c.expires_at_unix*1000,ctx.expires_at_ms)]]);
    }
    async function softwareView(c,id,anchor,revision,parent,res,nonce=null,chain=null) {
      const bounded=nonce!==null;
      const start=performance.now(),wall=Date.now();
      let media=null,planned=false;
      function seriesAlive(){
        const m=performance.now(),w=Date.now();
        check(m>=chain.mono&&m<chain.until&&w>=chain.wall&&w<chain.end,'noView');
        chain.mono=m;chain.wall=w;
      }
      // One active worker per signed login. Binding quota is independent of
      // the server's login admission and this instance's worker capacity.
      const viewKey=c.session_hash;
      check(softwareOpen&&viewing.size<VIEWS_MAX&&!viewing.has(viewKey),'noView');
      viewing.add(viewKey);
      const controller=new AbortController();
      const signal=AbortSignal.any([parent,controller.signal]);
      let timer=null,resource=null,last=null,closing=null;
      function close(v){
        if(!v||typeof v.close!=='function')return Promise.resolve();
        if(!closing)closing=(async()=>{
          try{return await waitFor(Promise.resolve().then(()=>v.close()),AbortSignal.timeout(CLOSE_MS))===true;}
          catch{return false;}
        })();
        return closing;
      }
      function checked(){
        check(!signal.aborted&&!res.destroyed&&!res.writableEnded,'noView');
        if(bounded){
          seriesAlive();
          const age=performance.now()-start;
          check(age>=0&&age<VIEW_DEADLINE_MS&&Date.now()>=wall&&
            (!media||(p.clock()<media.until&&wall+age<media.until*1000)),'noView');
        }
        const live=current(c,signal), granted=permission(live,id,c);
        check(sameAccess(anchor,granted)&&page(live,null).revision===revision,'denied');
        return {live,granted};
      }
      try{
        const opening=Promise.resolve().then(()=>{
          const {live,granted}=checked();
          return softwareOpen(Object.freeze({
            account_id:live.account_id,login_id:live.login_id,login_generation:live.login_generation,
            channel:'software',loginHandle:live.loginHandle
          }),granted.access,Object.freeze({...(bounded?{acceptSegment:grant=>acceptSegment(chain,grant)}:{}),channel:'software',signal,mappingRevision:granted.mapping,
            directoryRevision:revision,licenseRevision:granted.license,revocationSequence:granted.revocation}));
        }).then(async opened=>{
          if(signal.aborted){await close(opened);fail('noView');}
          return opened;
        });
        timer=setInterval(()=>{try{checked();}catch(error){controller.abort(error);}},CHECK_MS);
        timer.unref();
        resource=await waitFor(opening,signal);
        check(resource&&typeof resource.next==='function'&&typeof resource.close==='function','noView');
        if(bounded){
          media=resource.grant;
          check(media&&spent.has(media.tag)&&media.until>p.clock(),'noView');
        }
        for(;;){
          checked();
          const pull=AbortSignal.any([signal,AbortSignal.timeout(PULL_MS)]);
          const actual=await waitFor(Promise.resolve().then(()=>{checked();return resource.next(pull);}),pull);
          if(actual===null){checked();if(!last||bounded)fail('noView');break;}
          const frame=frameRecord(actual,last);
          checked(); // final current authority. No await before writing complete pixels.
          if(!last)res.writeHead(200,{'Content-Type':bounded?SEGMENT_MIME:VIEW_MIME,
            ...(bounded?{'QFR-Read-Until':String(media.until),'QFR-Grant-Tag':media.tag,'Trailer':'QFR-Segment-Closed'}:{}),
            'Cache-Control':'no-store, private',
            'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Accel-Buffering':'no'});
          const ready=res.write(frame.out);
          last={sequence:frame.sequence,relayId:frame.relayId};
          if(!ready)await waitFor(once(res,'drain',{signal:pull}),pull);
          if(bounded&&performance.now()-start>=CUT_AFTER_MS){planned=true;break;}
        }
        if(planned){
          checked();
          // A positive transition requires a successful bound Rust close and
          // subprocess exit. EOF, timeouts and killed workers get no trailer.
          const retired=await close(resource);
          check(retired,'noView');checked();
          if(timer){clearInterval(timer);timer=null;}
          // The publisher is a separate trusted provider. It cannot create a
          // login, loosen the original lease, or attest its own success here.
          check(sync(publish(c.session_hash))===true,'noView');
          const live=current(c,signal),fresh=permission(live,id,c);
          const prior=scope(anchor,id,revision),next=scope(fresh,id,page(live,null).revision);
          seriesAlive();
          check(fresh.observed>anchor.observed&&same(prior,next,['id','binding_revision','access_revision'])&&
            p.clock()<prior.valid_until_unix&&p.clock()<media.until&&
            performance.now()-start<VIEW_DEADLINE_MS&&wall+performance.now()-start<media.until*1000&&
            !signal.aborted&&!res.destroyed&&!res.writableEnded,'noView');
          const receipt=nonce+'.'+media.tag+'.'+last.sequence;
          chain.previous=sha(receipt);chain.valid=next.valid_until_unix;
          chain.continueUntil=Math.min(prior.valid_until_unix,media.until)*1000;
          chain.continueMono=start+(chain.continueUntil-wall);
          res.addTrailers({'QFR-Segment-Closed':receipt});
        }
      }catch(e){
        // A timer may race the final frame pull. Preserve a real binding
        // denial instead of recategorizing the abort as a worker outage.
        if(!res.headersSent&&Object.values(faults).includes(signal.reason))throw signal.reason;
        if(!res.headersSent)throw Object.values(faults).includes(e)?e:faults.noView;
        // Do not send JSON or a terminal success in a revoked raster stream.
        res.destroy();
      }finally{
        if(timer)clearInterval(timer);
        controller.abort();
        const clean=await close(resource);
        // On unconfirmed exit, fail closed for the remaining lifetime of
        // any possible 20s worker. Never overlap a late-closing subprocess.
        if(bounded&&resource&&!clean){
          const unlock=setTimeout(()=>viewing.delete(viewKey),VIEW_DEADLINE_MS);
          unlock.unref();
        }else viewing.delete(viewKey);
      }
      if(!res.destroyed&&!res.writableEnded)res.end();
    }
    async function perform(c,a,requestNonce,signal,send,res) {
      if(a.action==='segment')check(publish&&c.application==='windows','denied');
      const start=current(c,signal);
      const response={ok:true,schema:SCHEMA,audience:AUDIENCE,channel:'software',request_nonce:requestNonce,
        login:leaseInfo(c,start),view_available:softwareOpen!==null};
      if(a.action==='identify') return send(200,response);
      if(a.action==='plan'){
        // A short-lived display hint only. It grants no operation or admission.
        check(c.application==='android'&&typeof cfg.readNativePlan==='function','denied');
        const state=sync(cfg.readNativePlan(c.account_id));
        check(state&&typeof state.proActive==='boolean','unavailable');
        const end=state.permanent===true?response.login.expires_at_ms:state.proUntil;
        const pro_until_ms=state.proActive===true&&Number.isSafeInteger(end)&&end>Date.now()?
          Math.min(response.login.expires_at_ms,end):null;
        current(c,signal);
        return send(200,{...response,pro_until_ms});
      }
      if(a.action!=='directory'){
        const checkBefore=permission(start,a.deviceId,c);
        const version=page(start,null).revision;
        const end=current(c,signal);
        const checkEnd=permission(end,a.deviceId,c);
        check(sameAccess(checkBefore,checkEnd)&&page(end,null).revision===version,'denied');
        if(a.action==='segment'){
          const verified=scope(checkEnd,a.deviceId,version);
          check(a.accessRevision===verified.access_revision&&a.bindingRevision===verified.binding_revision&&
            a.validUntil===verified.valid_until_unix,'denied');
          return softwareView(c,a.deviceId,checkEnd,version,signal,res,requestNonce,claimSeries(c,a));
        }
        if(a.action==='view') return softwareView(c,a.deviceId,checkEnd,version,signal,res);
        return send(200,{...response,device:scope(checkEnd,a.deviceId,version)});
      }
      const after=a.after??null, list=page(start,after),deviceRows=new Map(),accessById=new Map();
      for(const id of list.ids){
        const active=current(c,signal);
        check(active.expires_at_ms===start.expires_at_ms,'auth');
        const access=permission(active,id,c);
        const reply=await waitFor(Promise.resolve().then(()=>{
          const locked=current(c,signal);
          const fresh=permission(locked,id,c);
          check(sameAccess(access,fresh),'denied');
          const login=Object.freeze({account_id:locked.account_id,login_id:locked.login_id,login_generation:locked.login_generation,
            channel:'software',loginHandle:locked.loginHandle});
          return fetchSelected(login,fresh.access,{signal});
        }),signal);
        const fresh=permission(current(c,signal),id,c);
        check(sameAccess(access,fresh),'denied');
        deviceRows.set(id,metadata(reply,id));
        accessById.set(id,access);
      }
      const end=current(c,signal), confirmed=page(end,after);
      check(end.expires_at_ms===start.expires_at_ms&&Object.is(confirmed.revision,list.revision)&&
        confirmed.nextAfter===list.nextAfter&&confirmed.ids.length===list.ids.length&&
        confirmed.ids.every((id,i)=>id===list.ids[i]),'denied');
      const devices=list.ids.map(id=>{
        const row=permission(end,id,c);
        check(sameAccess(row,accessById.get(id)),'denied');
        return {...deviceRows.get(id),...scope(row,id,list.revision)};
      });
      check(!signal.aborted&&c.expires_at_unix>p.clock(),'auth');
      return send(200,{...response,devices,nextAfter:list.nextAfter});
    }

    async function handle(req,res){
      const send=(code,value)=>{
        if(res.writableEnded||res.destroyed)return;
        const body=Buffer.from(JSON.stringify(value));
        res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store, private',
          'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Content-Length':body.length});
        res.end(body);
      };
      const cancel=new AbortController();
      const ingress=AbortSignal.any([cancel.signal,AbortSignal.timeout(DEADLINE_MS)]);
      const gone=()=>cancel.abort();
      res.once('close',gone);
      let counted=false;
      try{
        const headers=requireNativeTransport(req,mode,host);
        check(pending<MAX_PENDING,'unavailable');
        pending++;counted=true;
        const body=await boundedBody(req,headers,ingress);
        let a,lease,n;
        try{a=action(body);}catch{fail('bad');}
        const signal=(a.action==='view'||a.action==='segment')?AbortSignal.any([cancel.signal,AbortSignal.timeout(VIEW_DEADLINE_MS)]):ingress;
        const t=p.clock();
        try {
          lease=signedLease(headers.authorization[0],trust,t);
          n=verifyRequest(headers['x-qfr-native-proof'][0],body,lease,trust,t);
        }catch{fail('auth');}
        const c=lease.claims;
        // Resolve trusted current login BEFORE consuming nonce storage, so a
        // correctly signed but dead ticket cannot fill the replay fence.
        current(c,signal);
        check(sync(used(sha(c.token_id+'\n'+n),c.expires_at_unix,p.clock()))===true,'auth');
        await perform(c,a,n,signal,send,res);
      }catch(error){
        const [status,code]=Object.values(faults).includes(error)?error:faults.unavailable;
        send(status,{ok:false,code});
      }finally{
        if(counted)pending--;
        res.off('close',gone);cancel.abort();
      }
    }
    return Object.freeze({handle});
  }catch{return null;}
}
module.exports={NATIVE_PATH,createProductNativeGateway};
