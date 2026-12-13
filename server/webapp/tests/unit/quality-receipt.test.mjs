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
