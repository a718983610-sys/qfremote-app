'use strict';
// Requires Playwright from server/webapp/tests. QF_CHROMIUM may point to a local build.
// Chromium renders the actual /forum body; its API requests are routed to loopback
// fixtures or explicit bad receipts. No website, mail, MC or production account.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../webapp/tests')] }));
const { serviceFixture } = require('../../tests/service-fixture.cjs');
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.QF_CHROMIUM || undefined }); });
after(async () => { if (browser) await browser.close(); });

async function open(t, faults) {
  const f = await serviceFixture(t, 'server/forum/server.js', 'QFFORUM_CONFIG');
  const user = await f.request('/api/forum/login', { method: 'POST', body: { username: 'alice001', password: 'fixture-password' } });
  const draft = await f.request('/api/forum/posts', { method: 'POST', cookie: user.cookie,
    body: { board: 'general', title: '设备列表体验', body: '希望增加一项列表筛选功能。' } });
  assert.ok(draft.json.pending);
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const errors = [], reviews = [];
  page.setDefaultTimeout(2500);
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), pn = url.pathname;
    if (url.hostname !== 'forum.test') return route.abort();
    if (pn === '/api/forum/me') return route.fulfill({ json: { ok: true, user: 'fixture-admin', isAdmin: true } });
    if (pn === '/api/forum/admin/review') reviews.push(req.postDataJSON());
    if (faults[pn]) return faults[pn](route);
    const r = await f.request(pn + url.search, { method: req.method(), headers: { 'X-Forum-Admin': 'fixture-admin' },
      cookie: pn === '/api/forum/my' ? user.cookie : '', body: req.method() === 'POST' ? req.postDataJSON() : undefined });
    return route.fulfill({ status: r.status, contentType: r.headers.get('content-type'), body: r.raw });
  });
  await page.goto('http://forum.test/forum');
  await page.locator('#admBtn').waitFor();
  return { page, reviews };
}
test('bad HTTP, malformed JSON and an offline list cannot claim zero, retry loads the real empty board', async t => {
  const faults = {
    '/api/forum/posts': route => route.fulfill({ status: 503, json: { ok: true, page: 1, total: 0, posts: [] } }),
    '/api/forum/my': route => route.fulfill({ body: 'not JSON' }),
    '/api/forum/admin/queue': route => route.abort(),
  };
  const { page } = await open(t, faults);
  await page.locator('#myBtn').click();
  await page.locator('#admBtn').click();
  for (const id of ['postList', 'myList', 'adminBody']) {
    await page.locator('#' + id + ' [role=alert]').waitFor();
    assert.doesNotMatch(await page.locator('#' + id).innerText(), /暂无|尚未发布|（0）/);
  }
  assert.equal(await page.locator('#pageInfo').innerText(), '');
  delete faults['/api/forum/posts'];
  delete faults['/api/forum/my'];
  delete faults['/api/forum/admin/queue'];
  await page.locator('#postList button').click();
  await page.locator('#postList').getByText('本板块暂无帖子。').waitFor();
  await page.locator('#myList button').click();
  await page.locator('#myList .post').waitFor();
  await page.locator('#adminBody button').click();
  await page.locator('[data-ok]').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
test('review requires matching receipt; no blind resubmit, verified approval keeps queue open and refreshes the list', async t => {
  let finish, entered;
  const routed = new Promise(resolve => { entered = resolve; });
  const faults = { '/api/forum/admin/review': route => new Promise(resolve => {
    entered();
    finish = async () => { await route.fulfill({ json: { ok: true, type: 'post', id: 'p99', status: 'published' } }); resolve(); };
  }) };
  const { page, reviews } = await open(t, faults);
  await page.locator('#admBtn').click();
  await page.locator('[data-ok]').click();
  assert.equal(await page.locator('[data-no]').isDisabled(), true);
  await routed;
  assert.equal(reviews.length, 1);
  await finish();
  await page.locator('#adminBody [role=alert]').waitFor();
  delete faults['/api/forum/admin/review'];
  await page.locator('#adminBody button').click();
  await page.locator('[data-ok]').waitFor();
  assert.equal(reviews.length, 1);
  await page.locator('[data-ok]').click();
  await page.locator('#adminBody').getByText('待审帖子（0）').waitFor();
  await page.locator('#postList .post').waitFor();
  assert.equal(reviews.length, 2);
});
test('malformed successful queue and log shapes do not show zero counts', async t => {
  const { page } = await open(t, {
    '/api/forum/admin/queue': route => route.fulfill({ json: { ok: true, pendingPosts: [] } }),
    '/api/forum/admin/modlog': route => route.fulfill({ json: { ok: true, total: 1, entries: [] } })
  });
  await page.locator('#admBtn').click();
  await page.locator('#adminBody [role=alert]').waitFor();
  await page.locator('#modlogBtn').click();
  await page.locator('#modlogBody [role=alert]').waitFor();
  assert.doesNotMatch(await page.locator('#adminCard').innerText(), /暂无日志|（0）/);
});
