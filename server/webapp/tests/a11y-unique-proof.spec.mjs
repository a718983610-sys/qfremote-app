import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the unique a11y fixes retained from badec12 after de-dupe vs 1b76dd6.
// Each case must fail on baseline 5263345 and pass on candidate/3.0-web-a11y-unique.
// Simulation (headless Chrome via QF_BROWSER_CHANNEL=chrome), not a real device.

const web = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://fixture.invalid';

function devices() {
  return [{ nodeid: 'fixture-01', name: '夹具甲', os: '本地样本', group: '夹具', online: true },
          { nodeid: 'fixture-02', name: '夹具乙', os: '本地样本', group: '夹具', online: true }];
}

async function open(page, { modes = {} } = {}) {
  const errors = [], writes = [];
  const m = (k) => modes[k] || 'ok';
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.addInitScript(() => localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'sample', displayName: '本地夹具' })));
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET') {
      if (p === '/api/forum/sso-token') {
        return route.fulfill({ json: { ok: true, loginPath: '/api/forum/sso-login?token=fixture' } });
      }
      if (p === '/api/forum/sso-login') {
        return route.fulfill({ status: 200, body: 'fixture' });
      }
      writes.push(p);
      return route.fulfill({ status: 405, json: { ok: false } });
    }
    if (p === '/' || /\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)) {
      const file = path.resolve(web, p === '/' ? 'index.html' : p.slice(1));
      if (!file.startsWith(web) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
      return route.fulfill({ path: file });
    }
    if (p === '/license/api/me') {
      return route.fulfill({ json: { ok: true, username: 'sample', hasKey: true, webEnabled: true, webBy: 'paid', decision: { allow: true, code: 'OK' } } });
    }
    if (p === '/home/api/stats') {
      return route.fulfill({ json: { ok: true, user: 'sample', displayName: '本地夹具', devices: devices(), isAdmin: false } });
    }
    if (p === '/lock/devices') {
      return route.fulfill({ json: { ok: true, devices: devices().map((d) => ({ name: d.name, id: d.nodeid })) } });
    }
    if (p === '/license/api/files/inbox') {
      if (m('inbox') === 'hold') return new Promise(() => {});
      if (m('inbox') === 'fail') return route.fulfill({ status: 503, json: { ok: false } });
      return route.fulfill({ json: { ok: true, files: [{ id: 'f1', filename: '示例.txt', size: 12, fromNode: 'fixture-02', expiresAt: Date.now() + 3600e3 }] } });
    }
    if (p === '/license/api/files/sent') {
      if (m('sent') === 'fail') return route.fulfill({ status: 503, json: { ok: false } });
      return route.fulfill({ json: { ok: true, files: [] } });
    }
    if (p === '/license/api/recordings') {
      if (m('rec') === 'fail') return route.fulfill({ status: 503, json: { ok: false } });
      return route.fulfill({ json: { ok: true, recordings: [] } });
    }
    if (p === '/api/forum/boards') {
      if (m('boards') === 'hold') return new Promise(() => {});
      if (m('boards') === 'fail') return route.fulfill({ status: 503, json: { ok: false, msg: '夹具失败' } });
      return route.fulfill({ json: { ok: true, boards: [{ id: 'general', name: '综合讨论' }, { id: 'feedback', name: '建议反馈' }] } });
    }
    if (p === '/api/forum/posts' || (p.startsWith('/api/forum/posts') && !/\/p\d+$/.test(p))) {
      if (m('posts') === 'hold') return new Promise(() => {});
      if (m('posts') === 'fail') return route.fulfill({ status: 503, json: { ok: false, msg: '夹具失败' } });
      return route.fulfill({ json: { ok: true, posts: [{ id: 'p1', board: url.searchParams.get('board'), title: '示例帖子1', author: 'op', replyCount: 0, createdAt: 1765000000000 }] } });
    }
    if (/^\/api\/forum\/posts\/p\d+$/.test(p)) {
      if (m('post') === 'fail') return route.fulfill({ status: 503, json: { ok: false, msg: '夹具失败' } });
      const id = p.split('/').pop();
      return route.fulfill({ json: { ok: true, post: { id, board: 'general', title: '示例帖子', body: '本地正文', author: 'op', views: 1, createdAt: 1765000000000 }, replies: [] } });
    }
    if (p === '/api/forum/me') return route.fulfill({ json: { ok: true, user: 'sample' } });
    if (p === '/api/forum/sso-token') return route.fulfill({ json: { ok: true, loginPath: '/api/forum/sso-login?token=fixture' } });
    return route.fulfill({ status: 404, json: { ok: false } });
  });
  await page.goto(origin + '/#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  return { errors, writes };
}

const clean = (r) => {
  expect(r.errors).toEqual([]);
  expect(r.writes).toEqual([]);
};

test('account menu item activation returns focus to #acctChip', async ({ page }) => {
  const r = await open(page);
  await page.locator('#acctChip').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#acctMenu').getByRole('menuitem').first()).toBeFocused();
  await page.locator('#acctMenu [data-nav=profile]').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#profile$/);
  await expect(page.locator('#acctMenu')).toBeHidden();
  await expect(page.locator('#acctChip')).toBeFocused();
  clean(r);
});

test('files send selects expose label for/id bindings', async ({ page }) => {
  const r = await open(page, { modes: { inbox: 'fail', sent: 'fail', rec: 'fail' } });
  await page.evaluate(() => { location.hash = '#files'; });
  await expect(page.locator('#view h1').first()).toHaveText('我的文件');
  await expect(page.locator('#fsFrom')).toBeVisible();
  await expect(page.locator('#fsTo')).toBeVisible();
  await expect(page.locator('label[for=fsFrom]')).toHaveText('来源设备');
  await expect(page.locator('label[for=fsTo]')).toHaveText('目标设备');
  clean(r);
});

test('files inbox retry keeps focus off body', async ({ page }) => {
  const r = await open(page, { modes: { inbox: 'fail', sent: 'fail', rec: 'fail' } });
  await page.evaluate(() => { location.hash = '#files'; });
  const retry = page.locator('#inboxList [data-retry-inbox], #inboxList [data-files-read-retry]').first();
  await expect(retry).toBeVisible();
  await retry.focus();
  await retry.click();
  await expect(page.locator('#inboxList [data-retry-inbox], #inboxList [data-files-read-retry]').first()).toBeVisible();
  const focus = await page.evaluate(() => {
    const a = document.activeElement;
    return {
      isBody: a === document.body,
      inInbox: !!(a && document.getElementById('inboxList')?.contains(a)),
    };
  });
  expect(focus.isBody).toBe(false);
  expect(focus.inInbox).toBe(true);
  clean(r);
});

test('forum loading skeletons announce status', async ({ page }) => {
  const r = await open(page, { modes: { boards: 'hold' } });
  await page.evaluate(() => { location.hash = '#forum'; });
  await expect(page.locator('#foTabs .skel')).toHaveAttribute('role', 'status');
  await expect(page.locator('#foTabs .skel')).toHaveAttribute('aria-label', '正在加载论坛板块');
  await expect(page.locator('#foPosts .skel')).toHaveAttribute('role', 'status');
  await expect(page.locator('#foPosts .skel')).toHaveAttribute('aria-label', '正在加载帖子');
  clean(r);
});

test('forum composer labels and board aria-pressed', async ({ page }) => {
  const r = await open(page, { modes: { posts: 'fail' } });
  await page.evaluate(() => { location.hash = '#forum'; });
  await expect(page.locator('label[for=fo-title]')).toHaveText('标题');
  await expect(page.locator('label[for=fo-body]')).toHaveText('内容');
  const tabs = page.locator('#foTabs button[data-b]');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(tabs.nth(1)).toHaveAttribute('aria-pressed', 'false');
  await tabs.nth(1).click();
  await expect(tabs.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(tabs.nth(1)).toHaveAttribute('aria-pressed', 'true');
  clean(r);
});

test('forum posts retry restores focus off body', async ({ page }) => {
  const r = await open(page, { modes: { posts: 'fail' } });
  await page.evaluate(() => { location.hash = '#forum'; });
  const retry = page.locator('#fo-retry');
  await expect(retry).toBeVisible();
  await retry.focus();
  await retry.click();
  await expect(page.locator('#fo-retry')).toBeVisible();
  const focus = await page.evaluate(() => {
    const a = document.activeElement;
    return {
      isBody: a === document.body,
      id: a && a.id,
      inPosts: !!(a && document.getElementById('foPosts')?.contains(a)),
    };
  });
  expect(focus.isBody).toBe(false);
  expect(focus.inPosts).toBe(true);
  clean(r);
});

test('forum reply composer exposes accessible name', async ({ page }) => {
  const r = await open(page);
  await page.evaluate(() => { location.hash = '#post/p1'; });
  await expect(page.locator('#pf-text')).toBeVisible();
  await expect(page.locator('#pf-text')).toHaveAttribute('aria-label', '回复内容');
  clean(r);
});
