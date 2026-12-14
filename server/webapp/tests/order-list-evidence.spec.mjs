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

const item = { id:'fixture-order', plan:'d7', planName:'本地订单夹具', amount:6, method:'wechat',
  status:'completed', canDelete:true, canViewKey:true, keyStr:'synthetic-visual-marker-not-a-key' };
const staleList = [item];
test('B28 transported order list on failed HTTP cannot display rows, keys, or a true empty state', async ({ page }) => {
  let response = {status:503,data:{ok:true,orders:staleList}};
  const f = await fixtures(page, {reply: ({p,request}) => p === '/license/api/pay/orders' && request.method() === 'GET' && response});
  await open(page, 'orders');
  const box = page.locator('#ordList');
  await expect(box).toContainText('订单暂时无法加载');
  await expect(box).not.toContainText('暂无订单');
  await expect(box.locator('[data-order], [data-viewkey], .keybox')).toHaveCount(0);
  response = {status:200,data:{ok:true,orders:[]}};
  await box.getByRole('button',{name:'重新加载'}).click();
  await expect(box).toContainText('暂无订单');
  expect(f.calls.filter(c => c.path === '/license/api/pay/orders').every(c => c.method === 'GET')).toBe(true);
  expect(f.errors).toEqual([]);
});

test('B28 malformed or duplicate identity rows fail closed, not as empty or actionable orders', async ({ page }) => {
  let response = {data:{ok:true,orders:[null]}};
  const f = await fixtures(page, {reply: ({p,request}) => p === '/license/api/pay/orders' && request.method() === 'GET' && response});
  await open(page,'orders');
  const box = page.locator('#ordList');
  await expect(box).toContainText('订单暂时无法加载');
  response = {data:{ok:true,orders:[item,{...item}]}};
  await box.getByRole('button',{name:'重新加载'}).click();
  await expect(box).toContainText('订单暂时无法加载');
  await expect(box.locator('[data-order]')).toHaveCount(0);
  response = {data:{ok:true,orders:[item]}};
  await box.getByRole('button',{name:'重新加载'}).click();
  await expect(box.getByText('本地订单夹具')).toBeVisible();
  await expect(box.getByRole('button',{name:'查看密钥'})).toBeVisible();
  expect(f.calls.filter(c => c.path === '/license/api/pay/orders').every(c => c.method === 'GET')).toBe(true);
  expect(f.errors).toEqual([]);
});

test('B28 incompatible flags and state do not give payment or key controls to ambiguous rows', async ({ page }) => {
  const signals = {...item,canContinue:true,canCancel:true,canDelete:true};
  const rows = [{...signals,id:'fixture-unknown',status:'unrecognized'},
    {...signals,id:'fixture-one',status:'reviewing',stage:1},
    {...signals,id:'fixture-two',status:'reviewing',stage:2}];
  const f = await fixtures(page,{orders:rows});
  await open(page,'orders');
  const prefix = id => page.locator(`[data-order="fixture-${id}"]`);
  await expect(prefix('unknown')).toContainText('状态确认中');
  await expect(prefix('unknown').getByRole('button')).toHaveCount(0);
  await expect(prefix('one')).toContainText('正在核对');
  await expect(prefix('one').getByRole('button')).toHaveCount(0);
  await expect(prefix('two').getByRole('button',{name:'查看密钥'})).toBeVisible();
  await expect(prefix('two').getByRole('button',{name:'继续支付'})).toHaveCount(0);
  expect(f.calls.filter(c => c.path === '/license/api/pay/orders').every(c => c.method === 'GET')).toBe(true);
  expect(f.errors).toEqual([]);
});

test('B28 unknown or exhausted pay time does not permit continuing from a stale list', async ({ page }) => {
  const rows = [
    {...item,id:'fixture-unknown',status:'pending_pay',canContinue:true,remainingSec:null},
    {...item,id:'fixture-timed',status:'pending_pay',canContinue:true,remainingSec:2}
  ];
  const f = await fixtures(page,{orders:rows});
  await open(page,'orders');
  const unknown = page.locator('[data-order="fixture-unknown"]');
  await expect(unknown).toContainText('剩余支付时间未确认');
  await expect(unknown.getByRole('button',{name:'继续支付'})).toHaveCount(0);
  const timed = page.locator('[data-order="fixture-timed"]');
  await expect(timed.getByRole('button',{name:'继续支付'})).toBeEnabled();
  await expect(timed.getByRole('button',{name:'继续支付'})).toBeDisabled({timeout:4500});
  await expect(timed).toContainText('请刷新确认订单状态');
  expect(f.calls.filter(c => c.path === '/license/api/pay/orders').every(c => c.method === 'GET')).toBe(true);
  expect(f.errors).toEqual([]);
});
