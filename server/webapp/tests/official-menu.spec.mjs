// Official website only: serve repository files under a local test origin; no app requests.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../../../website/official/', import.meta.url));
const origin = 'https://official.invalid';
test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = path.resolve(root, '.' + url.pathname + (url.pathname.endsWith('/') ? 'index.html' : ''));
    return file.startsWith(root) ? route.fulfill({ path: file }) : route.abort();
  });
  await page.setViewportSize({ width: 375, height: 430 });
});

for (const route of ['/', '/features/', '/pricing/', '/download/', '/changelog/', '/help/']) {
  test('official mobile menu releases keyboard focus: ' + route, async ({page}) => {
    await page.goto(origin + route);
    const toggle = page.locator('#menu-toggle');
    const drawer = page.locator('#mobile-menu');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(drawer.locator('a').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
    await expect(drawer).toBeHidden();
    await page.keyboard.press('Enter');
    await drawer.locator('a').last().focus();
    await page.keyboard.press('Tab');
    await expect(drawer).toBeHidden({timeout: 1000});
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    expect(await page.evaluate(() => document.querySelector('#main').contains(document.activeElement))).toBe(true);
  });
}

test('official menu follows focus across the mobile breakpoint, not an unrelated control', async ({page}) => {
  await page.goto(origin + '/help/');
  const toggle = page.locator('#menu-toggle');
  await toggle.click();
  await page.locator('#mobile-menu [data-nav=download]').focus();
  await page.setViewportSize({ width: 1024, height: 700 });
  await expect(page.locator('#mobile-menu')).toBeHidden();
  await expect(page.locator('.nav [data-nav=download]')).toBeFocused({timeout: 1000});
  await page.locator('#faq-search').focus();
  await page.setViewportSize({ width: 375, height: 430 });
  await expect(toggle).toBeVisible();
  await expect(page.locator('#faq-search')).toBeFocused();
});
