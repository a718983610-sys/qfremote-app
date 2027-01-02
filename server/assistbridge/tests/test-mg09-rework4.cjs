'use strict';
// R4 new tests only. Reuse immutable R3 fixture definitions, not its main runner
// or assertions. The original complete R3 suite is separately rerun unchanged.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),{EventEmitter}=require('node:events');
const file=path.join(__dirname,'test-mg09-rework3-strict.cjs'),source=fs.readFileSync(file,'utf8');
const cut=source.indexOf('// Main.');assert(cut>0);
const fixture=new Module(file,module);fixture.filename=file;fixture.paths=Module._nodeModulePaths(__dirname);
fixture._compile(source.slice(0,cut)+"\nmodule.exports={makeBridge,stopBridge,openAcked,httpReq,makeKvm,makeRefreshKvm,waitFor,readAudit,monoMs,resolveRefreshWaiter,NODE,NODE2};",file);
const H=fixture.exports;const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const OUT=process.env.MG09_R4_EVIDENCE;const evidence=(id,v)=>{if(OUT){fs.mkdirSync(OUT,{recursive:true});fs.writeFileSync(path.join(OUT,id+'.json'),JSON.stringify(v,null,2)+'\n');}};
async function withBridge(fn){const b=await H.makeBridge();b.bridge.cfg.closeTimeoutMs=25;try{return await fn(b);}finally{await H.stopBridge(b);}}
function session(b,id,node,kvm,generation=1){return {id,nodeId:node,generation,kvm,counters:{},_timeline:{},state:'live'};}
function lookup(b,s){return b.bridge._resourceFences?.get(b.bridge._resourceFenceKey?.(s)) || (b.bridge._fence?.sessionId===s.id?b.bridge._fence:null);}
async function close(b,s,reason='manual-close'){b.bridge.session=s;return b.bridge._closeSession(reason,s);}
function pending(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function healthCount(b,node){return b.bridge._recovery.get(node)?.failures.length||0;}

test('F01-I01-I02-F02-V01-V04-V05-other-device-does-not-release-A',()=>withBridge(async b=>{
 let calls=0;const a=session(b,'a',H.NODE,{close(){calls++;return new Promise(()=>{});}});await close(b,a);
 const ref=lookup(b,a);assert.equal(ref.state,'UNKNOWN');const before=ref.proof;
 b.holder.factory=()=>H.makeKvm();const opened=await H.openAcked(b,{nodeId:H.NODE2,token:b.tokenNode2});assert.equal(opened.status,200);const bs=b.bridge.session;
 await b.bridge._closeSession('manual-close',bs);assert.equal(lookup(b,bs).state,'RELEASED');
 assert.equal(lookup(b,a),ref,'A responsibility must survive B open and successful close');assert.equal(ref.proof,before);assert.equal(ref.state,'UNKNOWN');
 const refused=await H.openAcked(b,{nodeId:H.NODE});assert.equal(refused.status,409);assert.equal(refused.json.error,'resource-isolation-unproven');assert.equal(calls,1);
 evidence('F01-other-normal',{A:ref.state,B:lookup(b,bs).state,refusal:refused.json.error});
}));
test('F01-I05-F02-V02-V03-two-unresolved-allow-unrelated-C',()=>withBridge(async b=>{
 const a=session(b,'a',H.NODE,{close:()=>Promise.reject(Error('synthetic reject'))});await close(b,a,'open-failed');assert.equal(lookup(b,a).state,'CLEANUP_FAILED');assert.equal(healthCount(b,H.NODE),1);
 const bb=session(b,'b',H.NODE2,{close(){throw Error('synthetic synchronous close failure');}});await close(b,bb,'open-failed');
 assert.equal(lookup(b,a).state,'CLEANUP_FAILED');assert.equal(lookup(b,bb).state,'CLEANUP_FAILED','sync throw must preserve resource responsibility');assert.equal(healthCount(b,H.NODE2),1);
  const c='node//UNRELATED123456';b.bridge.cfg.whitelist.push(c);const made=b.bridge.tokens.constructor.generate('assistant',{boundNodeId:c,expiresAt:Date.now()+3600000});b.bridge.tokens.add(made.record);b.holder.factory=()=>H.makeKvm();assert.equal((await H.openAcked(b,{nodeId:c,token:made.plaintext})).status,200);
 evidence('F02-sync-async',{A:lookup(b,a).state,B:lookup(b,bb).state,countA:healthCount(b,H.NODE),countB:healthCount(b,H.NODE2),C:b.bridge.session.nodeId});
}));
test('F01-I03-I04-I06-F02-V06-V07-old-settlement-scoped-and-monotone',()=>withBridge(async b=>{
 const late=pending();const a=session(b,'a',H.NODE,{close:()=>late.promise});const closing=close(b,a,'open-timeout');assert.equal(b.bridge._closeSession('open-timeout',a),a._closePromise);await closing;
 const f=lookup(b,a);assert.equal(f.state,'UNKNOWN');await sleep(50);assert.equal(f.state,'UNKNOWN','time alone is not release evidence');
 const newer=session(b,'new-a',H.NODE,{close:()=>new Promise(()=>{})},2);await close(b,newer);const newerFence=lookup(b,newer);
 late.resolve();await sleep(0);assert.equal(f.state,'RELEASED','late original completion must settle original resource');assert.equal(newerFence.state,'UNKNOWN');
 b.bridge._noteLateCloseSettled(a,'rejected',Error('duplicate'));assert.equal(f.state,'RELEASED');assert.equal(newerFence.state,'UNKNOWN');assert.equal(healthCount(b,H.NODE),1);
 evidence('F02-late-and-duplicate',{old:f.state,newer:newerFence.state,health:healthCount(b,H.NODE)});
}));
test('F02-fenced-and-failed-terminal-never-downgraded-by-late-result',()=>withBridge(async b=>{
 for(const [name,destroyed] of [['fenced',true],['unknown',false]]){
  const d=pending(),s=session(b,name,H.NODE,{close:()=>d.promise,isTransportDestroyed:()=>destroyed});await close(b,s);const f=lookup(b,s);
  d.reject(Error('late rejection'));await sleep(0);assert.equal(f.state,destroyed?'FENCED':'CLEANUP_FAILED');b.bridge._noteLateCloseSettled(s,'resolved');assert.equal(f.state,destroyed?'FENCED':'CLEANUP_FAILED');
 }
}));
test('F01-capacity-retains-unknown-and-reclaims-only-released',()=>withBridge(async b=>{
 const release=pending();for(let i=0;i<256;i++){const s=session(b,'cap-'+i,'node//SYNTHETIC'+i,{close:()=>i===0?release.promise:new Promise(()=>{})},i);await close(b,s);}
 const original=b.bridge._resourceFences?.size;assert.equal(original,256,'all unresolved actual close responsibilities must remain');
 b.holder.factory=()=>H.makeKvm();const r=await H.openAcked(b);assert.equal(r.status,409);assert.equal(r.json.error,'resource-fence-capacity-review');assert.equal(b.bridge._resourceFences.size,256);
 release.resolve();await sleep(0);assert.equal([...b.bridge._resourceFences.values()][0].state,'RELEASED');
 assert.equal((await H.openAcked(b)).status,200);assert.equal(b.bridge._resourceFences.size,255);assert.equal([...b.bridge._resourceFences.values()].filter(f=>f.state==='UNKNOWN').length,255);
 evidence('F01-capacity',{before:original,refusal:r.json.error,remainingUnknown:255});
}));

// Real KvmSession refresh + real WS.sendBinary; only the socket is controlled.
class Socket extends EventEmitter{constructor(mode){super();this.mode=mode;this.destroyed=false;this.writableLength=0;this.calls=[];}write(buf,cb){this.calls.push({buf,cb});if(this.mode==='accepted'&&cb)queueMicrotask(()=>cb());return true;}destroy(){this.destroyed=true;this.emit('close');}end(){this.destroy();}}
function realRefresh(b,mode){
 const {WS}=require(path.join(b.run,'src/ws-client'));const socket=new Socket(mode),k=H.makeRefreshKvm(b.KvmSession);
 k.relay=new WS(socket,Buffer.alloc(0),{pingEnabled:false});k.tiles=new Map([['0,0',{}]]);k._lastTileMono=H.monoMs()-3000;k.settle=b.KvmSession.prototype.settle.bind(k);
 return {k,socket};
}
for(const location of ['send-pending','hard-deadline','verification','post-settle','shared','late-reject'])test('F03-real-opening-six-stages-'+location,()=>withBridge(async b=>{
 const {k,socket}=realRefresh(b,['send-pending','hard-deadline'].includes(location)?'pending':'accepted');const stages=[];let shared=null;
 if(location==='shared'){shared=k.refresh({verifyTimeoutMs:3000});await H.waitFor(()=>k._refreshWaiters.length===1,1000,'shared verifier');}
 const inner=k.settleInitialFrame.bind(k);const fake=H.makeKvm({settleInitialFrame:async opts=>{stages.push('settleInitialFrame-enter');try{return await inner(opts);}finally{stages.push('own-opening-wait-ended');}},close:async()=>{if(location!=='shared'){k.closed=true;k.relay.terminate();}}});
 b.holder.factory=()=>fake;stages.push('opening-start');const opening=H.openAcked(b);
 await H.waitFor(()=>stages.includes('settleInitialFrame-enter')&&socket.calls.length>0,2500,'actual refresh send');stages.push('actual-refresh-send');
 if(!['send-pending','hard-deadline'].includes(location))await H.waitFor(()=>k._refreshWaiters.length===1,1000,'verifier');
 if(location==='post-settle'){k._lastTileMono=H.monoMs();H.resolveRefreshWaiter(k,1);await sleep(10);}
 const s=b.bridge.session;stages.push(location==='hard-deadline'?'absolute-deadline':'cancel-opening');if(location!=='hard-deadline')await b.bridge._closeSession('manual-close',s);const response=await opening;
 await H.waitFor(()=>stages.includes('own-opening-wait-ended'),400,'original opening promise actually ended');assert.equal(response.status,location==='hard-deadline'?504:409);assert.equal(b.bridge.session,null);
 if(location==='shared'){assert.equal(k.closed,false);H.resolveRefreshWaiter(k,2);assert.equal((await shared).verified,true);k.relay.terminate();}
 if(location==='late-reject'){k.relay.terminate();await sleep(0);assert.equal(b.bridge.session,null);}
 assert.equal(k._refreshWaiters.length,0);assert.equal(k.relay._drainWaiters.size,0);stages.push('post-settle-and-late-isolated');
 evidence('F03-'+location,{stages,httpStatus:response.status,socketWriteCount:socket.calls.length,waiters:k._refreshWaiters.length,drainWaiters:k.relay._drainWaiters.size,scope:'real Bridge HTTP -> real settleInitialFrame/refresh -> real WS; controlled outer socket and connect fixture, no real device'});
}));
test('F03-pre-abort-does-not-enqueue-or-send',()=>withBridge(async b=>{
 const {k,socket}=realRefresh(b,'accepted'),ctl=new AbortController();ctl.abort();await assert.rejects(k.settleInitialFrame({signal:ctl.signal}),{code:'ABORT_ERR'});assert.equal(socket.calls.length,0);assert.equal(k._refreshWaiters.length,0);k.relay.terminate();
}));

test('F06-V01-tick-deadline-remains-504-not-session-replaced',()=>withBridge(async b=>{
 b.holder.factory=()=>H.makeKvm({connect:()=>new Promise(()=>{})});const original=setTimeout;let tick=0;
 global.setTimeout=(fn,ms,...args)=>{if(ms===1200){global.setTimeout=original;return original(()=>{tick++;b.bridge._tick();setImmediate(fn);},ms+5,...args);}return original(fn,ms,...args);};
 try{const resp=await H.openAcked(b);assert.equal(tick,1);assert.equal(resp.status,504);assert.equal(resp.json.error,'open-timeout');assert.equal(b.bridge._lastTimeline.timeline.T07-b.bridge._lastTimeline.timeline.T02<=1350,true);evidence('F06-tick-deadline',{status:resp.status,tick,timeline:b.bridge._lastTimeline});}finally{global.setTimeout=original;}
}));
test('F06-V02-V03-tick-and-repeat-close-cannot-double-account',()=>withBridge(async b=>{
 let calls=0;const d=pending(),s=session(b,'tick-cleanup',H.NODE,{close:()=>{calls++;return d.promise;}});b.bridge.session=s;
 const a=b.bridge._closeSession('open-timeout',s);b.bridge._tick();const twice=b.bridge._closeSession('open-timeout',s);assert.equal(a,twice);await a;assert.equal(calls,1);assert.equal(healthCount(b,H.NODE),1);
 d.resolve();await sleep(0);assert.equal(healthCount(b,H.NODE),1);assert.equal(lookup(b,s).state,'RELEASED');
}));
test('F06-V05-same-Bridge-original-health-limit-still-needsReview',()=>withBridge(async b=>{
 for(let i=0;i<b.bridge.cfg.recoveryMaxAttempts;i++){const s=session(b,'failure-'+i,H.NODE,{close(){throw Error('synthetic close failure');}});await close(b,s,'open-failed');}
 const gate=b.bridge._recoveryGate(H.NODE);assert.equal(gate.needsReview,true);assert.equal(gate.attemptsRemaining,0);assert.equal(healthCount(b,H.NODE),b.bridge.cfg.recoveryMaxAttempts);evidence('F06-health-limit',gate);
}));
for(const branch of ['generation-bind-failed','input-channel-missing','before-flush-not-installed','snapshot-generation-mismatch','kvm-connect-failed'])test('F08-502-'+branch,()=>withBridge(async b=>{
 let closes=0;const fake=H.makeKvm({close(){closes++;throw Error('synthetic close throw');}});
 if(branch==='generation-bind-failed')fake.setSessionGeneration=()=>{throw Error('bind failure');};
 if(branch==='input-channel-missing')fake.input=null;
 if(branch==='before-flush-not-installed')Object.defineProperty(fake.input,'beforeFlush',{get:()=>null,set:()=>{},configurable:true});
 if(branch==='snapshot-generation-mismatch')fake.snapshot=()=>({sessionGeneration:-1});
 if(branch==='kvm-connect-failed')fake.connect=async()=>{throw Error('synthetic connect failure');};
 b.holder.factory=()=>fake;const response=await H.openAcked(b);assert.equal(response.status,502);assert.equal(response.json.error,branch);assert.equal(closes,1);assert.equal(b.bridge._fence.state,'CLEANUP_FAILED');assert.equal(b.bridge._closeInFlight,null);
 const counted=healthCount(b,H.NODE);assert.equal(counted,branch==='kvm-connect-failed'?1:0);evidence('F08-'+branch,{status:response.status,error:response.json.error,closeCalls:closes,healthFailures:counted,fence:b.bridge._fence.state,limitation:'502 still awaits bounded close; not a claim of independent 502 HTTP deadline'});
}));

test('F06-V04-old-tick-refresh-result-cannot-touch-new-live-session',()=>withBridge(async b=>{
 const d=pending(),a=session(b,'old-tick',H.NODE,H.makeKvm({refresh:()=>d.promise}));b.bridge.session=a;
 const job=b.bridge._requestSharedRefresh(a,'tick-background');await close(b,a);
 b.holder.factory=()=>H.makeKvm();assert.equal((await H.openAcked(b,{nodeId:H.NODE2,token:b.tokenNode2})).status,200);const live=b.bridge.session;
 d.reject(Error('controlled old tick error'));await job;assert.equal(b.bridge.session,live);assert.equal(live.state,'live');assert.equal(healthCount(b,H.NODE2),0);
}));
for(const point of ['refresh-send','post-settle'])test('F03-full-real-MC-to-refresh-'+point,()=>withBridge(async b=>{
 const {startFakeMc}=require('./fake-mc-server');const mc=await startFakeMc({nodeid:H.NODE});const stages=[];let real,closing=null,refreshes=0;
 b.bridge.cfg.openHardTimeoutMs=90000; // exact frozen product default, manual cancellation test
 const cancel=()=>{if(!closing){stages.push('cancel-real-opening');closing=b.bridge._closeSession('manual-close',b.bridge.session);}};
 b.holder.factory=opts=>{
  real=new b.KvmSession({...opts,base:mc.base});const frame=real.settleInitialFrame.bind(real),refresh=real.refresh.bind(real),settle=real.settle.bind(real);
  real.settleInitialFrame=async args=>{stages.push('real-settleInitialFrame-enter');try{return await frame(args);}finally{stages.push('real-opening-wait-ended');}};
  real.refresh=args=>{refreshes++;assert.equal(real._refreshInFlight,null,'actual opening starts fresh and cannot share a pre-existing refresh');stages.push('real-refresh-enter');const p=refresh(args);if(point==='refresh-send')setImmediate(cancel);return p;};
  real.settle=(...args)=>{stages.push('real-post-settle-enter');const p=settle(...args);if(point==='post-settle')setImmediate(cancel);return p;};
  return real;
 };
 try{
  stages.push('HTTP-opening-start');const response=await H.openAcked(b);if(closing)await closing;
  assert.equal(response.status,409);assert.equal(refreshes,1);assert.ok(stages.includes('real-refresh-enter'));assert.ok(stages.includes('real-opening-wait-ended'));
  if(point==='post-settle')assert.ok(stages.includes('real-post-settle-enter'));
  assert.equal(real.isTransportDestroyed(),true);assert.equal(real._refreshWaiters.length,0);assert.equal(b.bridge.session,null);
  await H.waitFor(()=>mc.stats.openControl.size===0&&mc.stats.openRelay.size===0,2000,'actual fake-server sockets drained');stages.push('actual-transports-destroyed-and-late-isolated');
  evidence('F03-full-real-'+point,{stages,httpStatus:response.status,refreshes,controlAccepted:mc.stats.controlAccepted,relayAccepted:mc.stats.relayAccepted,openControl:mc.stats.openControl.size,openRelay:mc.stats.openRelay.size,waiters:real._refreshWaiters.length,scope:'actual Bridge -> actual KvmSession.connect -> mc-session + WS over isolated HTTPS fakeMC -> actual settleInitialFrame/refresh/settle; no replacement of refresh result or frame timestamps'});
 }finally{await mc.close();}
}));
test('F08-generation-bind-readback-mismatch-second-outlet',()=>withBridge(async b=>{
 const fake=H.makeKvm({setSessionGeneration:()=>{}});b.holder.factory=()=>fake;const r=await H.openAcked(b);assert.equal(r.status,502);assert.equal(r.json.error,'generation-bind-failed');assert.equal(healthCount(b,H.NODE),0);assert.equal(b.bridge._fence.state,'RELEASED');
}));

test('F03-send-abort-retains-original-refresh-attempt-identity',()=>withBridge(async b=>{
 const {k}=realRefresh(b,'accepted'),ctl=new AbortController();ctl.abort();
 await assert.rejects(k.refresh({signal:ctl.signal}),e=>e.code==='ABORT_ERR'&&e.refreshAttempt.attemptSeq===1&&e.refreshAttempt.generation===1&&typeof e.refreshAttempt.requestMono==='number');
 assert.equal(k._refreshWaiters.length,0);assert.equal(k.consecutiveRefreshFailures,0);k.relay.terminate();
}));
for(const kind of ['A-success','B-reject','C-callbacks'])test('F05-controlled-LATE-'+kind,()=>withBridge(async b=>{
 const d=pending();let oldOpts;let unhandled=0;const listener=()=>unhandled++;process.on('unhandledRejection',listener);
 try{
  b.holder.factory=opts=>{oldOpts=opts;return H.makeKvm({connect:()=>d.promise});};
  const first=await H.openAcked(b);assert.equal(first.status,504);const oldId=b.bridge._lastTimeline.sessionId;
  b.holder.factory=()=>H.makeKvm();let second=await H.openAcked(b,{nodeId:H.NODE2,token:b.tokenNode2});assert.equal(second.status,200);
  const live=b.bridge.session;const liveAt=H.monoMs();let frames=0,actions=0;
  const frame=live.replay.recordFrame.bind(live.replay),action=live.replay.recordAction.bind(live.replay);
  live.replay.recordFrame=(...a)=>{frames++;return frame(...a);};live.replay.recordAction=(...a)=>{actions++;return action(...a);};
  // Controlled release is explicitly AFTER observed B-live in the same clock.
  while(H.monoMs()<=liveAt)await new Promise(setImmediate);const releasedAt=H.monoMs();
  if(kind==='B-reject')d.reject(Error('controlled late A rejection'));else d.resolve();
  if(kind==='C-callbacks'){oldOpts.onTile({changed:true,x:0,y:0,hash:'synthetic-late',jpeg:Buffer.alloc(10)});oldOpts.onEvent({ev:'controlled-late-event'});}
  await H.waitFor(()=>H.readAudit(b.auditDir).some(e=>e.type==='late-connect-result'&&e.sessionId===oldId),1000,'controlled old settlement');
  const lateAt=b.bridge._lastTimeline.timeline.T13;assert.ok(liveAt<releasedAt&&liveAt<lateAt);assert.equal(b.bridge.session,live);assert.equal(live.state,'live');assert.equal(unhandled,0);assert.equal(frames,0);assert.equal(actions,0);
  assert.equal((await H.httpReq(b.sock,'GET','/session/'+live.id+'/snapshot',{token:b.token})).status,200);
  evidence('F05-'+kind,{oldSessionId:oldId,newSessionId:live.id,T_B_live:liveAt,T_A_release:releasedAt,T_A_late:lateAt,newState:live.state,frameSpy:frames,actionSpy:actions,unhandled,events:H.readAudit(b.auditDir).filter(e=>['late-connect-result','session-opened','resource-fence-determined'].includes(e.type))});
 }finally{process.removeListener('unhandledRejection',listener);}
}));

test('F01-original-resource-identity-survives-reused-sessionId-generation',()=>withBridge(async b=>{
 const d=pending(),a=session(b,'reused-id',H.NODE,{close:()=>d.promise},1);await close(b,a);const fa=lookup(b,a);assert.equal(fa.state,'UNKNOWN');
 const newer=session(b,'reused-id',H.NODE,{close:()=>new Promise(()=>{})},1);await close(b,newer);const fb=lookup(b,newer);assert.notEqual(fa,fb);assert.notEqual(fa.resourceKey,fb.resourceKey);
 d.resolve();await sleep(0);assert.equal(fa.state,'RELEASED');assert.equal(fb.state,'UNKNOWN');assert.equal(lookup(b,newer),fb);
}));

test('local owner still acknowledges an open that reaches the outbox after the first poll',()=>withBridge(async b=>{
 const read=b.bridge._readBody.bind(b.bridge);
 b.bridge._readBody=async req=>{const body=await read(req);await sleep(275);return body;};
 const response=await H.openAcked(b);
 assert.equal(response.status,200,response.json?.error);
}));
