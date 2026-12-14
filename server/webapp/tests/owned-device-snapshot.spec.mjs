import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// QFR-300: real hashed browser assets; API fixtures contain fake data only.
// Block all external browser requests. HTTP backend integration is tested in
// server/register and server/forum, not claimed by these UI tests.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let server, base;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const types = { '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

async function fixtures(page, options = {}) {
  const calls = [], errors = [], external = [];
  page.on('pageerror', e => errors.push(String(e)));
  const state = { loggedIn: options.loggedIn !== false, orders: [], ...options };
  if (state.loggedIn) await page.addInitScript(() => localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'fixture-user', displayName: '本地测试用户', isAdmin: false })));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname;
    if (url.origin !== base) { external.push(url.origin); await route.abort(); return; }
    if (!(p.includes('/api/') || p === '/api/register' || p === '/qf-login' || p === '/logout')) { await route.continue(); return; }
    const body = request.postDataJSON(); calls.push({ path: p, method: request.method(), body });
    let status = 200, data = { ok: true };
    if (p === '/license/api/me') { status = state.loggedIn ? 200 : 401; data = { ok: state.loggedIn, username: 'fixture-user', planName: 'QFRemote 7日套餐', hasKey: true, webEnabled: true, decision: { allow: true, code: 'OK' }, displayStatus: '正常' }; }
    else if (p === '/home/api/stats') data = { ok: true, displayName: '本地测试用户', isAdmin: false, devices: state.devices || [{ name: '本地电脑', online: false, os: 'Windows 11', group: '家庭' }] };
    else if (p === '/lock/devices') data = { devices: [{ id: 'fixture-node', name: '本地电脑', owner: true }] };
    else if (p === '/api/friends/me') data = { ok: true, friends: [], sharesIn: [] };
    else if (p === '/api/device/resolve' || p === '/api/device/presence') data = { ok: false, code: 'OFFLINE', nodeid: 'fixture-node', online: false };
    else if (p === '/license/api/pay/orders') data = { ok: true, orders: state.orders };
    else if (p.endsWith('/cancel')) { state.orders = state.orders.map(o => ({ ...o, status: 'cancelled', canCancel: false, canDelete: true })); }
    else if (p === '/api/forum/boards') data = { ok: true, boards: [{ key: 'general', name: '综合讨论' }] };
    else if (p === '/api/forum/posts') data = request.method() === 'POST' ? { ok: true, pending: true, id: 'p1', msg: '已提交，审核通过后将显示。' } : { ok: true, posts: [] };
    else if (p === '/support/api/session') data = { ok: true, session: 'fixture-support-session', welcome: '您好，本地客服夹具已就绪。' };
    else if (p === '/support/api/message') data = { ok: true, replies: [{ text: '请检查本机设备是否在线。' }] };
    else if (p === '/api/register') data = { ok: true, trialActivated: true };
    else if (p === '/qf-login') { state.loggedIn = true; }
    if (state.reply) { const custom = await state.reply({ p, request, body }); if (custom) { data = custom.data; status = custom.status || 200; } }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  });
  return { calls, state, errors, external };
}
async function open(page, route, destination = route) {
  // Cold startup intentionally resets to home (product rule, 2026-10-26).
  // Exercise in-app hash navigation after the shell has booted.
  await page.goto(base + '/#home');
  await expect(page.locator('#view h1').first()).toHaveText('首页');
  await page.evaluate(name => { location.hash = '#' + name; }, route);
  await expect(page).toHaveURL(new URL('/#' + destination, base).href);
}
async function clean(f) { expect(f.errors).toEqual([]); expect(f.external).toEqual([]); }

const stateBody = devices => ({ ok: true, user: 'fixture-user', displayName: '本地测试用户', devices });
const checked = (name, online, extra = {}) => ({ name, online, os: '本地夹具', ...extra });
async function ownedFixture(page, read, extras = {}) {
  return fixtures(page, { reply: async ({ p }) => {
    if (p === '/home/api/stats') return read();
    if (p === '/api/friends/me') return { data: { ok: true, friends: [], requestsIn: [], sharesIn: extras.shared || [] } };
    return null;
  } });
}
const unavailable = { data: stateBody(null) };

test('B25 successful HTTP with no owned snapshot is not empty; an accepted shared row remains', async ({ page }) => {
  const f = await ownedFixture(page, () => unavailable, { shared: [{ owner: 'fixture-friend', meshName: '测试共享组', tier: 'view' }] });
  await open(page, 'devices');
  await expect(page.locator('#devOwnedState')).toContainText('暂时无法确认自有设备列表');
  await expect(page.locator('#devList')).toContainText('测试共享组');
  await expect(page.locator('#devList')).not.toContainText('未添加设备');
  await page.locator('[data-tab="mine"]').click();
  await expect(page.locator('#devOwnedState')).toContainText('暂时无法确认自有设备列表');
  await expect(page.locator('#devList')).not.toContainText('未添加设备');
  await page.locator('[data-tab="shared"]').click();
  await expect(page.locator('#devOwnedState')).toBeEmpty();
  await expect(page.locator('#devList')).toContainText('测试共享组');
  await clean(f);
});

test('B25 an actual empty list is valid, but a later unconfirmed refresh is not', async ({ page }) => {
  let reply = { data: stateBody([]) };
  const f = await ownedFixture(page, () => reply);
  await open(page, 'devices');
  const list = page.locator('#devList');
  await expect(list).toContainText('未添加设备');
  reply = { status: 503, data: stateBody([]) };
  await page.locator('#devListRefresh').click();
  await expect(page.locator('#devListAt')).toHaveText('自有设备状态未确认');
  await expect(page.locator('#devOwnedHint')).toContainText('服务暂时不可用');
  await expect(list).not.toContainText('未添加设备');
  reply = { data: stateBody([checked('恢复后的本机', false)]) };
  const retry = page.getByRole('button', { name: '重试自有设备' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(list).toContainText('恢复后的本机');
  await expect(page.locator('#devListRefresh')).toBeFocused();
  await expect(page.locator('#devOwnedState')).toBeEmpty();
  await clean(f);
});

test('B25 missing, stale and confirmed offline statuses stay distinct across device filters', async ({ page }) => {
  const f = await ownedFixture(page, () => ({ data: stateBody([
    checked('陈旧状态', true, { stale: true }), checked('缺少状态', null), checked('真的离线', false)
  ]) }));
  await open(page, 'devices');
  for (const name of ['陈旧状态', '缺少状态']) {
    const row = page.locator(`[data-devname="${name}"]`);
    await expect(row.locator('.pill')).toHaveText('状态未知');
    await expect(row.getByRole('button', { name: '远程桌面' })).toHaveCount(0);
  }
  await page.locator('[data-tab="mine"]').click();
  await expect(page.locator('[data-devname="陈旧状态"] .pill')).toHaveText('状态未知');
  await expect(page.locator('[data-devname="真的离线"] .pill')).toHaveText('离线');
  await clean(f);
});

test('B25 a failed refresh invalidates cached green without overwriting a same-name shared row', async ({ page }) => {
  let response = { data: stateBody([checked('同名设备', true)]) };
  const f = await ownedFixture(page, () => response, { shared: [{ owner: 'fixture-friend', meshName: '同名设备', tier: 'view' }] });
  await open(page, 'devices');
  const row = page.locator('[data-owned-device][data-devname="同名设备"]');
  await expect(row.locator('.pill')).toHaveText('在线');
  response = { data: { ...stateBody([]), user: 'fixture-other' } };
  await page.locator('#devListRefresh').click();
  await expect(row.locator('.pill')).toHaveText('状态未知');
  await expect(row.getByRole('button', { name: '远程桌面' })).toHaveCount(0);
  await expect(page.locator('[data-devname="同名设备"]:not([data-owned-device])')).toContainText('好友共享');
  await page.locator('[data-tab="mine"]').click();
  await expect(row.locator('.pill')).toHaveText('状态未知');
  await clean(f);
});

for (const width of [320, 390, 768, 1280]) {
  test('device-first panel and accessible guide at ' + width + 'px', async ({ page }) => {
    const mobile = width <= 760;
    await page.setViewportSize({ width, height: 790 });
    const f = await ownedFixture(page, () => ({ data: stateBody([checked('工作电脑', true)]) }));
    await page.goto(base + '/#home');
    await expect(page.locator('#view h1').first()).toHaveText('首页');
    const burger = page.locator('#burgerBtn');
    if (mobile) await burger.press('Enter');
    const panel = page.locator(mobile ? '#drawer' : '#sidebar');
    const nav = panel.locator('.sidenav [data-nav]');
    const routes = await nav.evaluateAll(els => els.map(el => el.dataset.nav));
    expect(routes.slice(0, 3)).toEqual(['home', 'devices', 'profile']);
    expect(routes.filter(r => r === 'devices')).toHaveLength(1);
    const logout = panel.locator('[data-nav=logout]');
    await expect(logout).toHaveAccessibleName('登出');
    for (const prop of ['color', 'backgroundColor']) {
      const read = item => item.evaluate((node, property) => getComputedStyle(node)[property], prop);
      expect(await read(logout)).toBe(await read(panel.locator('.sidenav [data-nav=files]')));
    }
    const devices = panel.locator('[data-nav=devices]');
    await devices.press('Enter');
    await expect(page.locator('#view h1')).toHaveText('我的设备');
    if (mobile) {
      await expect(panel).toBeHidden();
      await expect(burger).toBeFocused();
    } else {
      await expect(devices).toHaveAttribute('aria-current', 'page');
    }
    const guide = page.locator('.device-guide');
    const summary = guide.locator('summary');
    await expect(summary).toHaveText('设备接入与文件发送');
    await expect(guide.locator('div')).toBeHidden();
    expect((await summary.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await summary.press('Enter');
    await expect(guide.locator('div')).toBeVisible();
    await expect(guide).toContainText('200 MB');
    await expect(guide).toContainText('24 小时');
    expect(await guide.evaluate(g => g.scrollWidth - g.clientWidth)).toBeLessThanOrEqual(1);
    await summary.press('Space');
    await expect(guide.locator('div')).toBeHidden();
    await expect(summary).toBeFocused();
    const actions = page.locator('#devList .ops button');
    await expect(actions).toHaveText(['远程桌面', '文件管理', '详情']);
    await expect(actions.nth(0)).not.toHaveClass(/ghost|grey/);
    await expect(actions.nth(1)).toHaveClass(/ghost/);
    await expect(actions.nth(2)).toHaveClass(/grey/);
    await clean(f);
  });
}
