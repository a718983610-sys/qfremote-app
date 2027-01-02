'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRelaySelector}=require('../qf-relay');
const {createQfProtocolClients}=require('../qf-protocol');
const {createSessionWiring}=require('../session-wiring');
const {performance}=require('node:perf_hooks');
const {setImmediate:tick}=require('node:timers/promises');
const baseUrl='https://unit.invalid/';
function gate(){
  let resolve;
  const promise=new Promise(r=>{resolve=r;});
  return {promise,resolve};
}
function announce(id='r1',issuedAt=Date.now()){
  return {status:200,json:{ok:true,relays:[{id,url:'https://'+id+'.invalid/console-engine/',tier:1,issuedAt,ttlSec:600}]}};
}
test('login warmup, rapid selection and repeat clicks share one GET and return the same valid route',async()=>{
  const pending=gate(),calls=[];
  const request=(...args)=>{calls.push(args);return pending.promise;};
  const qfProtocol=createQfProtocolClients({baseUrl,request,requestRaw:async()=>{}});
  const wiring=createSessionWiring({qfProtocol,request,probeUrl:baseUrl+'release.json'});
  const preheat=qfProtocol.relay.ensureList();
  const attempts=Array.from({length:4},()=>wiring.resolveSessionBase());
  await tick();
  pending.resolve(announce());
  await preheat;
  for(const attempt of attempts)assert.equal((await attempt).baseUrl,'https://r1.invalid/console-engine/');
  const started=performance.now();
  for(let i=0;i<1000;i++)assert.equal((await wiring.resolveSessionBase()).ok,true);
  console.log(JSON.stringify({cachedSelections:1000,elapsedMs:performance.now()-started,requests:calls.length}));
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'GET');
  assert.equal(calls[0][1],baseUrl+'license/api/relays');
  assert.equal(calls[0][3].retries,0);
  assert.ok(calls[0][3].signal);
});
test('retry or account change cancels the prior announcement even if the transport ignores abort',async()=>{
  const old=gate(),calls=[];
  const sel=createRelaySelector({baseUrl,request:(...args)=>{
    calls.push(args);return calls.length===1?old.promise:Promise.resolve(announce('second'));
  }});
  const a=sel.selectRelay(async()=>true);
  const b=await sel.retry(async()=>true);
  old.resolve(announce('first'));
  assert.equal(b.relay.id,'second');
  assert.equal((await a).ok,false);
  assert.equal(calls[0][3].signal.aborted,true);
  assert.equal(sel.getList()[0].id,'second');
  assert.equal(sel.getUiState().degraded,false);
});
test('a timed out relay fetch settles on a wall clock deadline, then a fresh click can recover',async()=>{
  const first=gate(),calls=[];
  const sel=createRelaySelector({baseUrl,requestTimeoutMs:45,request:(...args)=>{
    calls.push(args);return calls.length===1?first.promise:Promise.resolve(announce('second'));
  }});
  const start=performance.now();
  const safety=setTimeout(()=>first.resolve(announce('late')),800);
  const result=await sel.selectRelay(async()=>true);
  clearTimeout(safety);
  const elapsed=performance.now()-start;
  console.log(JSON.stringify({timeoutUnderTest:45,elapsedMs:elapsed,kind:result.kind}));
  assert.equal(result.ok,false);
  assert.equal(result.kind,'network');
  assert.ok(elapsed<700);
  assert.ok(calls[0][3].signal.aborted);
  assert.equal((await sel.selectRelay(async()=>true)).relay.id,'second');
  first.resolve(announce('late'));
  await tick();
  assert.equal(sel.getList()[0].id,'second');
});
test('expiry coalesces revalidation and a failed route in the previous list is eligible again',async()=>{
  let n=0,now=1810000000000;
  const sel=createRelaySelector({baseUrl,nowMs:()=>now,request:async()=>{n++;return announce('only',now);}});
  assert.equal((await sel.selectRelay(async()=>false)).ok,false);
  now+=600001;
  const tries=await Promise.all(Array.from({length:6},()=>sel.selectRelay(async()=>true)));
  assert.ok(tries.every(r=>r.ok));
  assert.equal(n,2);
  assert.deepEqual(sel.getFailedIds(),[]);
});
test('late completion from a retired dial cannot poison or repopulate the new account',async()=>{
  const wait=gate(),entered=gate();
  const sel=createRelaySelector({baseUrl,request:async()=>announce('reused')});
  const old=sel.selectRelay(async()=>{entered.resolve();return wait.promise;});
  await entered.promise;
  sel.invalidate();
  assert.equal(sel.getList(),null);
  assert.equal((await sel.selectRelay(async()=>true)).ok,true);
  wait.resolve(false);
  assert.equal((await old).ok,false);
  assert.deepEqual(sel.getFailedIds(),[]);
  assert.equal(sel.getUiState().degraded,false);
});
