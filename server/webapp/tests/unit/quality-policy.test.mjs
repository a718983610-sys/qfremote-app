import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadWebapp, ManualScheduler} from './load-webapp.mjs';
const hold = {ok:true, tier:'clear', decision:{decision:null,reason:'hold'}, backpressure:{level:'L1'}};
const result = (body = hold, status = 200) => ({status, json:async()=>body});
function setup() {
  const scheduler = new ManualScheduler(), queue = [];
  const {QFQualityProbe} = loadWebapp().__qf;
  const probe = QFQualityProbe({sessionId:'test',scheduler,fetchFn:()=>new Promise((resolve,reject)=>queue.push({resolve,reject}))});
  probe.start();
  return {probe,scheduler,queue};
}
test('quality policy: no evidence from errors, incomplete samples, invalid or late responses', async () => {
  const {probe,scheduler,queue} = setup();
  assert.equal(probe.policyFresh(),false);
  const send = async reply => {
    const pending = probe.sendOnce();
    const request = queue.pop();
    if (reply instanceof Error) request.reject(reply); else request.resolve(reply);
    await pending;
  };
  for (const failure of [result(hold,503),result(hold,500),result({...hold,ok:false}),result({...hold,tier:'invalid'}),
    result({...hold,decision:{decision:null,reason:'probe-incomplete'}}),result({ok:true,tier:'clear'}),result({...hold,decision:{}}),
    {status:200,json:async()=>{throw Error('bad json');}},new Error('offline')]) {
    await send(result());
    assert.equal(probe.policyFresh(),true);
    await send(failure);
    assert.equal(probe.policyFresh(),false);
    assert.equal(probe.policyPressure,null);
  }
  const pending = probe.sendOnce(), late = queue.pop();
  scheduler.advance(10001);
  late.resolve(result());
  await pending;
  assert.equal(probe.policyFresh(),false);
  probe.stop();
  assert.equal(scheduler.pendingCount(),0);
});
test('quality policy: older successes, failures and post-stop responses do not rewrite newer evidence', async () => {
  const {probe,scheduler,queue} = setup();
  const slow = probe.sendOnce(), bad = probe.sendOnce(), fresh = probe.sendOnce();
  queue[3].resolve(result());
  await fresh;
  queue[2].reject(Error('late error'));
  queue[1].resolve(result({...hold,tier:'original'}));
  await Promise.all([bad,slow]);
  assert.equal(probe.tier,'clear');
  assert.equal(probe.policyFresh(),true);
  const pending = probe.sendOnce();
  probe.stop();
  queue[4].resolve(result({...hold,tier:'smooth'}));
  await pending;
  assert.equal(probe.tier,'clear');
  assert.equal(probe.policyFresh(),false);
  assert.equal(scheduler.pendingCount(),0);
});
