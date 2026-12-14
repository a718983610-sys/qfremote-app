import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let server, base;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    const f = path.resolve(root, '.' + (p === '/' ? '/index.html' : p));
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    const media = { '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };
    res.writeHead(200, { 'Content-Type': media[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); });

const pc = { nodeid:'fixture-01', name:'夹具甲', os:'本地样本', group:'夹具', online:true };
const other = { ...pc, nodeid:'fixture-02', name:'夹具乙' };
const snapshot = (record, code = 'ONLINE') => ({
  ok:true, nodeid:record.nodeid, name:record.name, code,
  online:code === 'ONLINE', fresh:code === 'ONLINE'
});
async function setup(page, devices = [pc], replies = new Map()) {
  const calls = [], errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('qf-console-cache',
    JSON.stringify({user:'fixture-user',displayName:'测试',isAdmin:false})));
  await page.route('**/*', async r => {
    const url = new URL(r.request().url());
    if (url.origin !== base) { await r.abort(); return; }
    const p = url.pathname;
    let status = 200, body = {ok:false};
    if (p === '/license/api/me') body = {ok:true,username:'fixture-user',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}};
    else if (p === '/home/api/stats') body = {ok:true,user:'fixture-user',displayName:'测试',devices};
    else if (p === '/api/device/presence') {
      const id = url.searchParams.get('nodeid');
      calls.push(id);
      const datum = await replies.get(id)?.();
      status = datum?.status || 200;
      body = datum?.body || {ok:true,code:'TIMEOUT',nodeid:id,online:false,fresh:false};
    } else if (p === '/lock/devices') body = {ok:true,devices:[]};
    else if (!p.includes('/api/') && !p.startsWith('/lock/')) { await r.continue(); return; }
    await r.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  });
  await page.goto(base + '/#home');
  await expect(page.locator('#view h1').first()).toHaveText('首页');
  return {calls,errors};
}
async function detail(page, label) {
  await page.evaluate(n => location.hash = '#device/' + encodeURIComponent(n), label);
  await expect(page.locator('#view h1')).toHaveText('设备详情 · ' + label);
}
const state = '[data-devstatus]', action = '#devConnCard button[data-remote].row', refresh = '#devRefresh';
const release = (fn) => { let resolve; const ready = new Promise(done => { resolve = done; }); fn(ready); return resolve; };

test('B27 cached online device waits for same-device readback and refresh is single flight', async ({page}) => {
  const replies = new Map();
  const done = release(r => replies.set(pc.nodeid, () => r));
  const f = await setup(page, [pc], replies);
  await detail(page, pc.name);
  await expect.poll(() => f.calls.length).toBe(1);
  await expect(page.locator(state)).toHaveText('状态核对中');
  await expect(page.locator(action)).toBeDisabled();
  await page.locator(refresh).evaluate(b => b.click());
  expect(f.calls).toEqual([pc.nodeid]);
  done({body:snapshot(pc)});
  await expect(page.locator(state)).toHaveText('在线');
  await expect(page.locator(action)).toBeEnabled();
  await expect(page.locator('[data-devtime]')).toContainText('核对于');
  expect(f.errors).toEqual([]);
});

test('B27 only exact receipts distinguish offline, stale, HTTP failure and foreign device', async ({page}) => {
  let data = {body:snapshot(pc,'OFFLINE')};
  const f = await setup(page, [pc], new Map([[pc.nodeid, () => data]]));
  await detail(page, pc.name);
  await expect(page.locator(state)).toHaveText('离线');
  await expect(page.locator(action)).toBeDisabled();
  for (const response of [{body:snapshot(pc,'STALE')}, {status:502,body:snapshot(pc)},
    {body:{...snapshot(pc),nodeid:other.nodeid}}, {body:{...snapshot(pc),fresh:false}}]) {
    const n = f.calls.length;
    data = response;
    await page.locator(refresh).click();
    await expect.poll(() => f.calls.length).toBeGreaterThanOrEqual(n+1);
    await expect(page.locator(refresh)).not.toHaveAttribute('aria-disabled','true');
    await expect(page.locator(state)).toHaveText('状态未知');
    await expect(page.locator('[data-devtime]')).toBeEmpty();
    await expect(page.locator(action)).toBeDisabled();
  }
  await expect(page.locator('#view')).toContainText('设备详情页不读取远端会话的码率');
  expect(f.errors).toEqual([]);
});

test('B27 delayed reply for a device left by the user cannot paint the new details', async ({page}) => {
  const map = new Map([[other.nodeid, () => ({body:snapshot(other,'OFFLINE')})]]);
  const done = release(r => map.set(pc.nodeid, () => r));
  const f = await setup(page, [pc,other], map);
  await detail(page, pc.name);
  await expect.poll(() => f.calls.includes(pc.nodeid)).toBe(true);
  await detail(page, other.name);
  await expect(page.locator(state)).toHaveText('离线');
  const response = page.waitForResponse(r => new URL(r.url()).searchParams.get('nodeid') === pc.nodeid);
  done({body:snapshot(pc)});
  await response;
  await expect(page.locator(state)).toHaveText('离线');
  await expect(page.locator(action)).toBeDisabled();
  expect(f.errors).toEqual([]);
});

test('B27 known duplicate names cannot stand in for a precise device', async ({page}) => {
  const f = await setup(page, [pc,{...other,name:pc.name}]);
  await detail(page, pc.name);
  await expect(page.locator(state)).toHaveText('状态未知');
  await expect(page.locator(action)).toBeDisabled();
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual([]);
});
