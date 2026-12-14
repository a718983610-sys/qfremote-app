// Actual packaged toolbar with inert local callbacks only. No network or device access.
import { test, expect } from '@playwright/test';
const base = new URL('../../../windows/', import.meta.url);
const good = {state:'ok',ok:true,at:'2026-12-13T08:12:00.000Z',ms:20,detail:'服务器响应正常（HTTP 200）'};
const bad = {state:'bad',ok:false,at:'2026-12-13T08:13:00.000Z',ms:31,detail:'服务器异常（HTTP 503）'};
const send = (page, value) => page.evaluate(p => events.onProbeState(p), value);

test.beforeEach(async ({page}) => {
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.setViewportSize({width:900, height:52});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.addInitScript(() => {
    window.events = {};
    window.faults = [];
    addEventListener('error', e => faults.push(e.message));
    addEventListener('unhandledrejection', e => faults.push(String(e.reason)));
    window.qfNav = new Proxy({
      getVersion:async () => '3.0.0', getAutoLaunch:async () => false,
      getUiState:() => new Promise(r => {window.ui = r;}),
      getProbe:() => new Promise(r => {window.initial = r;}),
      getUpdateState:async () => null
    }, {get(target, key) {
      if (key in target) return target[key];
      if (key.startsWith('on')) return fn => { events[key] = fn; };
      throw Error('Unexpected action: ' + key);
    }});
  });
  await page.goto(new URL('toolbar.html',base).href);
});
test.afterEach(async ({page}) => { expect(await page.evaluate(() => faults)).toEqual([]); });

for (const theme of ['light', 'dark']) {
  test('Probe keyboard detail tracks live receipts, never an old verdict / '+theme, async ({page}) => {
    await page.evaluate(t => events.onThemeState(t),theme);
    await send(page, good);
    const probe = page.locator('#probe'), detail = page.locator('#pdetail');
    await probe.focus();
    await page.keyboard.press('Enter');
    await send(page, bad);
    await expect(probe).toHaveAccessibleName(/检测未通过.*HTTP 503/);
    await expect(detail).toBeVisible();
    await expect(detail).toHaveText(await probe.getAttribute('aria-label'));
    await expect(detail).toBeInViewport({ratio:1});
    await send(page, {...bad,detail:'无法连接：example.internal'});
    await expect(detail).toContainText('未取得响应');
    await expect(probe).not.toHaveAttribute('title', /internal/);
    await send(page, null);
    await page.evaluate(p => { initial(p); ui({zoomPercent:100,probe:p}); }, good);
    await expect(detail).toContainText('未确认');
    await expect(probe).not.toHaveClass(/\b(ok|bad)\b/);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(probe).toBeFocused();
  });
}

test('Desktop local readout distinguishes failed check from a lost device', async ({page}) => {
  await page.setViewportSize({width:1500,height:44});
  await page.evaluate(() => events.onViewState('session',{title:'本地示例',focus:false,inputHere:false}));
  const network = page.locator('#desktopNetwork');
  await send(page,bad);
  await expect(network).toBeVisible();
  await expect(network).toHaveText('服务器检测未通过');
  await expect(network).toHaveAttribute('title',/HTTP 503.*不代表远端首帧/);
  await send(page,{...good,stale:true});
  await expect(network).toContainText('未确认');
  await send(page,good);
  await expect(network).toHaveText('服务器检测通过');
  await expect(network).not.toContainText(/已连接|在线/);
});
