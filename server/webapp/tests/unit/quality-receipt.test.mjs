import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadWebapp, ManualScheduler } from './load-webapp.mjs';

const decision = {ok:true, decisionId:'sample', decision:'upgrade-to', from:'balanced', to:'clear'};
const accepted = {ok:true, tier:'clear', kind:'upgrade', rttMs:15};
const reply = (json,status=200) => ({status,json:async()=>json});
function fixture(ack, upgrade=decision) {
  const scheduler = new ManualScheduler(), changes = [], calls = [];
  const {QFQualityProbe} = loadWebapp().__qf;
  const probe = QFQualityProbe({scheduler,sessionId:'local',onTierChange:(from,to)=>changes.push([from,to]),
    fetchFn:async url=>{
      calls.push(url.split('/').pop());
      if (url.endsWith('/upgrade')) return reply(upgrade);
      assert.ok(url.endsWith('/ack'));
      return ack();
    }});
  return {probe,changes,calls,scheduler};
}
test('quality receipt accepts matching old and new client ACKs, not proof of encoder state', async()=>{
  for (const body of [accepted,{...accepted,receiptType:'client-ack',encoderApplied:null}]) {
    const {probe,changes,calls} = fixture(()=>reply(body));
    assert.equal((await probe.upgrade()).ok,true);
    assert.equal(probe.tier,'clear');
    assert.deepEqual(changes,[['balanced','clear']]);
    assert.deepEqual(calls,['upgrade','ack']);
    assert.equal(probe.pendingAck,null);
  }
});
test('quality receipt rejects errors, expired decisions, malformed or mismatched ACKs without a success callback', async()=>{
  for (const ack of [()=>reply({ok:false,code:'ACK_EXPIRED'}),()=>reply({ok:false,code:'UNKNOWN_DECISION'}),
    ()=>reply({ok:true}),()=>reply({...accepted,kind:'downgrade'}),()=>reply({...accepted,tier:'original'}),
    ()=>reply(accepted,503),()=>reply(accepted,500),()=>{throw Error('offline');},
    ()=>({status:200,json:async()=>{throw Error('bad json');}})]) {
    const {probe,changes,calls} = fixture(ack);
    assert.equal((await probe.upgrade()).ok,false);
    assert.equal(probe.tier,'balanced');
    assert.deepEqual(changes,[]);
    assert.deepEqual(calls,['upgrade','ack']);
    assert.equal(probe.pendingAck,null);
  }
  const {probe,calls,changes} = fixture(()=>reply(accepted),{...decision,mustAckByMs:1});
  assert.equal((await probe.upgrade()).code,'ACK_TIMEOUT');
  assert.deepEqual(calls,['upgrade']);
  assert.deepEqual(changes,[]);
});
test('quality receipt cannot repaint after stop or while confirmation is outstanding', async()=>{
  let done;
  const {probe,changes} = fixture(()=>new Promise(resolve=>{done=resolve;}));
  const operation = probe.upgrade();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(probe.tier,'balanced');
  assert.deepEqual(changes,[]);
  probe.stop();
  done(reply(accepted));
  assert.equal((await operation).ok,false);
  assert.deepEqual(changes,[]);
  assert.equal(probe.pendingAck,null);
});
test('quality receipt times out a silent ACK, releases the request and drops its late success', async()=>{
  let done;
  const {probe,changes,scheduler} = fixture(()=>new Promise(resolve=>{done=resolve;}));
  const operation = probe.upgrade();
  await new Promise(resolve=>setImmediate(resolve));
  scheduler.advance(5001);
  assert.equal((await operation).code,'ACK_TIMEOUT');
  assert.equal(probe.pendingAck,null);
  assert.equal(scheduler.pendingCount(),0);
  done(reply(accepted));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(changes,[]);
  assert.equal(probe.tier,'balanced');
});
test('quality receipt also protects automatic downgrades', async()=>{
  const down = {...decision,decision:'downgrade-to',to:'smooth'};
  for (const valid of [false,true]) {
    const {probe,changes} = fixture(()=>reply(valid ? {...accepted,tier:'smooth',kind:'downgrade'} : {ok:false,code:'ACK_EXPIRED'}));
    assert.equal((await probe._applyDecision(down,'downgrade')).ok,valid);
    assert.deepEqual(changes,valid ? [['balanced','smooth']] : []);
    assert.equal(probe.tier,valid ? 'smooth' : 'balanced');
  }
});
test('quality receipt: local watchdog includes the exact 5000 ms deadline', async()=>{
  for (const elapsed of [4999,5000,5001]) {
    let done;
    const {probe,scheduler,changes} = fixture(()=>new Promise(resolve=>{done=resolve;}));
    const pending = probe._applyDecision({...decision,mustAckByMs:scheduler.now()+5000},'upgrade');
    scheduler.advance(elapsed);
    done(reply(accepted));
    const result = await pending;
    assert.equal(result.ok,elapsed<=5000,'client elapsed '+elapsed);
    assert.equal(changes.length,elapsed<=5000?1:0);
    assert.equal(probe.pendingAck,null);
    assert.equal(scheduler.pendingCount(),0);
  }
});

function policyFixture() {
  const pending = [], policies = [], pressure = [];
  const {QFQualityProbe} = loadWebapp().__qf;
  const probe = QFQualityProbe({sessionId:'local',scheduler:new ManualScheduler(),
    fetchFn:() => new Promise(resolve => pending.push(resolve)),
    onPolicy:tier => policies.push(tier),
    onBackpressure:(level,action) => pressure.push([level,action]),
  });
  const hold = (tier, backpressure = null) => ({ok:true,tier,decision:{decision:null,reason:'hold'},backpressure});
  return {probe,pending,policies,pressure,hold};
}
test('B26 measured setting never follows the local policy default, failure responses or invalid pressure pairs', async () => {
  const {probe,pending,policies,pressure,hold} = policyFixture();
  assert.equal(probe.tier,'balanced');
  assert.equal(probe.confirmedPolicyTier,null);
  for (const invalid of [reply(hold('original',{level:'L3',action:'drop-to-keyframe'}),500),
    reply({...hold('original'),ok:false}),reply(hold('prototype'))]) {
    const f=probe.sendOnce(); pending.shift()(invalid); await f;
  }
  assert.deepEqual(policies,[]);
  assert.deepEqual(pressure,[]);
  const query=probe.sendOnce();
  pending.shift()(reply(hold('clear',{level:{toString:null},action:'drop-to-keyframe'})));
  await query;
  assert.deepEqual(policies,['clear']);
  assert.deepEqual(pressure,[[null,null]]);
});
test('B26 latest policy cannot regress after reordered transport or late replies after stop', async () => {
  const {probe,pending,policies,pressure,hold} = policyFixture();
  const old=probe.sendOnce(), fresh=probe.sendOnce();
  pending.pop()(reply(hold('clear',{level:'L1',action:'reduce-fps'})));
  await fresh;
  pending.shift()(reply(hold('original',{level:'L3',action:'drop-to-keyframe'})));
  assert.equal((await old).code,'SUPERSEDED');
  const gone=probe.sendOnce();
  probe.stop();
  pending.shift()(reply(hold('original',{level:'L3',action:'drop-to-keyframe'})));
  assert.equal((await gone).code,'ABORTED');
  assert.deepEqual(policies,['clear',null]);
  assert.deepEqual(pressure,[['L1','reduce-fps']]);
  assert.equal(probe.confirmedPolicyTier,null);
});
test('B26 a policy ACK stays distinct from an in-flight older probe and from hardware readback', async () => {
  const {probe,pending,policies,hold} = policyFixture();
  const old=probe.sendOnce(), ack=probe._applyDecision(decision,'upgrade');
  pending.pop()(reply({...accepted,receiptType:'client-ack',encoderApplied:null}));
  assert.equal((await ack).ok,true);
  pending.shift()(reply(hold('balanced')));
  assert.equal((await old).code,'SUPERSEDED');
  assert.equal(probe.confirmedPolicyTier,'clear');
  assert.deepEqual(policies,['clear']);
  assert.equal(probe.encoderApplied,undefined);
});
