'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');

let origin, service, upstream, dir, ext;
const connections = new Map(), requests = new Map(), cookies = [];
const count = (m, key) => m.get(key) || 0;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-presence-http-'));
  upstream = new WebSocketServer({host:'127.0.0.1', port:0});
  await once(upstream, 'listening');
  upstream.on('connection', (socket, req) => {
    const cookie = req.headers.cookie || '';
    cookies.push(cookie);
    const id = /xid=([^;]*)/.exec(cookie)?.[1] || '';
    connections.set(id, count(connections,id) + 1);
    if (id === 'reject') return socket.send(JSON.stringify({action:'close'}));
    if (id === 'offline') return socket.terminate();
    if (id === 'hang-auth') return;
    const user = id === 'other' ? 'bob' : 'alice';
    socket.on('message', data => {
      const msg = JSON.parse(data.toString());
      if (msg.action !== 'nodes') return;
      requests.set(id, count(requests,id) + 1);
      if (id === 'hang-nodes') return;
      if (id === 'revoke') ext.revokeSingleXid(require('node:crypto').createHash('sha256').update('revoke.fixture').digest('hex'), 'alice');
      const nodes = {'mesh//1':[{_id:'node//PC', name:user + ' desktop', conn:1}]};
      socket.send(JSON.stringify({action:'nodes', responseid:msg.responseid, nodes}));
    });
    if (id === 'slow-auth') {
      return setTimeout(() => socket.send(JSON.stringify({action:'userinfo',userinfo:{_id:'user//alice'}})), 75);
    }
    socket.send(JSON.stringify({action:'userinfo',userinfo:{_id:'user//'+user}}));
  });
  require('./isolated-ext.cjs').isolate(dir);
  process.env.QFEXT_MC_URL='ws://127.0.0.1:'+upstream.address().port;
  ext = require('../server');
  service = ext.createExtServer();
  service.listen(0,'127.0.0.1');
  await once(service,'listening');
  origin = 'http://127.0.0.1:'+service.address().port;
});

test.after(async () => {
  for (const socket of upstream.clients) socket.terminate();
  if (service) {
    service.closeAllConnections();
    await new Promise(resolve => service.close(resolve));
  }
  await new Promise(resolve => upstream.close(resolve));
  fs.rmSync(dir, {recursive:true, force:true});
});

async function get(id, url = '/api/device/presence?nodeid=PC') {
  const headers = id ? {cookie:'unrelated=ignored; xid='+id+'; xid.sig=fixture'} : {};
  const response = await fetch(origin+url, {headers});
  return {status:response.status, body:await response.json()};
}

test('D07 cold check reuses its verified socket and warm checks hit account-scoped caches',async () => {
  for (const id of ['cold','other']) {
    const first = await get(id);
    assert.equal(first.status,200);
    assert.equal(first.body.code,'ONLINE');
    assert.equal(first.body.name, (id === 'other' ? 'bob' : 'alice')+' desktop');
    assert.equal((await get(id)).body.code,'ONLINE');
    assert.equal(count(connections,id),1);
    assert.equal(count(requests,id),1);
  }
  assert.ok(cookies.every(value=>!value.includes('unrelated')));
});

test('D07 concurrent checks of one cookie share validation and node lookup',async () => {
  const checks = await Promise.all(Array.from({length:6},()=>get('slow-auth')));
  assert.ok(checks.every(check => check.body.code === 'ONLINE'));
  assert.equal(count(connections,'slow-auth'),1);
  assert.equal(count(requests,'slow-auth'),1);
});

test('D07 missing or rejected cookies remain unauthorized and never query devices',async () => {
  assert.equal((await get('')).status,401);
  assert.equal((await get('reject')).status,401);
  const attempts=count(connections,'reject');
  assert.equal((await get('reject')).status,401);
  assert.equal(count(connections,'reject'),attempts);
  assert.equal(count(requests,'reject'),0);
});

test('D07 network failure leaves login intact, gives no device state and is not cached',async () => {
  const first = await get('offline');
  assert.equal(first.body.code,'TIMEOUT');
  assert.equal(first.body.name,'');
  const attempts=count(connections,'offline');
  await get('offline');
  assert.ok(count(connections,'offline') > attempts);
});

test('D07 session revoked during device lookup cannot return or retain device data',async () => {
  const first = await get('revoke');
  assert.equal(first.status,401);
  assert.equal(first.body.name,undefined);
  assert.equal((await get('revoke')).status,401);
  assert.equal(count(requests,'revoke'),1);
});

test('D07 a stalled handshake or node list has one 8 s budget and releases every socket', {timeout:27000},async () => {
  const start=performance.now();
  const replies=await Promise.all(['hang-auth','hang-nodes'].map(id=>get(id)));
  const elapsed=Math.round(performance.now()-start);
  console.log('presence deadline elapsed_ms='+elapsed+' authSockets='+count(connections,'hang-auth')+
    ' nodesSockets='+count(connections,'hang-nodes')+' nodesRequests='+count(requests,'hang-nodes'));
  for (const r of replies) {
    assert.equal(r.status,200);
    assert.equal(r.body.code,'TIMEOUT');
    assert.equal(r.body.name,'');
  }
  // Permit scheduling/network noise around the 8s server deadline. There
  // can be no second timeout window, even on a completely cold request.
  assert.ok(elapsed<9600, 'the stages must share one timeout');
  assert.equal(count(connections,'hang-auth'),1);
  assert.equal(count(connections,'hang-nodes'),1);
  assert.equal(count(requests,'hang-auth'),0);
  assert.equal(count(requests,'hang-nodes'),1);
  for(let i=0;i<40 && upstream.clients.size;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(upstream.clients.size,0);
});

test('A07 upstream loss cannot impersonate an expired mobile login or run a heartbeat',async()=>{
  for (const route of ['/license/api/me','/points/api/me','/points/api/heartbeat']) {
    const request = id => fetch(origin+route, {
      method:route.endsWith('/heartbeat')?'POST':'GET',
      headers:{cookie:'xid='+id+'; xid.sig=fixture'},
    });
    const interrupted = await request('offline');
    assert.equal(interrupted.status,503,route);
    const body = await interrupted.json();
    assert.equal(body.code,'SESSION_CHECK_UNAVAILABLE');
    assert.equal(body.forceLogout,undefined);
    assert.equal(body.user,undefined);
    assert.equal((await request('reject')).status,401,route);
    const accepted = await request('cold');
    assert.equal(accepted.status,200,route);
    assert.equal((await accepted.json()).ok,true);
  }
});
