'use strict';

// 在本机临时目录里真实拉起 friends / forum 进程，直接打接收端 HTTP 接口。
// 只监听 127.0.0.1，MeshCentral 地址指向本机空端口，不连任何线上主机。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const INTERNAL = 'test-internal-secret-not-real';
const DELETE = 'test-delete-secret-not-real';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function request(mod, port, pathname, body, headers) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify({ subject: 'test-user', operationId: 'test-job',
      idempotencyKey: 'test-job/delete-social', ...body }));
    const req = mod.request({
      host: '127.0.0.1', port, path: pathname, method: 'POST', rejectUnauthorized: false,
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': data.length }, headers || {}),
    }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(b); } catch (e) { parsed = { raw: b }; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function waitUp(mod, port, child, log) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error('server exited early: ' + log());
    const ok = await new Promise((resolve) => {
      const req = mod.request({ host: '127.0.0.1', port, path: '/', method: 'GET', rejectUnauthorized: false }, (res) => { res.resume(); resolve(true); });
      req.on('error', () => resolve(false));
      req.end();
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start: ' + log());
}

function launch(script, env, fixture = true) {
  let out = '';
  const child = spawn(process.execPath,
    fixture ? ['--require', path.join(__dirname, 'social-fixture.cjs'), script] : [script], {
    cwd: root,
    env: Object.assign({}, process.env, env, { QFEXT_ACCOUNT_DELETE_EXECUTE: '' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  return { child, log: () => out };
}

const dual = { 'x-qf-internal-secret': INTERNAL, 'x-qf-delete-secret': DELETE };

test('friends HTTPS requires authority and both keys, retries chat and gate failures', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-frd-http-'));
  const key = path.join(dir, 'k.pem');
  const cert = path.join(dir, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  const port = await freePort();
  const stateFile = path.join(dir, 'state.json');
  const friendsFile = path.join(dir, 'friends.json');
  const chatDataFile = path.join(dir, 'chat-data.json');
  fs.writeFileSync(stateFile, JSON.stringify({
    friends: { alice: { bob: { at: 1 } }, bob: { alice: { at: 1 } } },
    requests: [{ id: 'r1', from: 'alice', to: 'carol' }],
    shares: [],
    sessions: { s1: { user: 'Alice' }, s2: { user: 'bob' } },
  }));
  fs.writeFileSync(chatDataFile, JSON.stringify({ keys: { alice: { pub: 'owned' }, bob: { pub: 'peer' } }, sessions: { c1: { user: 'alice' }, c2: { user: 'bob' } }, messages: {}, graveyard: {}, vault: {}, readMarks: {}, traces: {}, events: [], eventSeq: 0 }));
  const cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    port, bind: '127.0.0.1', tlsKey: key, tlsCert: cert,
    mcUrl: 'wss://127.0.0.1:9/control.ashx',
    stateFile, logFile: path.join(dir, 'friends.log'), sharesLogFile: path.join(dir, 'shares.log'), friendsFile,
    chatDataFile, chatLogFile: path.join(dir, 'chat.log'), supportDataDir: path.join(dir, 'support'),
  }));
  const secretFile = path.join(dir, 'internal.secret');
  fs.writeFileSync(secretFile, INTERNAL + '\n');
  const env = {
    QFFRD_CONFIG: cfgFile,
    QFCHAT_CONFIG: path.join(dir, 'no-chat-config.json'),
    QFLIC_SECRET_FILE: secretFile,
    QFEXT_DELETE_SECRET: DELETE,
    QFLIC_INTERNAL_SECRET: '',
  };
  env.QFEXT_SOCIAL_DELETE = '';
  const { child, log } = launch(path.join(root, 'server/friends/server.js'), env);
  t.after(() => { try { child.kill('SIGKILL'); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  await waitUp(https, port, child, log);
  const purge = '/internal/account-delete-purge';

  // 没有双钥：拒绝
  const noKey = await request(https, port, purge, { username: 'alice' }, {});
  assert.equal(noKey.status, 403);
  assert.equal(noKey.body.code, 'DUAL_KEY');
  const oneKey = await request(https, port, purge, { username: 'alice' }, { 'x-qf-internal-secret': INTERNAL, 'x-qf-delete-secret': 'wrong' });
  assert.equal(oneKey.status, 403);

  const wrong = await request(https, port, purge, { username: 'alice', subject: 'replacement' }, dual);
  assert.equal(wrong.status, 409);
  assert.ok(JSON.parse(fs.readFileSync(stateFile)).friends.alice);
  // 聊天存储写不进去：不能报成功
  fs.mkdirSync(chatDataFile + '.tmp');
  const chatFail = await request(https, port, purge, { username: 'alice' }, dual);
  assert.equal(chatFail.status, 409, log());
  assert.equal(chatFail.body.code, 'CHAT_PURGE');
  fs.rmdirSync(chatDataFile + '.tmp');

  // 好友闸口文件写不进去：不能报成功
  fs.mkdirSync(friendsFile + '.tmp', { recursive: true });
  const gateFail = await request(https, port, purge, { username: 'alice' }, dual);
  assert.equal(gateFail.status, 409, log());
  assert.equal(gateFail.body.code, 'FRIENDS_GATE_IO');
  fs.rmdirSync(friendsFile + '.tmp');

  // 只有测试子进程有合成的批准和账号归属回执。
  const ok = await request(https, port, purge, { username: 'alice' }, dual);
  assert.equal(ok.status, 200, log() + JSON.stringify(ok.body));
  assert.equal(ok.body.ok, true);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.friends.alice, undefined);
  assert.equal(state.friends.bob.alice, undefined);
  assert.equal(state.sessions.s1, undefined);
  assert.ok(state.sessions.s2);
  const chat = JSON.parse(fs.readFileSync(chatDataFile, 'utf8'));
  assert.equal(chat.sessions.c1, undefined);
  assert.ok(chat.sessions.c2);
  assert.equal(chat.keys.alice, undefined);
  assert.equal(chat.keys.bob.pub, 'peer');
  assert.equal(ok.body.service, 'friends');
  assert.equal(ok.body.operationId, 'test-job');
  const gate = JSON.parse(fs.readFileSync(friendsFile, 'utf8'));
  assert.deepEqual(gate.pairs, []);

  const again = await request(https, port, purge, { username: 'alice' }, dual);
  assert.equal(again.status, 200);
  assert.equal(again.body.ok, true);
});

test('forum receiver: dual key only, failed session save is retried and persisted', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-forum-http-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'posts.json'), JSON.stringify({ seq: 1, items: { p1: { author: 'alice', title: 't' } } }));
  fs.writeFileSync(path.join(dataDir, 'replies.json'), JSON.stringify({ seq: 0, items: {} }));
  fs.writeFileSync(path.join(dataDir, 'profiles.json'), JSON.stringify({ alice: { nickname: 'A' } }));
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify({ f1: { user: 'Alice' }, f2: { user: 'bob' } }));
  const port = await freePort();
  const cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    port, bind: '127.0.0.1', dataDir, logFile: path.join(dir, 'forum.log'),
    mcUrl: 'wss://127.0.0.1:9/control.ashx', svcUser: 'x', svcPass: 'y',
  }));
  const env = {
    QFFORUM_CONFIG: cfgFile,
    QFLIC_INTERNAL_SECRET: INTERNAL,
    QFEXT_DELETE_SECRET: DELETE,
    QFEXT_SOCIAL_DELETE: '',
  };
  const blocked = launch(path.join(root, 'server/forum/server.js'), env, false);
  try {
    await waitUp(http, port, blocked.child, blocked.log);
    const fail = await request(http, port, '/api/forum/internal/account-delete-purge', { username: 'alice' }, dual);
    assert.equal(fail.status, 403);
    assert.equal(fail.body.code, 'DELETE_NOT_APPROVED');
    assert.ok(JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'))).f1);
  } finally {
    const stopped = require('node:events').once(blocked.child, 'exit');
    blocked.child.kill('SIGKILL');
    await stopped;
  }
  const { child, log } = launch(path.join(root, 'server/forum/server.js'), env);
  t.after(() => { try { child.kill('SIGKILL'); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  await waitUp(http, port, child, log);
  const purge = '/api/forum/internal/account-delete-purge';

  const noKey = await request(http, port, purge, { username: 'alice' }, {});
  assert.equal(noKey.status, 403);
  assert.equal(noKey.body.code, 'DUAL_KEY');

  // 会话文件写不进去，必须报告失败。
  const sessionsFile = path.join(dataDir, 'sessions.json');
  fs.mkdirSync(sessionsFile + '.tmp');
  const fail = await request(http, port, purge, { username: 'alice' }, dual);
  assert.equal(fail.status, 409, log());
  assert.equal(fail.body.code, 'FORUM_IO');
  assert.ok(JSON.parse(fs.readFileSync(sessionsFile, 'utf8')).f1, 'disk still has the session after failed save');
  fs.rmdirSync(sessionsFile + '.tmp');

  // 重试仍须确认落盘。
  const retry = await request(http, port, purge, { username: 'alice' }, dual);
  assert.equal(retry.status, 200, log() + JSON.stringify(retry.body));
  assert.equal(retry.body.service, 'forum');
  const disk = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  assert.equal(disk.f1, undefined);
  assert.ok(disk.f2);
  const posts = JSON.parse(fs.readFileSync(path.join(dataDir, 'posts.json'), 'utf8'));
  assert.equal(posts.items.p1, undefined);
});

test('forum receiver: repaired startup database is reloaded and damaged profiles are refused', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-forum-http-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'posts.json'), JSON.stringify({ seq: 1, items: { p1: { author: 'alice', title: 't' } } }));
  fs.writeFileSync(path.join(dataDir, 'replies.json'), JSON.stringify({ seq: 0, items: {} }));
  fs.writeFileSync(path.join(dataDir, 'profiles.json'), JSON.stringify({ alice: { nickname: 'A' } }));
  fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify({ f1: { user: 'Alice' }, f2: { user: 'bob' } }));
  fs.writeFileSync(path.join(dataDir, 'posts.json'), '{broken');
  const port = await freePort();
  const cfgFile = path.join(dir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    port, bind: '127.0.0.1', dataDir, logFile: path.join(dir, 'forum.log'),
    mcUrl: 'wss://127.0.0.1:9/control.ashx', svcUser: 'x', svcPass: 'y',
  }));
  const env = {
    QFFORUM_CONFIG: cfgFile,
    QFLIC_INTERNAL_SECRET: INTERNAL,
    QFEXT_DELETE_SECRET: DELETE,
    QFEXT_SOCIAL_DELETE: '',
  };
  const { child, log } = launch(path.join(root, 'server/forum/server.js'), env);
  t.after(() => { try { child.kill('SIGKILL'); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  await waitUp(http, port, child, log);
  const purge = '/api/forum/internal/account-delete-purge';

  fs.writeFileSync(path.join(dataDir, 'posts.json'), JSON.stringify({ seq: 1, items: { p1: { author: 'alice', title: 'keep me' } } }));
  const noKey = await request(http, port, purge, { username: 'alice' }, {});
  assert.equal(noKey.status, 403);
  assert.equal(noKey.body.code, 'DUAL_KEY');

  const postsFile = path.join(dataDir, 'posts.json');
  const profilesFile = path.join(dataDir, 'profiles.json');
  fs.writeFileSync(profilesFile, '{broken');
  const damaged = await request(http, port, purge, { username: 'alice' }, dual);
  assert.equal(damaged.status, 503);
  assert.equal(damaged.body.code, 'DB_NOT_READY');
  assert.equal(fs.readFileSync(profilesFile, 'utf8'), '{broken');
  fs.writeFileSync(profilesFile, JSON.stringify({ alice: { nickname: 'A' }, bob: { nickname: 'B' } }));
  const repaired = await request(http, port, purge, { username: 'alice' }, dual);
  assert.equal(repaired.status, 200, log());
  assert.equal(JSON.parse(fs.readFileSync(postsFile, 'utf8')).items.p1, undefined);
  assert.ok(JSON.parse(fs.readFileSync(profilesFile, 'utf8')).bob);
});
