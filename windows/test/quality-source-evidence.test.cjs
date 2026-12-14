'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createQfProtocolClients} = require('../qf-protocol');
const {createSessionWiring, PROBE_SAMPLE_INTERVAL_MS} = require('../session-wiring');

const root = 'https://fixture.invalid';
const probePath = root + '/license/api/session/probe';
const upgradePath = root + '/license/api/session/quality/upgrade';
function fixture() {
  const requests = [];
  let now = 1000000, id = 0, originCalls = 0;
  const pending = new Map();
  const timer = {
    setTimeout(fn, ms) {
      const key = ++id;
      pending.set(key, {fn, at:now + ms});
      return key;
    },
    clearTimeout(key) { pending.delete(key); },
  };
  const nowMs = () => now;
  const protocol = createQfProtocolClients({
    baseUrl:root, nowMs, timer,
    requestRaw:async () => { throw Error('not part of the local fixture'); },
    request:async (method, url, body) => {
      requests.push({method,url,body});
      if (url === probePath) return {status:200,json:{ok:true,tier:'balanced'}};
      if (url === upgradePath) return {status:200,json:{ok:false,code:'NO_HEALTH_WINDOW'}};
      return {status:200,json:{ok:false,code:'POLICY_OFF'}};
    },
  });
  const wiring = createSessionWiring({
    qfProtocol:protocol, probeUrl:root + '/release.json', nowMs, timer,
    request:async (method,url) => {
      assert.equal(method,'GET');
      assert.equal(url,root + '/release.json');
      originCalls++;
      now += 30;
      return {status:200};
    },
  });
  protocol.bindSession({sessionId:'local-session',agentId:'local-device'});
  return {
    protocol, wiring, requests, getOriginCount:() => originCalls,
    async advance(ms) {
      const until = now + ms;
      while (pending.size) {
        const [key, task] = [...pending].sort((a,b) => a[1].at - b[1].at)[0];
        if (task.at > until) break;
        pending.delete(key);
        now = Math.max(now,task.at);
        await task.fn();
      }
      now = Math.max(now,until);
    },
    close() { wiring.stop(); protocol.unbindSession('fixture-closed'); },
  };
}

test('the production Windows session keeps origin diagnostics out of automatic media policy', async () => {
  const fx = fixture();
  try {
    await fx.wiring.start({sessionId:'local-session',deviceId:'local-device'});
    await fx.advance(PROBE_SAMPLE_INTERVAL_MS * 62);
    assert.ok(fx.getOriginCount() >= 50, 'origin checks still run');
    const diagnostic = fx.wiring._measure();
    assert.equal(diagnostic.rttMs,30);
    assert.ok(diagnostic.lossSamples >= 50, 'origin count can reach the media threshold');
    assert.equal(fx.requests.filter(r => r.url === probePath).length,0, 'no false media-policy requests');
    assert.equal(fx.protocol.quality.getTier(),'balanced');
    assert.equal(fx.protocol.quality.getUiState().encoderApplied,null);
    assert.equal(fx.protocol.quality.canRequestUpgrade().can,false);
    const manual = await fx.protocol.quality.requestUpgrade();
    assert.equal(manual.code,'NO_HEALTH_WINDOW', 'manual attempt still obeys server refusal');
    assert.deepEqual(fx.requests.filter(r => r.url === upgradePath),[
      {method:'POST',url:upgradePath,body:{sessionId:'local-session'}},
    ]);
  } finally { fx.close(); }
});

test('a supplied media measurement still uses the existing wire shape and is not encoder proof', async () => {
  const fx = fixture();
  try {
    const media = {rttMs:30, lossPct:0, lossSamples:60, jitterMs:5};
    const result = await fx.protocol.quality.submitProbe(media);
    assert.ok(result.ok);
    assert.equal(result.encoderApplied,null);
    assert.deepEqual(fx.requests,[{method:'POST',url:probePath,body:{sessionId:'local-session',tier:'balanced',probe:media}}]);
  } finally { fx.close(); }
});
