import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
let server, base;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const name = new URL(req.url, 'http://local').pathname;
    const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
    res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { await new Promise((r) => server.close(r)); });

const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
async function signedIn(page) {
  await page.addInitScript(() => localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'test', displayName: 'Test' })));
  await page.route('**/api/**', (r) => fulfill(r, { ok: false }));
  await page.route('**/license/api/me', (r) => fulfill(r, { ok: true, username: 'test', hasKey: true, webEnabled: true }));
  await page.route('**/home/api/stats', (r) => fulfill(r, { ok: true, displayName: 'Test', isAdmin: false, devices: [] }));
  await page.goto(base);
  await expect(page.locator('#shellRoot')).toBeVisible();
}

test('anonymous boot renders the login form without script errors', async ({ page }) => {
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/api/**', (r) => fulfill(r, { ok: false }, 401));
  await page.goto(base);
  await expect(page.locator('#loginForm')).toBeVisible();
  expect(errors).toEqual([]);
});

test('legacy saved passwords are removed and only the account is filled', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('qf-console-cred', JSON.stringify({ u: 'saved-user', p: 'test-only-password' }));
    localStorage.setItem('qf-console-login-prefs', JSON.stringify({ saveCred: true }));
  });
  await page.route('**/api/**', (r) => fulfill(r, { ok: false }, 401));
  await page.goto(base);
  await expect(page.locator('#li-user')).toHaveValue('saved-user');
  await expect(page.locator('#li-pass')).toHaveValue('');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('qf-console-cred')))).toEqual({ u: 'saved-user' });
});

test('login succeeds with remembered account and never saves the password', async ({ page }) => {
  let authenticated = false;
  await page.route('**/api/**', (r) => fulfill(r, { ok: false }, 401));
  await page.route('**/qf-login', (r) => { authenticated = true; return r.fulfill({ status: 200, body: 'ok' }); });
  await page.route('**/license/api/me', (r) => fulfill(r, authenticated ? { ok: true, username: 'test', hasKey: true, webEnabled: true } : { ok: false }, authenticated ? 200 : 401));
  await page.route('**/home/api/stats', (r) => fulfill(r, { ok: true, displayName: 'Test', devices: [] }));
  await page.goto(base);
  await page.locator('#li-user').fill('test'); await page.locator('#li-pass').fill('test-only-password');
  await page.locator('#li-save').check(); await page.locator('#li-btn').click();
  await expect(page.locator('#shellRoot')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('qf-console-cred')))).toEqual({ u: 'test' });
});

test('failed login restores the submit button with an error', async ({ page }) => {
  await page.route('**/api/**', (r) => fulfill(r, { ok: false }, 401));
  await page.route('**/qf-login', (r) => r.fulfill({ status: 200, body: 'denied' }));
  await page.goto(base);
  await page.locator('#li-user').fill('test'); await page.locator('#li-pass').fill('test-only-password'); await page.locator('#li-btn').click();
  await expect(page.locator('#li-err')).toContainText('账号或密码不正确');
  await expect(page.locator('#li-btn')).toBeEnabled();
});

for (const width of [320, 390, 820, 1440]) {
  test(`cached shell navigation works at ${width}px`, async ({ page }) => {
    const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width, height: 900 }); await signedIn(page);
    await page.evaluate(() => navigate('devices'));
    await expect(page.locator('#view h1')).toContainText('设备');
    await page.evaluate(() => navigate('files'));
    await expect(page.locator('#view h1')).toContainText('文件');
    await page.evaluate(() => navigate('home'));
    await expect(page.locator('#acctChip')).toBeVisible();
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('account change removes old devices and management UI when stats fails', async ({ page }) => {
  await signedIn(page);
  await page.route('**/license/api/me', (r) => fulfill(r, { ok: true, username: 'new' }));
  await page.route('**/home/api/stats', (r) => fulfill(r, { ok: false }, 503));
  const result = await page.evaluate(async () => {
    S.isAdmin = true; S.points = { balance: 9 }; S.stats = { devices: [{ name: 'old' }] };
    applyLockDevices([{ id: 'old-node', name: 'old' }]);
    await checkSessionInner(true);
    return { user: S.user, admin: S.isAdmin, points: S.points, stats: S.stats, node: nodeIdFor('old') };
  });
  expect(result).toEqual({ user: 'new', admin: false, points: null, stats: null, node: '' });
});

test('switching conversations keeps separate in-memory drafts', async ({ page }) => {
  await signedIn(page);
  const result = await page.evaluate(() => {
    const view = document.getElementById('view'); view.innerHTML = '<div id="chMsgs"></div><input id="chInput"><button id="chSend">Send</button>';
    CHV = { view, hooks: {} }; CH.currentWith = 'a'; CH.locked = false;
    const input = document.getElementById('chInput'); input.value = 'draft A';
    chOpenConversation('b'); const afterSwitch = input.value;
    input.value = 'draft B'; chOpenConversation('a');
    return { afterSwitch, restored: input.value, b: CH.drafts.b };
  });
  expect(result).toEqual({ afterSwitch: '', restored: 'draft A', b: 'draft B' });
});
