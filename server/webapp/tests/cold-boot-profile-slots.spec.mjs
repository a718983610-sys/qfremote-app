// tests/cold-boot-profile-slots.spec.mjs — X2 第七轮终审两反例回归。
// 1) 冷启动：全新浏览器上下文（无缓存、无 boot 注入），/license/api/me
//    回 200 须见主壳、401/403 须见登录表单，不得停在加载页。旧守卫拿
//    启动前 sessGen 比对回调，首次判定自身递增代数后被误判竞态返回。
// 2) 名额滞后：profile 页同账号 checkSession(true) 刷新权益后，当前页
//    名额文字须即时跟随（普通 0/2 ↔ Pro 不限），不等离开重进。
// 运行：cd server/webapp/tests && npx playwright test cold-boot-profile-slots.spec.mjs
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { createBootServer } from '../boot-data.mjs';

let server, baseURL;
test.beforeAll(async () => {
  // 空启动快照：不注入 boot data，走无缓存冷启动原路。
  server = createBootServer({
    webappDir: fileURLToPath(new URL('../', import.meta.url)),
    getSnapshot: async () => null,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

function mePayload(pro) {
  return {
    ok: true, username: 'cold_fixture', displayStatus: '正常',
    planName: pro ? 'Pro' : '普通', maskedKey: 'ABCD-****-WXYZ',
    hasKey: true, webEnabled: true, decision: { allow: true, code: 'OK' },
    slots: pro
      ? { pc: 0, mobile: 0, pcMax: null, mobileMax: null }
      : { pc: 0, mobile: 0, pcMax: 2, mobileMax: 2 },
    entitlement: { proActive: !!pro, proUntil: pro ? Date.now() + 86400000 : null },
  };
}

// state.meStatus / state.pro 可在用例中途翻转，模拟同账号权益变化。
async function stubApi(page, state) {
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":false}' }));
  await page.route('**/profile/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":false}' }));
  await page.route('**/points/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":false}' }));
  await page.route('**/home/api/stats', (r) => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, displayName: 'Cold Fixture', isAdmin: false, devices: [] }),
  }));
  await page.route('**/license/api/me', (r) => {
    if (state.meStatus !== 200) {
      return r.fulfill({ status: state.meStatus, contentType: 'application/json', body: '{"ok":false}' });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mePayload(state.pro)) });
  });
}

test('cold boot, no cache, /me 200 shows shell (not loading page)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await stubApi(page, { meStatus: 200, pro: false });
  await page.goto(baseURL + '/');
  await expect(page.locator('#shellRoot')).toBeVisible();
  await expect(page.locator('#authRoot')).toBeHidden();
  await expect.poll(() => page.evaluate(() => S.auth)).toBe('in');
  expect(errors).toEqual([]);
});

for (const status of [401, 403]) {
  test(`cold boot, no cache, /me ${status} shows login form (not loading page)`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await stubApi(page, { meStatus: status, pro: false });
    await page.goto(baseURL + '/');
    await expect(page.locator('#loginForm')).toBeVisible();
    await expect(page.locator('#shellRoot')).toBeHidden();
    await expect.poll(() => page.evaluate(() => S.auth)).toBe('out');
    expect(errors).toEqual([]);
  });
}

test('profile slot text follows checkSession refresh in place (normal <-> Pro)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const state = { meStatus: 200, pro: false };
  await stubApi(page, state);
  await page.goto(baseURL + '/#profile');
  await expect(page.locator('#shellRoot')).toBeVisible();
  const slot = page.locator('[data-slot-text]');
  const seat = page.locator('[data-slot-seat]');
  await expect(slot).toHaveText('电脑 0 / 2 · 移动设备 0 / 2');
  await expect(seat).toHaveText('0 / 4');

  // 普通 -> Pro：不离开当前页，刷新后名额文字即时变不限。
  state.pro = true;
  await page.evaluate(() => checkSession(true));
  await expect.poll(() => page.evaluate(() => S.license.slots.pcMax)).toBeNull();
  await expect(slot).toHaveText('电脑 0 / 不限 · 移动设备 0 / 不限');
  await expect(seat).toHaveText('0 / 不限');
  await expect(page.locator('html')).toHaveAttribute('data-pro-icon', 'pro');

  // Pro -> 普通：同样即时回到 0/2。
  state.pro = false;
  await page.evaluate(() => checkSession(true));
  await expect.poll(() => page.evaluate(() => S.license.slots.pcMax)).toBe(2);
  await expect(slot).toHaveText('电脑 0 / 2 · 移动设备 0 / 2');
  await expect(seat).toHaveText('0 / 4');
  expect(errors).toEqual([]);
});
