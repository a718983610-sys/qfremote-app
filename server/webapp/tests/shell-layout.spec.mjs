// 3.0 shell. Local assets only: no login, real account, service or file operation.
// cd server/webapp/tests && npx playwright test shell-layout.spec.mjs
import { test, expect } from '@playwright/test';

const fixture = new URL('../index.html', import.meta.url).href;
async function mount(page) {
  await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
  await page.goto(fixture);
  await page.waitForSelector('#authRoot .authwrap');
  await page.evaluate(async () => {
    document.querySelector('#authRoot').hidden = true;
    document.querySelector('#shellRoot').hidden = false;
    document.querySelector('#bootFail').style.display = 'none';
    if (innerWidth < 1024) {
      const style = document.documentElement.style;
      style.setProperty('--safe-t', '18px');
      style.setProperty('--safe-b', '34px');
      if (innerWidth > innerHeight && innerWidth > 400) {
        style.setProperty('--safe-l', '42px');
        style.setProperty('--safe-r', '42px');
      }
    }
    S.user = '示例用户_' + 'abcd0123'.repeat(5);
    S.stats = { devices: [{ id: 'local', name: '设备_' + 'M'.repeat(100), conn: 0 }] };
    S.route.name = 'files';
    renderNavs();
    setFriendBadge(12);
    await Views.files(document.querySelector('#view'));
  });
  await page.waitForFunction(() => document.getElementById('copyRouteLink'));
  await page.evaluate(() => document.fonts.ready);
  // Measure the final layout, not the 12px transition into #view.
  await page.locator('#view').evaluate(view => Promise.all(view.getAnimations().map(a => a.finished)));
}

for (const [width, height] of [[320, 578], [390, 844], [667, 320], [768, 810], [844, 390], [1440, 900], [1920, 1040]]) {
  const mobile = width <= 760;
  test.describe(width + '×' + height, () => {
    test.use({ viewport: {width, height}, hasTouch: width < 1024, isMobile: width < 1024,
      colorScheme: [390, 844, 1440].includes(width) ? 'dark' : 'light' });
    test.beforeEach(async ({ page }) => mount(page));

    test('files, shell and bottom navigation fit with long names', async ({ page }) => {
      const audit = await page.evaluate(() => {
        const rect = s => document.querySelector(s).getBoundingClientRect();
        const tooWide = ['html','body','.main','#view','.top','#fileDevs','#fileSendBox'].filter(s => {
          const n = document.querySelector(s);
          return n.scrollWidth > n.clientWidth + 1;
        });
        return { tooWide, scale: visualViewport.scale, search: rect('#topSearchIn').width,
          font: parseFloat(getComputedStyle(document.querySelector('#topSearchIn')).fontSize),
          aligned: Math.abs(rect('#view').left - rect('.membership-info').left) < 1,
          chip: rect('#acctChip').width, copy: rect('#copyRouteLink').right };
      });
      expect(audit.tooWide).toEqual([]);
      expect(audit.scale).toBe(1);
      expect(audit.font).toBeGreaterThanOrEqual(16);
      expect(audit.search).toBeGreaterThanOrEqual(66);
      expect(audit.aligned).toBe(true);
      expect(audit.chip).toBeGreaterThanOrEqual(44);
      expect(audit.copy).toBeLessThanOrEqual(width);
      await expect(page.locator('#copyRouteLink svg')).toBeVisible();
      await expect(page.locator('#copyRouteLink')).toHaveAccessibleName('复制当前页面链接');
      await page.locator('#topSearchIn').fill('我的');
      const list = await page.locator('#topSearchList').boundingBox();
      expect(list.x).toBeGreaterThanOrEqual(0);
      expect(list.x + list.width).toBeLessThanOrEqual(width);
      expect(list.width).toBeGreaterThanOrEqual(160);
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      if (mobile) {
        const footer = await page.locator('.main .foot').boundingBox();
        const bar = await page.locator('#bnav').boundingBox();
        expect(footer.y + footer.height).toBeLessThanOrEqual(bar.y);
      }
    });

    test('account opens once, loops with arrow keys, restores focus and stays on screen', async ({ page }) => {
      const chip = page.locator('#acctChip'), menu = page.locator('#acctMenu');
      await chip.click();
      expect(await menu.isVisible()).toBe(true);
      await expect(chip).toHaveAttribute('aria-expanded', 'true');
      await expect(menu.getByRole('menuitem').first()).toBeFocused();
      const r = await menu.boundingBox();
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y + r.height).toBeLessThanOrEqual(mobile ? (await page.locator('#bnav').boundingBox()).y : height);
      await page.keyboard.press('ArrowUp');
      await expect(menu.getByRole('menuitem').last()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(chip).toBeFocused();
      await expect(menu).toBeHidden();
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitem').first()).toBeFocused();
      await page.keyboard.press('End');
      await page.keyboard.press('Tab');
      await expect(menu).toBeHidden();
    });

    test('rail or drawer remains usable, named and focusable after redraw', async ({ page }) => {
      if (!mobile) {
        const rail = page.locator('#sidebar');
        await expect(rail.locator('[data-nav="logout"] svg')).toBeVisible();
        await expect(rail.locator('[data-nav="logout"]')).toHaveAccessibleName('登出');
        await expect(rail.locator('a[href]')).toHaveAccessibleName('官方网站');
        await expect(rail.locator('.sideid')).toHaveAccessibleName(/.+/);
        await expect(rail.locator('[data-nav="files"]')).toHaveAttribute('aria-current', 'page');
        return;
      }
      const burger = page.locator('#burgerBtn'), drawer = page.locator('#drawer');
      const close = drawer.locator('[data-close-drawer]');
      await burger.click();
      await expect(close).toBeFocused();
      expect((await drawer.locator('.sidenav').boundingBox()).height).toBeGreaterThanOrEqual(88);
      await page.evaluate(() => renderNavs());
      await expect(close).toBeFocused();
      const profile = drawer.locator('.sidenav [data-nav="profile"]');
      await profile.focus();
      await page.evaluate(() => renderNavs());
      await expect(profile).toBeFocused();
      await close.focus();
      await page.keyboard.press('Shift+Tab');
      await expect(drawer.locator('[data-nav="logout"]')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(burger).toBeFocused();
      await burger.click();
      await drawer.locator('[data-nav="files"]').click();
      await expect(burger).toHaveAttribute('aria-expanded','false');
    });
  });
}

test('dialog handles close only their own layer and return focus through the stack', async ({ page }) => {
  await mount(page);
  const chip = page.locator('#acctChip');
  await chip.focus();
  await page.evaluate(() => { window.first = showModal('上一步', '<p>旧内容</p>'); });
  await page.evaluate(() => { showModal('下一步', '<p>新内容</p>'); first.close(); });
  await expect(page.locator('#modalRoot h3')).toHaveText('下一步');
  await page.keyboard.press('Escape');
  await expect(chip).toBeFocused();
  await page.keyboard.press('Control+k');
  await expect(page.locator('#qfQuickJump a').first()).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(() => !!document.activeElement.closest('[role="dialog"]'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(chip).toBeFocused();
});

test('short viewport: long modal body scrolls without losing its actions', async ({ page }) => {
  await page.setViewportSize({width: 390, height: 320});
  await mount(page);
  await page.evaluate(() => {
    showModal('长说明', '<p>' + '测试说明 '.repeat(180) + '</p>', [
      {label: '完成', onClick: () => true}
    ]);
  });
  const modal = page.locator('#modalRoot .modal');
  const action = modal.getByRole('button', {name: '完成'});
  await expect(modal).toBeVisible();
  await action.scrollIntoViewIfNeeded();
  const rect = await action.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(391);
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.y + rect.height).toBeLessThanOrEqual(321);
  await action.click();
  await expect(page.locator('#modalRoot .mask')).toHaveCount(0);
});

test('busy modal ignores Escape until its pending action settles', async ({ page }) => {
  await mount(page);
  await page.evaluate(() => {
    showModal('等待', '<p>内容</p>', [{ label: '继续', onClick: () => new Promise(done => { window.finish = done; }) }]);
  });
  await page.locator('#modalRoot .mops button').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalRoot .modal')).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => finish(true));
  await expect(page.locator('#modalRoot .mask')).toHaveCount(0);
});

test('manual entry renders as a single link in both templates (presentation only)', async ({ page }) => {
  await page.setViewportSize({width: 320, height: 578});
  await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
  await page.goto(fixture);
  await page.waitForSelector('#authRoot .authwrap');
  for (const root of ['#authRoot', '#view']) {
    if (root === '#view') {
      await page.evaluate(async () => {
        document.querySelector('#authRoot').hidden = true;
        document.querySelector('#shellRoot').hidden = false;
        const original = api;
        api = async () => ({status: 503, json: null});
        try { await Views.apikeys(document.querySelector('#view')); }
        finally { api = original; }
      });
    }
    const scope = page.locator(root);
    expect(await scope.locator('a[data-api-manual]').count()).toBe(1);
    await expect(scope.locator('a[data-api-manual]')).toBeVisible();
    await expect(scope).not.toContainText('API_MANUAL_LINK');
    expect(await scope.evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
  }
});
