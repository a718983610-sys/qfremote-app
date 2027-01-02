'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {setImmediate:tick}=require('node:timers/promises');
const root=path.join(__dirname,'..');
const {createReconnectTicketStore}=require(path.join(root,'reconnect-ticket'));
const main=fs.readFileSync(path.join(root,'main.js'),'utf8');
function gate() {
  let send;
  const promise=new Promise(done=>{send=done;});
  return {promise,send};
}
function setup() {
  let ms=1800000000000,seq=0;
  const calls=[],timers=[],responses=[];
  const store=createReconnectTicketStore({
    baseUrl:'https://unit.invalid',
    nowSec:()=>Math.floor(ms/1000),nowMs:()=>ms,
    timer:{setTimeout(fn,delay){const task={fn,delay,active:true};timers.push(task);return task;},clearTimeout(task){task.active=false;}},
    request:async(method,url,body,options)=>{
      const issue=url.endsWith('/issue');
      const now=Math.floor(ms/1000);
      const json=issue?{account_id:'fixture',device_id:body.device_id,api_key_id:'k_abcdefghij',binding_epoch:1,grant_epoch:2,
        resume_id:'resume-'+(++seq).toString(16).padStart(16,'0'),session_id:body.session_id,issued_at:now,expires_at:now+300,
        ticket_signature:Buffer.alloc(64,9).toString('base64')}:
        {ok:true,session_id:body.session_id,device_id:body.device_id,binding_epoch:body.binding_epoch,grant_epoch:body.grant_epoch};
      calls.push({issue,body,options});
      const response=responses.shift();
      return response ? await response(json) : {status:200,json};
    }
  });
  store.startSession();
  const pending=()=>timers.filter(x=>x.active);
  async function fire(){
    const task=pending()[0];
    assert.ok(task,'expected a live timer');
    task.active=false;
    ms+=task.delay;
    task.fn();
    await tick();
  }
  return {store,pending,calls,responses,fire,advance:n=>{ms+=n;}};
}

test('one renewal failure at t=240s retries before t=300s and rotates the ticket',async()=>{
  const {store,fire,pending,responses,calls}=setup();
  assert.equal((await store.issue({deviceId:'a'})).ok,true);
  assert.equal(pending()[0].delay,240000);
  const prior=store.getTicketInfo().expiresAt;
  responses.push(()=>({status:503}));
  await fire();
  assert.equal(pending().length,1);
  assert.ok(pending()[0].delay>=5000 && pending()[0].delay<60000);
  await fire();
  assert.ok(store.getTicketInfo().expiresAt>prior);
  assert.equal(calls.length,3);
  assert.equal(pending().length,1);
});

test('late issue after switching devices cannot block, overwrite or clear a newer ticket',async()=>{
  const {store,responses,pending}=setup(),old=gate();
  responses.push(async json=>{await old.promise;return {status:200,json};});
  const oldIssue=store.ensureTicket({deviceId:'old'});
  await tick();
  store.stopSession('logout');
  store.startSession();
  const ready=await store.ensureTicket({deviceId:'new'});
  assert.equal(ready.ok,true);
  old.send();
  const stale=await oldIssue;
  assert.equal(stale.ok,false);
  assert.equal(stale.kind,'cancelled');
  assert.equal(store.getTicketInfo().deviceId,'new');
  assert.equal(pending().length,1);
});

test('a stale resume cannot discard a subsequent session and never presents a different device ticket',async()=>{
  const {store,responses,calls}=setup(),old=gate();
  await store.issue({deviceId:'A'});
  const wrong=await store.attemptResume({deviceId:'B'});
  assert.equal(wrong.ok,false);
  assert.equal(calls.length,1);
  responses.push(async()=>{await old.promise;return {status:401,json:{code:'QFR_API_KEY_REVOKED'}};});
  const prior=store.attemptResume({deviceId:'node//A'});
  await tick();
  store.stopSession('session-close');
  store.startSession();
  await store.issue({deviceId:'B'});
  old.send();
  assert.equal((await prior).kind,'cancelled');
  assert.equal(store.getTicketInfo().deviceId,'B');
});

test('concurrent renewals and resumes share a single-use ticket exactly once',async()=>{
  const {store,responses,calls,fire,pending}=setup(),wait=gate();
  await store.issue({deviceId:'A'});
  responses.push(async json=>{await wait.promise;return {status:200,json};});
  await fire();
  const a=store.attemptResume({deviceId:'A'}),b=store.attemptResume({deviceId:'node//A'});
  await tick();
  assert.equal(calls.length,2);
  wait.send();
  assert.equal((await a).ok,true);assert.equal((await b).ok,true);
  assert.equal(calls.length,3);
  assert.equal(calls[2].body.resume_id,'resume-0000000000000002');
  assert.equal(pending().length,0);
  assert.equal(store.hasUsableTicket(),false);
});

test('resume response must identify the same device, session and grant generations',async()=>{
  for(const replacement of [{device_id:'other'},{binding_epoch:42},{grant_epoch:88},{session_id:'sess-fefefefefefefefe'}]){
    const {store,responses}=setup();
    await store.issue({deviceId:'a'});
    responses.push(json=>({status:200,json:{...json,...replacement}}));
    const result=await store.attemptResume({deviceId:'a'});
    assert.equal(result.ok,false);
    assert.equal(result.kind,'credential');
    assert.equal(store.hasUsableTicket(),false);
  }
});

test('a revoked grant stops renewal instead of scheduling an outage retry',async()=>{
  const {store,fire,pending,responses}=setup();
  await store.issue({deviceId:'a'});
  responses.push(()=>({status:403,json:{code:'QFR_GRANT_REVOKED'}}));
  await fire();
  assert.equal(store.hasUsableTicket(),false);
  assert.equal(pending().length,0);
});

test('the selected remote is authoritative and a stale rejection never closes the replacement',async()=>{
  const fns=['refreshReconnectTicketAfterLogin','ticketResumeBeforeReconnect'].map(name=>{
    const start=main.indexOf('async function '+name+'(');
    return main.slice(start,main.indexOf('\n}',start)+2);
  });
  const requested=[],reply=gate();
  let localChecks=0,stops=0;
  const ctx={sessionCtx:{nodeId:'remote',mode:'desktop'},accountGeneration:1,
    settings:{auth:{}},resolveOwnNodeId:async()=>{localChecks++;return 'local';},
    stopDesktopWindow:()=>{stops++;},bootLog:()=>{},reconnectTicketStore:{
      getSessionId:()=> 'session',hasUsableTicket:()=>false,describeForLog:()=>'',ensureTicket:async arg=>{requested.push(arg.deviceId);return {ok:true};},
      attemptResume:async arg=>{requested.push(arg.deviceId);return reply.promise;}}};
  vm.runInNewContext(fns.join('\n'),ctx);
  await ctx.refreshReconnectTicketAfterLogin();
  const waiting=ctx.ticketResumeBeforeReconnect();
  await tick();
  ctx.sessionCtx={nodeId:'B',mode:'desktop'};
  reply.send({ok:false,kind:'credential',code:'QFR_BINDING_CHANGED'});
  await waiting;
  assert.deepEqual(requested,['remote','remote']);
  assert.equal(localChecks,0);assert.equal(stops,0);
});

test('two hours of virtual clock with failed renewals keeps exactly one timer and stops on logout',async()=>{
  const {store,fire,pending,responses,calls}=setup();
  await store.ensureTicket({deviceId:'A'});
  for(let n=0;n<30;n++){
    // Two faults during each renewal window, then a clean response.
    responses.push(()=>({status:503}),()=>{throw new Error('offline');});
    for(let k=0;k<3;k++){
      await fire();
      assert.equal(store.hasUsableTicket(),true);
      assert.equal(pending().length,1);
      assert.ok(pending()[0].delay>=5000);
    }
  }
  assert.equal(calls.length,91);
  assert.ok(store.getTicketInfo().issuedAt-1800000000 >= 7200);
  const old=pending()[0];
  store.stopSession('logout');
  old.fn();
  await tick();
  assert.ok(calls.every(x=>x.options.signal.aborted));
  assert.equal(calls.length,91);
  assert.equal(pending().length,0);
  assert.equal(store.getSessionId(),null);
});

test('consuming immediately after issue can refill on recovery within the five second limit',async()=>{
  const {store,fire,calls,pending,advance}=setup();
  await store.ensureTicket({deviceId:'A'});
  advance(850);
  assert.equal((await store.attemptResume({deviceId:'A'})).ok,true);
  assert.equal((await store.ensureTicket({deviceId:'A'})).kind,'rate-limited');
  assert.equal(pending().length,1);
  assert.equal(pending()[0].delay,4150);
  assert.equal(calls.length,2);
  await fire();
  assert.equal(calls.length,3);
  assert.ok(store.hasUsableTicket());
  assert.equal(pending().length,1);
});

test('a missing first response can recover, and switching targets aborts refills',async()=>{
  const {store,fire,responses,calls,pending}=setup(),wait=gate();
  responses.push(()=>({status:0}),async json=>{await wait.promise;return {status:200,json};});
  assert.equal((await store.ensureTicket({deviceId:'A'})).kind,'network');
  assert.equal(pending().length,1);
  await fire();
  assert.equal(calls.length,2);
  store.startSession('B');
  assert.ok(calls[1].options.signal.aborted);
  wait.send();
  await tick();
  assert.equal(store.hasUsableTicket(),false);
  assert.equal(pending().length,0);
  assert.equal((await store.ensureTicket({deviceId:'B'})).ok,true);
});

test('already expired delayed responses cannot arm a refresh loop',async()=>{
  const {store,advance,pending,responses}=setup();
  responses.push(json=>{advance(301000);return {status:200,json};});
  assert.equal((await store.ensureTicket({deviceId:'A'})).ok,false);
  assert.equal(pending().length,0);
  assert.equal(store.hasUsableTicket(),false);
});

test('aborting during cookie lookup resolves the request and never starts a late POST',async()=>{
  const start=main.indexOf('async function extRequest(');
  let requests=0;
  const wait=gate(),controller=new AbortController();
  const ctx={getConsoleCookieHeader:()=>wait.promise,URL,svcUrlsMod:{isAllowedSvcHost:()=>true},
    https:{request:()=>{requests++;throw new Error('late request');}},Buffer,clientVersion:{clientVersionHeaders:()=>({})},
    extRetryMod:{requestWithRetry:fn=>fn()}};
  vm.runInNewContext(main.slice(start,main.indexOf('\n}',start)+2),ctx);
  const reply=ctx.extRequest('POST','https://unit.invalid/',{}, {signal:controller.signal});
  controller.abort();
  const result=await Promise.race([reply,tick().then(()=>({status:-1}))]);
  wait.send();
  await tick();
  assert.equal(requests,0);
  assert.equal(result.status,0);
});

test('supplied logout deadline reaches the HTTP layer and aborts exactly one POST',async()=>{
  const start=main.indexOf('async function extRequest(');
  const controller=new AbortController();
  const calls=[];
  const ctx={URL,Buffer,svcUrlsMod:{isAllowedSvcHost:()=>true},clientVersion:{clientVersionHeaders:()=>({})},
    extRetryMod:require('../ext-retry'),https:{request:(url,options)=>{
      const events=new (require('node:events').EventEmitter)();
      calls.push(options);
      events.write=()=>{};
      events.end=()=>options.signal.addEventListener('abort',()=>events.emit('error',new Error('aborted')),{once:true});
      return events;
    }}};
  vm.runInNewContext(main.slice(start,main.indexOf('\n}',start)+2),ctx);
  const p=ctx.extRequest('POST','https://unit.invalid/logout',{},{
    retries:0,cookieHeader:'fixture',signal:controller.signal
  });
  await tick();
  assert.equal(calls.length,1);
  assert.equal(calls[0].signal,controller.signal);
  assert.equal(calls[0].method,'POST');
  controller.abort();
  assert.equal((await p).status,0);
  assert.equal(calls.length,1);
});
