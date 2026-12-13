'use strict';
// node --test test-receipts.js. Local handler only, temporary data and synthetic users.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { createChatHandler, convOf } = require('./chat-server');

test('live messages, read positions and receipts use per-conversation direction', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-test-chat-'));
  const oldSecretPath = process.env.QFLIC_SECRET_FILE;
  process.env.QFLIC_SECRET_FILE = path.join(dir, 'no-profile-service');
  const ids = ['fixture-a', 'fixture-b', 'fixture-c'];
  const local = new WebSocketServer({host: '127.0.0.1', port: 0});
  await once(local, 'listening');
  let caller;
  local.on('connection', ws => ws.send(JSON.stringify({action: 'userinfo', userinfo: {name: caller}})));
  const cfg = { mcUrl: 'ws://127.0.0.1:' + local.address().port, friendsFile: path.join(dir, 'friends.json'),
    dataFile: path.join(dir, 'chat.json'), logFile: path.join(dir, 'test.log'), sessionMasterKeyFile: path.join(dir, 'test.key') };
  const [a,b,c] = ids;
  fs.writeFileSync(cfg.friendsFile, JSON.stringify({pairs: [[a,b],[a,c],[b,c]]}));
  let handler = createChatHandler(cfg);
  const app = http.createServer((req, res) => handler(req, res));
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    await new Promise(resolve => local.close(resolve));
    if (oldSecretPath === undefined) delete process.env.QFLIC_SECRET_FILE;
    else process.env.QFLIC_SECRET_FILE = oldSecretPath;
    fs.rmSync(dir, {recursive:true, force:true});
  });
  const base = 'http://127.0.0.1:' + app.address().port;
  const sessions = new Map();
  async function call(user, endpoint, body, expected = 200) {
    const headers = {'content-type':'application/json'};
    if (sessions.has(user)) headers['x-qfchat-token'] = sessions.get(user);
    const r = await fetch(base + '/chat/api/' + endpoint, {method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body)});
    assert.equal(r.status, expected, endpoint);
    return r.json();
  }
  const send = (from,to,clientMessageId) => call(from, 'send', {to, nonce: 'fixture', cipher: 'fixture', clientMessageId});
  const meta = async (user,peer) => (await call(user, 'conversations')).conversations.find(x => x.with === peer);
  const read = (user,peer,m,code) => call(user, 'read', {with: peer, msgId: m.id, seq: m.seq},code);
  for (caller of ids) {
    const login = await call(caller, 'login', {username:caller, password:'fixture-only'});
    assert.equal(login.user, caller);
    sessions.set(caller, login.token);
    await call(caller, 'keys/setup', {pub: 'fixture', wrappedPriv: {}, wrappedVault: {}});
  }
  const first = await send(b, a, 'fixture-first');
  await send(c, b, 'fixture-private');
  const other = await send(c, a, 'fixture-other');
  const next = await send(b, a, 'fixture-second');
  const own = await send(a, b, 'fixture-outgoing');
  await t.test('active entry still redirects to #chat; no separate production surface', async () => {
    const r = await fetch(base + '/chat', {redirect: 'manual'});
    assert.equal(r.status,302);
    assert.equal(r.headers.get('location'), '/#chat');
  });
  await t.test('unread excludes own outgoing, unrelated sequences and duplicate retries', async () => {
    const duplicate = await send(b,a,'fixture-second');
    assert.equal(duplicate.id, next.id);
    assert.equal(duplicate.duplicate, true);
    const cv = await meta(a,b);
    assert.equal(cv.count, 3);
    assert.equal(cv.lastSeq, own.seq);
    assert.equal(cv.lastIncomingSeq, next.seq);
    assert.equal(cv.unreadCount, 2);
    assert.equal((await meta(a,c)).unreadCount, 1);
    assert.equal((await meta(b,a)).unreadCount, 1);
  });
  await t.test('history sequence comes from live origin, not client-supplied metadata', async () => {
    await call(a, 'vault', {msgId: first.id, seq: 999, nonce:'fixture',cipher:'fixture'});
    await call(a, 'vault', {msgId: own.id, seq: 999, nonce:'fixture',cipher:'fixture'});
    const history = (await call(a,'vault?limit=20')).entries;
    assert.equal(history.find(x => x.msgId === first.id).seq,first.seq);
    assert.equal(history.find(x => x.msgId === own.id).seq,own.seq);
  });
  await t.test('only the live incoming anchor advances that peer; older ACK is monotone', async () => {
    await read(a,b,other,409);
    await read(a,b,own,409);
    await read(a,b,{id:first.id,seq:next.seq},409);
    assert.equal((await meta(a,b)).unreadCount,2);
    assert.deepEqual(await read(a,b,first), {ok:true,with:b,readSeq:first.seq});
    assert.equal((await meta(a,b)).unreadCount,1);
    assert.equal((await meta(b,a)).peerRead,first.seq);
    assert.equal((await meta(a,c)).unreadCount,1);
    assert.equal((await read(a,b,next)).readSeq,next.seq);
    assert.equal((await read(a,b,first)).readSeq,next.seq);
    assert.equal((await meta(a,b)).unreadCount,0);
  });
  await t.test('old global cursor never stores a future read; next incoming stays unread', async () => {
    const legacy = await call(a,'read',{with:b,seq:99999});
    assert.equal(legacy.readSeq,next.seq);
    const live = await send(b,a,'fixture-live');
    assert.equal((await meta(a,b)).unreadCount,1);
    await call(b,'recall',{msgId:live.id});
    await read(a,b,live,409);
    const cv = await meta(a,b);
    assert.equal(cv.unreadCount,0);
    assert.equal(cv.lastSeq,own.seq);
    assert.equal(cv.lastIncomingSeq,next.seq);
  });
  await t.test('state survives isolated restart and deleting one conversation spares the other', async () => {
    handler = createChatHandler(cfg);
    assert.equal((await meta(a,b)).myRead,next.seq);
    assert.equal((await meta(a,c)).unreadCount,1);
    await call(a,'delete-conversation',{with:b});
    assert.equal(await meta(a,b),undefined);
    assert.equal((await meta(a,c)).unreadCount,1);
    const marks = (await call(b,'poll?since=0')).read[convOf(a,b)];
    assert.equal(marks[a],next.seq);
  });
  await t.test('legacy incoming without any verifiable sequence reports unknown, not zero', async () => {
    const data = JSON.parse(fs.readFileSync(cfg.dataFile, 'utf8'));
    delete data.messages[other.id].seq;
    data.events = [];
    fs.writeFileSync(cfg.dataFile,JSON.stringify(data));
    handler = createChatHandler(cfg);
    assert.equal((await meta(a,c)).unreadCount,null);
  });
});
