// Actual browser app and WebSocket entry. All network is served by local fixtures.
import { test, expect } from '@playwright/test';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://nodes.invalid';
const replyFor = (inbound, body) => JSON.stringify({ action: 'nodes', ...body, responseid: inbound.responseid });
const listing = { group: [{ _id: 'node//test-device', name: '测试设备' }] };
const malformed = [
  ['缺少列表', {}],
  ['错误回执即便附带列表', { ok: false, nodes: listing }],
  ['不是分组对象', { nodes: [] }],
  ['部分分组不是数组', { nodes: { ...listing, other: {} } }],
  ['节点缺标识', { nodes: { group: [...listing.group, {name:'无标识'}] } }],
  ['动作不对应', { action: 'other', nodes: listing }],
];
async function open(page, socketCallback) {
  await page.routeWebSocket('**/*', s => s.close());
  await page.routeWebSocket('**/control.ashx', s => s.onMessage(raw => {
    const packet = JSON.parse(String(raw));
    if (packet.action === 'nodes') socketCallback(s, packet);
  }));
  await page.addInitScript(() => {
    localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'fixture', displayName: 'fixture' }));
  });
  await page.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    const file = path.resolve(root, u.pathname === '/' ? 'index.html' : '.' + u.pathname);
    if (file.startsWith(root) && statSync(file, { throwIfNoEntry: false })?.isFile()) return r.fulfill({ path: file });
    if (u.pathname === '/license/api/me') return r.fulfill({ json: { ok: true, username: 'fixture', hasKey: true,
      webEnabled: true, decision: { allow: true, code: 'OK' } } });
    if (u.pathname === '/home/api/stats') return r.fulfill({ json: { ok: true, displayName: 'fixture', devices: [] } });
    if (u.pathname === '/lock/devices') return r.fulfill({ json: { ok: true, devices: [] } });
    return r.fulfill({ status: 404, json: { ok: false } });
  });
  await page.goto(origin + '/#home');
  await expect(page.locator('#shellRoot')).toBeVisible();
}

for (const [label, body] of malformed) {
  test(`受控节点异常（${label}）只表示未知，不覆盖上次有效映射`, async ({page}) => {
    await open(page, (s, request) => s.send(replyFor(request, body)));
    const result = await page.evaluate(async listing => {
      invalidateNodeMap();
      applyControlNodes(listing);
      const direct = await probeControlSessionOnce('test-device', 1000);
      const before = ensureNodeMap().at;
      startSlowProbe();
      const shared = await nodeMapSlowInflight;
      const map = ensureNodeMap();
      return { direct: direct.status, shared, kept: map.byId.has('test-device'), retryEarlier: map.at < before };
    }, listing);
    expect(result).toEqual({ direct: 'unknown', shared: null, kept: true, retryEarlier: true });
  });
}

test('明确空列表可移除旧控制源节点；完整目标清单才算匹配', async ({page}) => {
  let body = { nodes: {} };
  await open(page, (s, request) => s.send(replyFor(request, body)));
  const empty = await page.evaluate(async listing => {
    invalidateNodeMap();
    applyControlNodes(listing);
    return { status: (await probeControlSessionOnce('test-device', 1000)).status, present: ensureNodeMap().byId.has('test-device') };
  }, listing);
  expect(empty).toEqual({ status: 'mismatch', present: false });
  body = { nodes: listing };
  expect(await page.evaluate(() => probeControlSessionOnce('test-device', 1000))).toEqual({ status: 'match' });
});

test('失败的慢探测不制造失配或开启第二条 socket', async ({page}) => {
  const calls = [];
  await open(page, (s, request) => {
    calls.push(request.responseid);
    s.send(replyFor(request, { ok: false }));
  });
  calls.length = 0;
  const status = await page.evaluate(async () => {
    invalidateNodeMap();
    startSlowProbe();
    return checkSessionIdentity('test-device');
  });
  expect(status).toEqual({ status: 'unknown' });
  expect(calls).toContain('qf-nodes-probe');
  expect(calls).not.toContain('qf-sess-identity');
});

test('换身份后晚到的控制设备列表不能回填新账号的节点图', async ({page}) => {
  let release;
  let observed;
  const inbound = new Promise(r => { observed = r; });
  await open(page, (socket, request) => {
    if (request.responseid === 'qf-sess-identity') {
      release = () => socket.send(replyFor(request, { nodes: listing }));
      observed();
    } else socket.close();
  });
  const work = page.evaluate(() => probeControlSessionOnce('test-device', 3000));
  await inbound;
  await page.evaluate(() => invalidateNodeMap());
  release();
  expect(await work).toEqual({ status: 'unknown' });
  expect(await page.evaluate(() => ensureNodeMap().byId.has('test-device'))).toBe(false);
});
