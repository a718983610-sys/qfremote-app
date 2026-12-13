'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const {createThemeCore} = require('./theme-core');
const {createThemeAiCore, createMockAdapter} = require('./theme-ai-core');
function fixture(t, params = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b6-theme-gate-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const core = createThemeCore({dataDir:dir});
  core.select('member','paper',true);
  const ai = createThemeAiCore({dataDir:dir, themeCore:core, adapter:createMockAdapter(), ...params});
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+c0mMAAAAASUVORK5CYII=';
  function run() {
    const reply = ai.submit('MeMbEr',{dataUrl}, true);
    assert.equal(reply.status,202);
    return ai.whenDone(reply.json.job.id);
  }
  return {core, ai, run, dir};
}

for (const reason of ['expired', 'unreadable', 'invalid', 'missing']) {
  test('AI does not forward input when eligibility is ' + reason, async t => {
    let started = false;
    const proFor = () => { if (reason === 'unreadable') throw new Error('private error');
      return reason === 'expired' ? false : 'false'; };
    const {run,core,dir} = fixture(t, {proFor: reason === 'missing' ? undefined : proFor,
      adapter:{...createMockAdapter(), generate:async () => { started = true; }}});
    const done = await run();
    assert.equal(done.state,'failed');
    assert.equal(done.error.code,reason === 'expired' ? 'PRO_REQUIRED' : 'ENTITLEMENT_UNAVAILABLE');
    assert.equal(started,false);
    assert.equal(core.viewOf('member',true).selected,'paper');
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'theme-ai-jobs.json'),'utf8'), /_image|private error/);
  });
}

test('eligibility changes while moderation is pending prevent forwarding', async t => {
  let active = true; let started = false;
  const {run} = fixture(t, {proFor: () => active,
    moderator: async () => { active = false; return {ok:true}; },
    adapter:{...createMockAdapter(), generate:async () => { started = true; }}});
  assert.equal((await run()).error.code,'PRO_REQUIRED');
  assert.equal(started,false);
});

test('Pro expires during generation: no late theme write and retry works after renewal', async t => {
  let active = true, count = 0;
  const mock = createMockAdapter();
  const {core,run,ai} = fixture(t, {proFor: u => {assert.equal(u,'member');return active;},
    adapter:{...mock,generate:async req => {const output = await mock.generate(req);
      if (!count++) active = false; return output; }}});
  const stale = await run();
  assert.equal(stale.state,'failed');
  assert.equal(stale.error.code,'PRO_REQUIRED');
  assert.equal(core.viewOf('member',true).selected,'paper');
  assert.equal(ai.status('member',true).aiReady,false);
  active = true;
  assert.equal((await run()).state,'succeeded');
  assert.equal(core.viewOf('member',true).selected,'ai-custom');
});
