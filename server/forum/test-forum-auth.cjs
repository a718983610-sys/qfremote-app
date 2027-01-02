'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { serviceFixture } = require('../../tests/service-fixture.cjs');

const fixture = t => serviceFixture(t, 'server/forum/server.js', 'QFFORUM_CONFIG', {
  config: {sessionTtlMs: 3600_000}, consoleUser: 'alice001',
});
const consoleJar = 'xid=fixture-a; xid.sig=fixture-signature';
const post = (f, action, cookie = consoleJar, body = {}) =>
  f.request('/api/forum/' + action, {method: 'POST', cookie, body});

test('explicit logout stops direct and token login for this console session', async t => {
  const f = await fixture(t);
  const logout = await post(f, 'logout');
  for (const route of ['sso', 'sso-token']) {
    const expired = await post(f, route, '');
    assert.equal(expired.status, 401);
    assert.equal(expired.json.code, 'CONSOLE_SIGN_IN_REQUIRED');
    const stopped = await post(f, route, consoleJar + '; ' + logout.cookie);
    assert.equal(stopped.status, 401);
    assert.equal(stopped.json.code, 'FORUM_SIGNED_OUT');
    assert.equal(stopped.headers.has('set-cookie'), false);
  }
  const different = await post(f, 'sso-token', 'xid=fixture-b; xid.sig=changed; ' + logout.cookie);
  assert.equal(different.status, 200);
});

test('sign-out without a console cookie cannot be ignored by a native handoff', async t => {
  const f = await fixture(t);
  const out = await post(f,'logout','');
  const retry = await post(f, 'sso-token', consoleJar + '; ' + out.cookie);
  assert.equal(retry.json.code, 'FORUM_SIGNED_OUT');
  assert.equal(retry.status, 401);
});

test('logout also cancels a pending token, including when a view has not received its marker', async t => {
  const f = await fixture(t);
  const minted = await post(f, 'sso-token');
  assert.equal(minted.status, 200);
  await post(f,'logout');
  const result = await f.request(minted.json.loginPath, {cookie:consoleJar});
  assert.equal(result.status,401);
  assert.equal(result.headers.has('set-cookie'),false);
});

for (const remember of [false, true, 'true']) {
  test('one-time handoff respects explicit remember choice ' + JSON.stringify(remember), async t => {
    const f = await fixture(t);
    const minted = await post(f,'sso-token',consoleJar,{remember});
    assert.equal(minted.status,200);
    const result = await f.request(minted.json.loginPath, {cookie:consoleJar});
    assert.equal(result.status,302);
    const cookie = result.headers.getSetCookie().find(v => v.startsWith('qfr_frm='));
    assert.match(cookie,/HttpOnly/);
    assert.ok(cookie.includes('Max-Age='+(remember===true ? 2592000 : 3600)+';'));
    assert.equal((await f.request(minted.json.loginPath)).status,401);
    const me = await f.request('/api/forum/me',{cookie:result.cookie});
    assert.equal(me.json.user,'alice001');
  });
}
test('an unavailable console is distinct from a login refusal', async t => {
  const f = await serviceFixture(t, 'server/forum/server.js','QFFORUM_CONFIG',{consoleUnavailable:true});
  const outcome = await post(f,'sso-token');
  assert.equal(outcome.status,503);
  assert.equal(outcome.json.code,'CONSOLE_UNAVAILABLE');
  assert.equal(outcome.headers.has('set-cookie'),false);
});

test('a direct console sign-in still works and the returned cookie can be used', async t => {
  const f = await fixture(t);
  const r = await post(f, 'sso');
  assert.equal(r.status,200);
  assert.equal(r.json.user,'alice001');
  const me = await f.request('/api/forum/me',{cookie:r.cookie});
  assert.equal(me.json.user,'alice001');
  const out = await post(f,'logout',consoleJar+'; '+r.cookie);
  assert.equal((await f.request('/api/forum/me',{cookie:r.cookie})).json.user,null);
  assert.equal((await post(f,'sso',consoleJar+'; '+out.cookie)).json.code,'FORUM_SIGNED_OUT');
});

test('a different console session can still redeem its own pending token', async t => {
  const f = await fixture(t);
  const other='xid=fixture-b; xid.sig=changed';
  const first=await post(f,'sso-token');
  const second=await post(f,'sso-token',other);
  const out=await post(f,'logout');
  assert.equal((await f.request(first.json.loginPath)).status,401);
  assert.equal((await f.request(second.json.loginPath,{cookie:other+'; '+out.cookie})).status,302);
});
