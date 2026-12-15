// Real local toolbar, inert navigation callbacks. No native menu, device or network calls.
import {test, expect} from '@playwright/test';

const base = new URL('../../../windows/', import.meta.url);
const settled = page => page.evaluate(() => new Promise(done =>
  requestAnimationFrame(() => requestAnimationFrame(() => done()))));
async function resize(page, width) {
  await page.setViewportSize({width, height:52});
  await settled(page);
}
async function view(page, key) {
  await page.evaluate(k => events.onViewState(k, null), key);
  await settled(page);
}

test.beforeEach(async ({page}) => {
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:2000, height:52});
  await page.addInitScript(() => {
    window.events = {};
    window.menus = [];
    window.faults = [];
    addEventListener('error', e => faults.push(e.message));
    addEventListener('unhandledrejection', e => faults.push(String(e.reason)));
    window.qfNav = new Proxy({
      getVersion:async () => '3.0.0', getAutoLaunch:async () => false,
      getUiState:async () => ({zoomPercent:100}), getProbe:async () => null,
      getUpdateState:async () => null,
      showOverflowMenu:items => menus.push(items)
    }, {get(target, key) {
      if (key in target) return target[key];
      if (key.startsWith('on')) return fn => { events[key] = fn; };
      throw Error('Unexpected action: ' + key);
    }});
  });
  await page.goto(new URL('toolbar.html', base).href);
  // Real compact layout with a pending update and a live status line.
  await page.evaluate(() => {
    events.onAdminState(true);
    events.onStatus({state:'reconnecting', attempt:2, maxAttempts:5});
    events.onUpdateState({phase:'available', manifest:{version:'3.0.1'}});
  });
  await settled(page);
});
test.afterEach(async ({page}) => { expect(await page.evaluate(() => faults)).toEqual([]); });

test('Shell navigation: one current section follows the view, not a guessed default', async ({page}) => {
  const current = page.locator('[aria-current]');
  await expect(current).toHaveCount(0);
  for (const [key, id] of Object.entries({console:'navHome', devices:'navHome', session:'navHome',
    home:'navHomePage', friends:'navFriends', chat:'navFriends', forum:'navForum'})) {
    await view(page, key);
    await expect(current).toHaveAttribute('id', id);
    await expect(current).toHaveAttribute('aria-current', 'location');
    await expect(current).toHaveClass(/\bon\b/);
  }
  await view(page, 'unknown');
  await expect(current).toHaveCount(0);
});

for (const theme of ['light', 'dark']) {
  test('Shell navigation: a folded current view stays identifiable without changing menu order / '+theme, async ({page}) => {
    await page.evaluate(t => events.onThemeState(t), theme);
    await view(page, 'forum');
    await resize(page, 900);
    const more = page.locator('#moreBtn');
    await expect(page.locator('#overflowStore #navForum')).toHaveCount(1);
    await expect(page.locator('[aria-current]')).toHaveAttribute('id','moreBtn');
    await expect(more).toHaveClass(/\bon\b/);
    await expect(more).toHaveAccessibleName(/更多操作.*论坛/);
    await expect(more).toHaveAttribute('title', /论坛/);
    await more.focus();
    await page.keyboard.press('Enter');
    const ids = await page.locator('#overflowStore button').evaluateAll(nodes => nodes.map(n => n.id));
    const order = ['aboutBtn','navForum','registerBtn','zoomReset','shotBtn','lockBtn','themeBtn'];
    expect(await page.evaluate(() => menus)).toEqual([order.filter(id => ids.includes(id))]);
    await view(page,'chat');
    await expect(more).toHaveAccessibleName('更多操作');
    await expect(more).not.toHaveClass(/\bon\b/);
    await expect(page.locator('[aria-current]')).toHaveAttribute('id','navFriends');
    await expect(more).toBeFocused();
    await view(page,'forum');
    await resize(page,2000);
    await expect(page.locator('[aria-current]')).toHaveAttribute('id','navForum');
    await expect(more).toHaveAttribute('title','更多操作');
  });
}

test('Shell navigation: resizing restores the exact focused control, even when it is not current', async ({page}) => {
  await view(page,'friends');
  for (const id of ['navForum','zoomReset','registerBtn']) {
    const control = page.locator('#'+id);
    await control.focus();
    await resize(page,900);
    await expect(page.locator('#moreBtn')).toBeFocused();
    await resize(page,2000);
    await expect(control).toBeFocused();
    await expect(control).toBeInViewport();
  }
  expect(await page.evaluate(() => menus)).toEqual([]);
});

test('Shell navigation: partial expansion returns focus as soon as the original item fits', async ({page}) => {
  const reset = page.locator('#zoomReset');
  await reset.focus();
  await resize(page,900);
  await expect(page.locator('#moreBtn')).toBeFocused();
  for (let width = 930; width <= 1800; width += 30) {
    await resize(page, width);
    if (await reset.isVisible()) break;
  }
  await expect(page.locator('#moreBtn')).toBeVisible();
  await expect(reset).toBeFocused();
});

test('Narrow windows keep the short status, cancel and window buttons inside the frame', async ({page}) => {
  for (const width of [860, 640]) {
    await resize(page, width);
    const short = page.locator('#statusShort');
    await expect(short).toBeVisible();
    await expect(short).toHaveText('正在重连');
    await expect(page.locator('#statusTx')).toBeHidden();
    await expect(page.locator('#statusCancel')).toBeVisible();
    await expect(page.locator('#moreBtn')).toHaveText('更多');
    const clipped = await page.evaluate(() => {
      const nodes = ['status', 'statusCancel', 'winMax'].map(id => document.getElementById(id));
      nodes.push(document.querySelector('.winbtn.close'));
      return nodes.filter(el => {
        const r = el.getBoundingClientRect();
        return r.width < 1 || r.left < -1 || r.right > innerWidth + 1;
      }).map(el => el.id || el.className);
    });
    expect(clipped, width + 'px').toEqual([]);
    expect(await page.evaluate(() => document.body.scrollWidth - document.body.clientWidth), width + 'px').toBeLessThanOrEqual(1);
  }
  await page.evaluate(() => document.body.classList.add('desktop', 'tools-open'));
  await resize(page, 640);
  await expect(page.locator('#statusShort')).toBeVisible();
  await expect(page.locator('#statusTx')).toBeHidden();
  await expect(page.locator('#statusShort')).toHaveText('正在重连');
});

test('Shell navigation: leaving More cancels restoration, including when revisiting it manually', async ({page}) => {
  await page.locator('#navForum').focus();
  await resize(page,900);
  await expect(page.locator('#moreBtn')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#probe')).toBeFocused();
  await resize(page,960);
  await expect(page.locator('#probe')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#moreBtn')).toBeFocused();
  await resize(page,2000);
  await expect(page.locator('#aboutBtn')).toBeFocused();
  expect(await page.evaluate(() => menus)).toEqual([]);
});
