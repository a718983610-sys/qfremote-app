'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createBindingSession}=require('../lea-binding');
const pkg=require('../package.json');
const {bareNodeId}=require('../devices');

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function pending() {
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
function harness() {
  const calls=[],active=[],timers=new Set();
  const state={user:'alice',generation:1,device:'pc-a',status:200};
  const manager=createBindingSession({
    currentAccount:()=>state.user, currentGeneration:()=>state.generation, bareId:bareNodeId,
    sleep:async()=>{}, schedule:fn=>{timers.add(fn);return fn;},unschedule:fn=>timers.delete(fn),
    resolveDevice:async()=>state.device,
    beginLogin:async(ctx,send)=>{
      const response=await send({cmd:'session.login_changed',account_id:ctx.account,device_id:ctx.device});
      return {accepted:response.ok, result:response.result};
    },
    rebind:async(ctx,signal)=>{
      state.signal=signal;
      calls.push(ctx.account+':rebind:'+ctx.epoch);
      if (state.rebind) await state.rebind.promise;
      return {status:state.status,json:{
        ticket:{account_id:ctx.account,device_id:ctx.device,binding_epoch:7,...state.ticket},
        revocations:{generation:1,revoked_key_ids:[],sync_signature:'local-fixture',...state.snap}
      }};
    },
    send:async message=>{
      calls.push((message.account_id || 'keys')+':'+message.cmd);
      if (state.stall?.cmd===message.cmd) await state.stall.promise;
      return {ok:true,result:{binding_epoch:7,binding_state:state.hostState || 'ACTIVE'}};
    },
    onActive:ctx=>active.push(ctx.account),onStop:()=>{},
  });
  return {state,calls,active,timers,manager};
}
test('the coordinator ships in the desktop package',()=>{
  assert.ok(pkg.build.files.includes('lea-binding.js'));
});
test('unresolved device is retried without sending an empty id, then confirmed once',async()=>{
  const {state,calls,manager,timers,active}=harness();
  state.device=null;
  assert.equal((await manager.login('alice')).reason,'device-unresolved');
  assert.deepEqual(calls,[]);
  assert.equal(timers.size,1);
  state.device='pc-a';
  [...timers][0]();
  await turn();
  assert.deepEqual(active,['alice']);
  assert.equal((await manager.login('alice')).bound,true);
  assert.equal(calls.filter(k=>k.endsWith('binding.confirm')).length,1);
});
test('logout invalidates a pending lookup before it can notify the local agent',async()=>{
  const {state,calls,active,manager}=harness();
  const lookup=pending();
  state.device=lookup.promise;
  const first=manager.login('alice');
  await manager.stop('alice');
  lookup.resolve('pc-a');
  assert.equal((await first).reason,'identity-changed');
  assert.deepEqual(calls,['alice:session.logout']);
  assert.deepEqual(active,[]);
});
test('logout cancels the HTTP request immediately and does not wait for an old response',async()=>{
  const {state,calls,active,manager}=harness();
  const wait=state.rebind=pending();
  const first=manager.login('alice');
  await turn();
  await manager.stop('alice');
  assert.ok(state.signal.aborted);
  assert.equal(calls.at(-1),'alice:session.logout');
  state.rebind=null;
  state.generation++;
  state.user='bob';
  state.device='pc-b';
  assert.equal((await manager.login('bob')).bound,true);
  wait.resolve();
  assert.equal((await first).reason,'identity-changed');
  assert.deepEqual(active,['bob']);
  assert.equal(calls.includes('alice:binding.confirm'),false);
});
for (const cmd of ['session.login_changed','keys.sync-revoked','binding.confirm']) {
  test('local '+cmd+' cannot overtake a logout and a new identity',async()=>{
    const {state,calls,active,manager}=harness();
    const late=state.stall={cmd,...pending()};
    const old=manager.login('alice');
    await turn();
    const stop=manager.stop('alice');
    state.generation++;state.user='bob';state.device='pc-b';
    state.stall=null;
    const next=manager.login('bob');
    await turn();
    assert.equal(calls.some(k=>k.startsWith('bob:')),false);
    late.resolve();
    await stop;
    assert.equal((await old).reason,'identity-changed');
    assert.equal((await next).bound,true);
    assert.deepEqual(active,['bob']);
    assert.ok(calls.indexOf('alice:session.logout')<calls.indexOf('bob:session.login_changed'));
  });
}
test('transient failures can be cancelled and do not replay the accepted login',async()=>{
  const {state,calls,timers,active,manager}=harness();
  state.status=503;
  const failure=await manager.login('alice');
  assert.equal(failure.retryable,true);
  assert.equal(manager.phase(),'waiting');
  assert.equal(timers.size,1);
  assert.equal(calls.filter(k=>k.endsWith('session.login_changed')).length,1);
  const timer=[...timers][0];
  await manager.stop('alice');
  assert.equal(timers.size,0);
  state.status=200;timer();await turn();
  assert.deepEqual(active,[]);
  assert.equal(calls.at(-1),'alice:session.logout');
});
for (const patch of [{status:401},{status:403},{ticket:{device_id:'pc-b'}},
  {ticket:{account_id:'other'}},{ticket:{binding_epoch:8}},
  {snap:{sync_signature:''}},{snap:{generation:-1}},{hostState:'PENDING'}]) {
  test('a refused or mismatched binding cannot count as ready '+JSON.stringify(patch),async()=>{
    const {state,calls,timers,active,manager}=harness();
    Object.assign(state,patch);
    assert.equal((await manager.login('alice')).ok,false);
    const count=calls.length;
    assert.equal((await manager.login('alice')).retryable,false);
    assert.equal(manager.phase(),'rejected');
    assert.equal(timers.size,0);
    assert.equal(calls.length,count);
    assert.deepEqual(active,[]);
  });
}
