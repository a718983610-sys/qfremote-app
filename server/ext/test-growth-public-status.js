'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const growth = require('./growth-core');
const source = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const snippet = /\/\/ BEGIN growth-public-read\r?\n([\s\S]+?)\r?\n    \/\/ END growth-public-read/.exec(source);
assert.ok(snippet, 'public route test binds to the actual handler segment');
// Compile only this small handler; do not start the service or initialize any ledger.
const handle = new Function('req', 'res', 'p', 'growthLedger', 'Date', 'sendJson', 'sendHtml', snippet[1]);
const now = Date.parse('2029-12-31T12:00:00+08:00');
function invoke(uri, ledger, http = 'GET', t = now) {
  return handle({method:http}, {}, uri, ledger, {now:() => t},
    (_, code, body) => ({type:'json',code,body}), (_, code, body) => ({type:'html',code,body}));
}
const ledger = launched => ({activity:t => growth.activityState(t, {launched})});
test('absent ledger reports service unavailable on both public surfaces', () => {
  assert.deepEqual(invoke('/growth/api/activity', null),
    {type:'json',code:503,body:{ok:false,code:'GROWTH_UNAVAILABLE'}});
  const html = invoke('/growth/activity', null);
  assert.equal(html.code, 503);
  assert.match(html.body, /活动状态暂不可用/);
  assert.doesNotMatch(html.body, /活动进行中/);
});
test('owner flag and Beijing cut-off match the authoritative activity ledger', () => {
  const t0 = Date.parse('2030-01-02T00:00:00+08:00');
  for (const [enabled,t,state,visible] of [
    [false,now,'not_launched',false],
    [true,t0-1,'open',true],
    [true,t0,'ended',false],
  ]) {
    const api = invoke('/growth/api/activity', ledger(enabled), 'GET', t);
    const html = invoke('/growth/activity', ledger(enabled), 'GET', t);
    assert.equal(api.code, 200);
    assert.equal(api.body.state, state);
    assert.equal(api.body.entranceVisible, visible);
    assert.equal(api.body.automaticExtension, false);
    assert.equal(api.body.endInclusive, '2030-01-01');
    assert.equal(html.body.includes('活动进行中'), visible);
  }
});
test('public branch does not handle writes or any person-specific route', () => {
  const unused = {activity:() => { throw new Error('must not call anything'); }};
  assert.equal(invoke('/growth/api/activity', unused, 'POST'), undefined);
  assert.equal(invoke('/growth/api/me', unused), undefined);
  assert.equal(invoke('/growth/api/claim-permanent-pro', unused, 'POST'), undefined);
  assert.equal(invoke('/growth/activity/', unused), undefined);
  assert.equal((source.match(/p === '\/growth\/api\/activity'/g)||[]).length, 2,
    'the one public handler compares the path only to dispatch and choose format');
});
