import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml' };
let server, origin;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const publicPath = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (publicPath === '/' ? '/index.html' : publicPath));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end(); return;
    }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

const entry = { id: 'test-file', filename: 'example.txt', size: 4, expiresAt: Date.now() + 3_600_000 };
const response = (route, body, status = 200) => route.fulfill({ status, json: body });
async function open(page, options = {}) {
  const acks = [];
  await page.addInitScript(() => {
    localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'test', displayName: 'test' }));
  });
  await page.route('**/api/**', r => response(r, { ok: false }));
  await page.route('**/license/api/me', r => response(r, { ok: true, username: 'test',
    hasKey: true, webEnabled: true, decision: { allow: true, code: 'OK' }, displayStatus: '正常' }));
  await page.route('**/home/api/stats', r => response(r, { ok: true, displayName: 'test', isAdmin: false,
    devices: options.device ? [{ name: 'PC' }] : [] }));
  await page.route('**/lock/devices*', r => response(r, { devices: options.device ? [{ name: 'PC', id: 'test-node' }] : [] }));
  await page.route('**/license/api/files/inbox?*', r => {
    const node = new URL(r.request().url()).searchParams.get('node');
    const out = options.inbox?.(node) ?? { body: { ok: true, files: options.files ?? [entry] } };
    return response(r, out.body, out.status);
  });
  await page.route('**/license/api/files/test-file/download', r => r.fulfill({ status: 200,
    headers: { 'content-type': 'application/octet-stream', 'content-length': '4' }, body: 'data' }));
  await page.route('**/license/api/files/test-file/ack', r => {
    acks.push(r.request().method());
    return response(r, options.ackBody ?? { ok: true, id: 'test-file', status: 'delivered' }, options.ackStatus ?? 200);
  });
  await page.goto(origin + '/#files');
  await expect(page.getByRole('heading', { name: '我的文件' })).toBeVisible();
  return acks;
}

test('待接收请求非 2xx 不显示空箱，可明确重试', async ({ page }) => {
  let broken = true;
  await open(page, { inbox: () => ({ body: { ok: true, files: [] }, status: broken ? 503 : 200 }) });
  const box = page.locator('#inboxList');
  await expect(box).toContainText('暂时无法确认待接收列表');
  await expect(box).not.toContainText('暂无待接收文件');
  broken = false;
  await box.getByRole('button', { name: '重试' }).click();
  await expect(box).toContainText('暂无待接收文件');
});

test('部分来源失败时保留已确认文件并标记列表不完整', async ({ page }) => {
  await open(page, { device: true, inbox: node => node === 'ctrl:account'
    ? { status: 200, body: { ok: true, files: [entry] } }
    : { status: 200, body: { ok: true, files: [{}] } } });
  const box = page.locator('#inboxList');
  await expect(box).toContainText('以下只显示已确认的结果');
  await expect(box.getByText('example.txt')).toBeVisible();
  await expect(box.getByRole('button', { name: '下载' })).toHaveCount(1);
});

for (const cancel of ['button', 'Escape', 'closeAll']) {
  test(`关闭保存确认（${cancel}）不会标记送达或漏清传输计数`, async ({ page }) => {
    const acks = await open(page);
    const button = page.locator('#inboxList').getByRole('button', { name: '下载' });
    await button.click();
    const dialog = page.getByRole('dialog', { name: '确认已保存' });
    await expect(dialog).toBeVisible();
    if (cancel === 'button') await dialog.getByRole('button', { name: '还没保存' }).click();
    else if (cancel === 'Escape') await page.keyboard.press('Escape');
    else await page.evaluate(() => closeAllModals());
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeEnabled();
    expect(await page.evaluate(() => QF_FILE_TASKS)).toBe(0);
    expect(acks).toEqual([]);
  });
}

for (const status of [200, 503]) {
  test(`手动确认后只发一次回执，HTTP ${status} 不混报`, async ({ page }) => {
    const acks = await open(page, { ackStatus: status });
    await page.locator('#inboxList').getByRole('button', { name: '下载' }).click();
    await page.getByRole('button', { name: '已保存，标记送达' }).click();
    await expect(page.locator('#toasts')).toContainText(status === 200 ? '送达回执已确认' : '回执确认未成功');
    expect(acks).toEqual(['POST']);
    expect(await page.evaluate(() => QF_FILE_TASKS)).toBe(0);
  });
}

test('HTTP 200 但回执不对应当前文件时，不能宣告送达', async ({ page }) => {
  const acks = await open(page, { ackBody: { ok: true, id: 'other-file', status: 'delivered' } });
  const button = page.locator('#inboxList').getByRole('button', { name: '下载' });
  await button.click();
  await page.getByRole('button', { name: '已保存，标记送达' }).click();
  await expect(page.locator('#toasts')).toContainText('回执确认未成功');
  await expect(button).toBeEnabled();
  expect(acks).toEqual(['POST']);
  expect(await page.evaluate(() => QF_FILE_TASKS)).toBe(0);
});
