'use strict';
// Run with: node --test server/forum/test-b10-forum.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { serviceFixture } = require('../../tests/service-fixture.cjs');
const admin = { 'X-Forum-Admin': 'fixture-admin' };
const empty = '{"seq":0,"items":{}}';
function store(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-forum-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(t, dir) {
  return serviceFixture(t, 'server/forum/server.js', 'QFFORUM_CONFIG', { config: { dataDir: dir } });
}
const post = (f, route, body, cookie, headers) => f.request('/api/forum/' + route, { method: 'POST', body, cookie, headers });
const draft = { board: 'general', title: '建议优化设备状态', body: '断开后能否展示最后在线时间？' };
const login = async f => (await post(f, 'login', { username: 'alice001', password: 'fixture-password' })).cookie;
const review = (f, id, decision) => post(f, 'admin/review', { type: 'post', id, decision }, null, admin);
async function unavailable(f) {
  for (const [route, headers] of [['/health'], ['/api/forum/posts'], ['/api/forum/boards'], ['/api/forum/admin/queue', admin]]) {
    const r = await f.request(route, { headers });
    assert.equal(r.status, 503, route);
    assert.deepEqual([r.json.ok, r.json.code], [false, 'DB_NOT_READY']);
    assert.equal(r.json.posts, undefined);
  }
  assert.equal((await f.request('/api/forum/admin/queue')).status, 401);
  assert.equal((await post(f, 'admin/sync', {}, null, admin)).status, 503);
  assert.equal((await post(f, 'posts', draft)).status, 503);
  assert.equal((await post(f, 'logout', {})).status, 200);
  assert.equal((await f.request('/forum')).status, 200);
}
for (const [name, posts, replies] of [
  ['truncated posts', '{"seq":2,', empty],
  ['array in place of reply index', empty, '{"seq":0,"items":[]}'],
  ['invalid item', empty, '{"seq":1,"items":{"r1":{"id":"r1","postId":"p1"}}}'],
  ['only one file', empty, null],
  ['bad index counter', '{"seq":-1,"items":{}}', empty],
]) test('no reset on two consecutive boots: ' + name, async t => {
  const dir = store(t);
  fs.writeFileSync(path.join(dir, 'posts.json'), posts);
  if (replies !== null) fs.writeFileSync(path.join(dir, 'replies.json'), replies);
  for (let n = 0; n < 2; n++) {
    const f = await fixture(t, dir);
    await unavailable(f);
    assert.equal(f.commands.length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'posts.json'), 'utf8'), posts);
    if (replies !== null) assert.equal(fs.readFileSync(path.join(dir, 'replies.json'), 'utf8'), replies);
    else assert.equal(fs.existsSync(path.join(dir, 'replies.json')), false);
  }
});
test('old quarantine marker blocks first-run reset; repaired files require a fresh boot', async t => {
  const dir = store(t);
  fs.writeFileSync(path.join(dir, 'posts.json.corrupt-123-abc'), 'saved original');
  const f = await fixture(t, dir);
  await unavailable(f);
  for (const name of ['posts.json', 'replies.json']) fs.writeFileSync(path.join(dir, name), empty);
  await unavailable(f);
  const restarted = await fixture(t, dir);
  assert.equal((await restarted.request('/api/forum/posts')).json.total, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'posts.json.corrupt-123-abc'), 'utf8'), 'saved original');
});
test('normal cold start, review and reply survive a fresh load with the same IDs', async t => {
  const dir = store(t), f = await fixture(t, dir), cookie = await login(f);
  const r = await post(f, 'posts', draft, cookie);
  assert.equal(r.json.pending, true);
  const a = await review(f, r.json.id, 'approve');
  assert.deepEqual(a.json, { ok: true, type: 'post', id: r.json.id, status: 'published' });
  const reply = await post(f, 'posts/' + r.json.id + '/replies', { body: '补充一个具体使用场景，在电脑列表显示。' }, cookie);
  assert.equal(reply.json.ok, true);
  const restarted = await fixture(t, dir);
  const item = (await restarted.request('/api/forum/posts/' + r.json.id, { cookie })).json;
  assert.equal(item.post.title, draft.title);
  assert.equal(item.replies[0].id, reply.json.id);
});
test('failed content write cannot count a rejection or leak a success log or publish dirty memory', { timeout: 3000 }, async t => {
  const dir = store(t), f = await fixture(t, dir), cookie = await login(f);
  const r = await post(f, 'posts', draft, cookie);
  const posts = path.join(dir, 'posts.json'), original = fs.readFileSync(posts, 'utf8');
  fs.mkdirSync(posts + '.tmp'); // deterministic write failure even when running as root
  const a = await review(f, r.json.id, 'reject');
  assert.equal(a.status, 503);
  fs.rmdirSync(posts + '.tmp');
  await unavailable(f);
  assert.equal(fs.readFileSync(posts, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'))).alice001.rejectEvents, []);
  const events = await f.request('/api/forum/admin/modlog', { headers: admin });
  assert.equal(events.json.entries.some(e => e.action === 'review-reject'), false);
  const restarted = await fixture(t, dir);
  const q = await restarted.request('/api/forum/admin/queue', { headers: admin });
  assert.equal(q.json.pendingPosts[0].id, r.json.id);
});
test('failed clear preserves prior mute and reports failure, then permits confirmed retry', { timeout: 3000 }, async t => {
  const dir = store(t), f = await fixture(t, dir);
  const mute = mode => post(f, 'admin/mute', { username: 'alice001', mode }, null, admin);
  assert.equal((await mute('permanent')).json.ok, true);
  const tmp = path.join(dir, 'profiles.json.tmp');
  fs.mkdirSync(tmp);
  assert.equal((await mute('clear')).status, 500);
  assert.equal((await f.request('/api/forum/admin/queue', { headers: admin })).json.muted[0].user, 'alice001');
  fs.rmdirSync(tmp);
  assert.deepEqual((await mute('clear')).json, { ok: true, username: 'alice001', mute: { permanent: false, until: null } });
});
test('missing initial log is empty; unreadable and malformed logs are not empty success', async t => {
  const f = await fixture(t, store(t)), log = path.join(f.dir, 'service.log');
  const logs = () => f.request('/api/forum/admin/modlog', { headers: admin });
  await logs(); // fixture 的同步连接可能先写入 sync-failed，模拟首次读取前的日志轮转
  if (fs.existsSync(log)) fs.renameSync(log, log + '.old');
  assert.equal((await logs()).json.total, 0);
  fs.mkdirSync(log);
  assert.equal((await logs()).status, 503);
  fs.rmdirSync(log);
  fs.writeFileSync(log, '{"action":"login-ok"}\n{"broken"');
  assert.equal((await logs()).json.code, 'LOG_UNAVAILABLE');
  fs.writeFileSync(log, '{"action":"login-ok"}\n');
  assert.equal((await logs()).json.total, 1);
});
