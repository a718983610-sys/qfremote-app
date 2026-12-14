import { test } from 'node:test';
import assert from 'node:assert/strict';
import {loadWebapp, ManualScheduler} from './load-webapp.mjs';

async function observedQueue(sample) {
  const sent = [];
  const {QFQualityProbe} = loadWebapp().__qf;
  const ctl = QFQualityProbe({
    sessionId:'queue-fixture',
    scheduler:new ManualScheduler(),
    collect:() => sample,
    fetchFn:async (url, request) => {
      assert.equal(url,'/license/api/session/probe');
      sent.push(JSON.parse(request.body).probe);
      return {status:200,json:async () => ({ok:true,tier:'balanced',decision:{decision:null}})};
    },
  });
  await ctl.sendOnce();
  assert.equal(sent.length,1);
  return sent[0];
}
test('only known integer frame counts can appear in probe telemetry', async () => {
  for (const pendingFrames of [undefined, null, false, true, '', ' ', '0', [], -1, 0.5, NaN, Infinity]) {
    const probe = await observedQueue({pendingFrames});
    assert.ok(!Object.hasOwn(probe,'pendingFrames'), 'unexpected frame count for ' + JSON.stringify(pendingFrames));
    assert.equal(probe.lossSamples,0);
  }
});
test('a genuine numeric zero and positive queue sample remain serializable', async () => {
  for (const [pendingFrames, expected] of [[0,0],[12,12],[10001,10000]]) {
    assert.equal((await observedQueue({pendingFrames})).pendingFrames,expected);
  }
});
