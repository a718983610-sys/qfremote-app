'use strict';
// QFR-300: Windows JS clients over real loopback HTTP; Electron/OS UI not covered.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { httpSilentLogin } = require('../autologin');
const { createReconnectTicketStore } = require('../reconnect-ticket');
async function localServer(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return 'http://127.0.0.1:' + server.address().port;
}
test('silent login form preserves special characters, query and version header', async t => {
  let received;
  const base = await localServer(t, async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    received = { url: req.url, method: req.method, version: req.headers['x-qf-client-version'], fields: Object.fromEntries(new URLSearchParams(body)) };
    res.writeHead(302, { 'Set-Cookie': ['xid=fixture-session; Path=/; HttpOnly', 'xid.sig=fixture-signature; Path=/'], Location: '/console/' }); res.end();
  });
  const r = await httpSilentLogin({ baseUrl: base + '/login?next=console', username: 'fixture+user', password: 'a&b=+% 密码', clientVersion: '3.0.0' });
  assert.equal(r.ok, true); assert.equal(r.status, 302);
  assert.equal(received.url, '/login?next=console'); assert.equal(received.method, 'POST');
  assert.equal(received.fields.username, 'fixture+user'); assert.equal(received.fields.password, 'a&b=+% 密码');
  assert.equal(received.fields.action, 'login'); assert.equal(received.version, '3.0.0');
});
test('HTTP success without a session cookie is a rejected login', async t => {
  const base = await localServer(t, (_req, res) => { res.writeHead(200, { 'Set-Cookie': 'xid=; Max-Age=0' }); res.end('<form id="loginpanelform"></form>'); });
  const r = await httpSilentLogin({ baseUrl: base, username: 'fixture-user', password: 'fixture-password' });
  assert.equal(r.ok, false); assert.equal(r.isLoginPage, true);
});
test('server failure cannot create an accepted login even when a cookie is present', async t => {
  const base = await localServer(t, (_req, res) => { res.writeHead(503, { 'Set-Cookie': 'xid=fixture' }); res.end('maintenance'); });
  const r = await httpSilentLogin({ baseUrl: base, username: 'fixture-user', password: 'fixture-password' });
  assert.equal(r.ok, false); assert.equal(r.status, 503);
});
test('stalled login returns a failure within its configured timeout', async t => {
  const base = await localServer(t, () => {});
  const r = await httpSilentLogin({ baseUrl: base, username: 'fixture-user', password: 'fixture-password', timeoutMs: 50 });
  assert.equal(r.ok, false); assert.equal(r.status, 0);
});
function ticketFixture(t, response) {
  const requests = [], timers = new Set();
  const store = createReconnectTicketStore({
    baseUrl: 'http://fixture.invalid', nowSec: () => 1790000000, nowMs: () => 1790000000000,
    request: async (method, url, body) => { requests.push({ method, url, body }); return response(method, url, body); },
    timer: { setTimeout(fn, ms) { const id = setTimeout(fn, ms); timers.add(id); return id; }, clearTimeout },
  });
  t.after(() => { store.stopSession(); for (const id of timers) clearTimeout(id); });
  const ticket = body => ({ account_id: 'fixture-user', device_id: body.device_id, session_id: body.session_id, api_key_id: 'k_abcdefghij', binding_epoch: 1, grant_epoch: 1, resume_id: 'resume-0123456789abcdef', issued_at: 1790000000, expires_at: 1790000300, ticket_signature: Buffer.alloc(64, 7).toString('base64') });
  return { store, requests, ticket };
}
test('ending session while ticket issue is in flight discards the late response', async t => {
  let release;
  const f = ticketFixture(t, (_m, _u, body) => new Promise(resolve => { release = () => resolve({ status: 200, json: f.ticket(body) }); }));
  f.store.startSession(); const pending = f.store.issue({ deviceId: 'node//fixture-device' });
  f.store.stopSession('logout'); release();
  assert.equal((await pending).ok, false); assert.equal(f.store.hasUsableTicket(), false);
  assert.equal((await f.store.resume()).kind, 'no-ticket'); assert.equal(f.requests.length, 1);
});
test('network failure then successful resume consumes ticket; disconnect prevents replay', async t => {
  let failNetwork = true;
  const f = ticketFixture(t, (_m, url, body) => {
    if (url.endsWith('/issue')) return { status: 200, json: f.ticket(body) };
    if (failNetwork) { failNetwork = false; throw new Error('fixture-network'); }
    return { status: 200, json: { ok: true, session_id: body.session_id, device_id: body.device_id, binding_epoch: 1, grant_epoch: 1 } };
  });
  f.store.startSession(); assert.equal((await f.store.issue({ deviceId: 'fixture-device' })).ok, true);
  assert.equal((await f.store.resume()).kind, 'network'); assert.equal(f.store.hasUsableTicket(), true);
  assert.equal((await f.store.resume()).ok, true); assert.equal(f.store.hasUsableTicket(), false);
  f.store.stopSession(); const before = f.requests.length;
  assert.equal((await f.store.resume()).kind, 'no-ticket'); assert.equal(f.requests.length, before);
});
test('starting another device session cannot reuse previous session ticket', async t => {
  const f = ticketFixture(t, (_m, _u, body) => ({ status: 200, json: f.ticket(body) }));
  const first = f.store.startSession(); assert.equal((await f.store.issue({ deviceId: 'device-one' })).ok, true);
  const second = f.store.startSession(); assert.notEqual(first, second);
  assert.equal(f.store.hasUsableTicket(), false); assert.equal((await f.store.resume()).kind, 'no-ticket');
  assert.equal((await f.store.issue({ deviceId: 'node//device-two' })).ok, true);
  assert.equal(f.requests[1].body.device_id, 'device-two'); assert.equal(f.requests[1].body.session_id, second);
});
