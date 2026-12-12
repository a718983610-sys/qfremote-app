'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { serviceFixture } = require('../../tests/service-fixture.cjs');
const fixture = t => serviceFixture(t, 'server/forum/server.js', 'QFFORUM_CONFIG');
const draft = { board: 'general', title: '本地设备连接体验', body: '本地测试夹具：希望桌面连接更方便，感谢。' };
async function login(f, password = 'fixture-password') {
  return f.request('/api/forum/login', { method: 'POST', body: { username: 'alice001', password } });
}
test('guest can list boards but cannot create a post or read moderation queue', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/forum/boards')).json.boards.length, 4);
  assert.equal((await f.request('/api/forum/posts', { method: 'POST', body: draft })).status, 401);
  assert.equal((await f.request('/api/forum/admin/queue')).status, 401);
});
test('forum login rejects incorrect credentials and creates session for valid credentials', async t => {
  const f = await fixture(t);
  assert.equal((await login(f, 'wrong-password')).status, 401);
  const r = await login(f); assert.equal(r.json.ok, true); assert.match(r.cookie, /qfr_frm=/);
  assert.equal((await f.request('/api/forum/me', { cookie: r.cookie })).json.user, 'alice001');
});
test('first post stays private until owner approves it; author and guests see correct state', async t => {
  const f = await fixture(t), user = await login(f);
  const r = await f.request('/api/forum/posts', { method: 'POST', cookie: user.cookie, body: draft });
  assert.equal(r.json.ok, true); assert.equal(r.json.pending, true);
  assert.equal((await f.request('/api/forum/posts?board=general')).json.total, 0);
  assert.equal((await f.request('/api/forum/posts/' + r.json.id, { cookie: user.cookie })).json.post.status, 'pending');
  const reviewed = await f.request('/api/forum/admin/review', { method: 'POST', headers: { 'X-Forum-Admin': 'fixture-admin' }, body: { id: r.json.id, type: 'post', decision: 'approve' } });
  assert.equal(reviewed.json.ok, true);
  const list = await f.request('/api/forum/posts?board=general');
  assert.equal(list.json.total, 1); assert.equal(list.json.posts[0].id, r.json.id);
});
test('ordinary member cannot post announcements or use administration', async t => {
  const f = await fixture(t), user = await login(f);
  assert.equal((await f.request('/api/forum/posts', { method: 'POST', cookie: user.cookie, body: { ...draft, board: 'announcements' } })).status, 403);
  assert.equal((await f.request('/api/forum/admin/queue', { cookie: user.cookie })).status, 401);
});
test('rejected post stays absent from public list', async t => {
  const f = await fixture(t), user = await login(f);
  const r = await f.request('/api/forum/posts', { method: 'POST', cookie: user.cookie, body: draft });
  const review = await f.request('/api/forum/admin/review', { method: 'POST', headers: { 'X-Forum-Admin': 'fixture-admin' }, body: { id: r.json.id, type: 'post', decision: 'reject', category: 'other' } });
  assert.equal(review.json.ok, true);
  assert.equal((await f.request('/api/forum/posts/' + r.json.id)).status, 404);
});
test('logout revokes the existing forum session immediately', async t => {
  const f = await fixture(t), user = await login(f);
  assert.equal((await f.request('/api/forum/logout', { method: 'POST', cookie: user.cookie })).json.ok, true);
  assert.equal((await f.request('/api/forum/me', { cookie: user.cookie })).json.user, null);
  assert.equal((await f.request('/api/forum/posts', { method: 'POST', cookie: user.cookie, body: draft })).status, 401);
});
