import { test } from 'node:test';
import assert from 'node:assert/strict';
import {loadWebapp, ManualScheduler} from './load-webapp.mjs';

async function serialize(sample) {
  const {QFQualityProbe} = loadWebapp().__qf;
  const sent = [];
  await QFQualityProbe({
    sessionId:'optional-metrics-fixture',
    scheduler:new ManualScheduler(),
    collect:() => sample,
    fetchFn:async (url, request) => {
      assert.equal(url,'/license/api/session/probe');
      sent.push(JSON.parse(request.body).probe);
      return {status:200,json:async () => ({ok:true,tier:'balanced',decision:{decision:null}})};
    },
  }).sendOnce();
  assert.equal(sent.length,1);
  return sent[0];
}

test('missing decoder latency or queue bytes are not serialized as measured zero', async () => {
  for (const value of [undefined, null, false, true, '', '0', ' ', [], -0.5, NaN, Infinity]) {
    const probe = await serialize({decodeLagMs:value, serverQueueBytes:value});
    for (const key of ['decodeLagMs', 'serverQueueBytes']) {
      assert.ok(!Object.hasOwn(probe,key), key + ' unexpectedly serialized for ' + String(value));
    }
  }
});
test('numeric zero, decimals and the existing upper limits are preserved', async () => {
  for (const [decodeLagMs, serverQueueBytes, lag, bytes] of [
    [0,0,0,0],
    [18.75,512.5,18.75,512.5],
    [10100,80*1024*1024,10000,64*1024*1024],
  ]) {
    const probe = await serialize({decodeLagMs,serverQueueBytes});
    assert.equal(probe.decodeLagMs,lag);
    assert.equal(probe.serverQueueBytes,bytes);
  }
});
test('a partial observation does not create evidence for the other field', async () => {
  const lagOnly = await serialize({decodeLagMs:0,serverQueueBytes:null});
  assert.equal(lagOnly.decodeLagMs,0);
  assert.ok(!Object.hasOwn(lagOnly,'serverQueueBytes'));
  const queueOnly = await serialize({decodeLagMs:null,serverQueueBytes:0});
  assert.equal(queueOnly.serverQueueBytes,0);
  assert.ok(!Object.hasOwn(queueOnly,'decodeLagMs'));
});
