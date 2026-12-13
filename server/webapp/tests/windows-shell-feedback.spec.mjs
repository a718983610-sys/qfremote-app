// Packaged local pages, without Electron or a network. The real back bridge sends once and has no receipt.
import { test, expect } from '@playwright/test';

const base = new URL('../../../windows/', import.meta.url);

test.beforeEach(async ({page}) => {
  await page.route('**/*', route => route.request().url().startsWith(base.href) ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.addInitScript(() => {
    window.faults = [];
    window.addEventListener('error', e => faults.push(e.message));
    window.addEventListener('unhandledrejection', e => faults.push(String(e.reason)));
  });
});
test.afterEach(async ({page}) => { expect(await page.evaluate(() => window.faults)).toEqual([]); });

async function splash(page, {width=520, height=360, theme='light', motion='reduce'}={}) {
  await page.setViewportSize({width, height});
  await page.emulateMedia({reducedMotion:motion});
  await page.clock.install();
  await page.goto(new URL('splash.html?v=3.0.0&t=' + theme, base).href);
}

test('Splash: a long wait never claims a server stage, numeric progress or a timeout', async ({page}) => {
  await splash(page);
  const hint = page.getByRole('status');
  await expect(hint).toHaveText('正在启动…');
  await page.clock.fastForward(8100);
  await expect(hint).toHaveText('启动较慢，请稍候…');
  await page.clock.fastForward(8000);
  await expect(page.locator('body')).not.toContainText(/连接|失败|超时|%/);
  expect(await page.getByRole('progressbar', {name:'正在启动'}).getAttribute('aria-valuenow')).toBeNull();
  await expect(page.locator('.bar i')).toBeHidden();
  await expect(page.locator('#ver')).toHaveText('QFRemote v3.0');
});

test('Splash: pause motion while hidden and restore it on return', async ({page}) => {
  await splash(page, {motion:'no-preference'});
  const fill = page.locator('.bar i');
  await expect(fill).toHaveCSS('animation-name', 'load-indet');
  for (const hidden of [true, false]) {
    await page.evaluate(value => {
      Object.defineProperty(document, 'hidden', {configurable:true, value});
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await expect(fill).toHaveCSS('animation-play-state', hidden ? 'paused' : 'running');
  }
});

for (const theme of ['light','dark']) {
  test('Splash: logo, status and version fit the clamped work area / ' + theme, async ({page}) => {
    await splash(page, {theme});
    await page.clock.fastForward(8100);
    const logo = page.locator('img[data-qfr-brand="standard-a"][src="build/icon.png"]');
    expect(await logo.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
    await expect(logo).toHaveCSS('filter', 'none');
    for (const [width,height] of [[520,360],[320,240],[240,210],[180,180],[144,180]]) {
      await page.setViewportSize({width,height});
      const boxes = await page.evaluate(() => {
        const els = document.querySelectorAll('.tile, .name, .tag, .bar, .hint, #ver');
        return [...els].map(el => el.getBoundingClientRect().toJSON()).filter(r => r.height > 0);
      });
      expect(boxes.length).toBeGreaterThanOrEqual(5);
      for (const [i,rect] of boxes.entries()) {
        expect(rect.top).toBeGreaterThanOrEqual(boxes[i-1]?.bottom ?? 0);
        expect(rect.bottom).toBeLessThanOrEqual(height);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(width);
      }
    }
  });
}

async function ext(page, mode='ok', width=320) {
  await page.setViewportSize({width,height:40});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.addInitScript(type => {
    window.sent = 0;
    if (type === 'missing') return;
    window.qfExtBar = {
      onState:cb => { window.nextPage = cb; },
      onTheme:cb => { window.themeChanged = cb; },
      back:type === 'partial' ? undefined : () => {
        window.sent++;
        if (type === 'throw' && sent === 1) throw Error('local detail');
      }
    };
  }, mode);
  await page.goto(new URL('ext-bar.html?t=dark&title=智能客服', base).href);
  return page.getByRole('button', {name:'返回'});
}

for (const mode of ['missing','partial']) {
  test('Extension bar: unavailable back bridge / ' + mode, async ({page}) => {
    const back = await ext(page, mode, 158);
    await expect(back).toBeDisabled();
    await expect(page.getByRole('status')).toHaveText('返回不可用');
    if (mode === 'partial') await page.evaluate(() => nextPage({title:'查询密钥'}));
    await expect(page.getByRole('status')).toHaveText('返回不可用');
    expect(await page.evaluate(() => sent)).toBe(0);
  });
}

test('Extension bar: local send failure stays recoverable and does not invent a receipt', async ({page}) => {
  const back = await ext(page, 'throw', 158);
  const original = page.url();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(back).toBeFocused();
  const status = page.getByRole('status');
  await expect(status).toHaveText('返回失败，请重试');
  expect(await status.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= 40)).toBe(true);
  await page.keyboard.press('Space');
  await expect(status).toBeEmpty();
  expect(await page.evaluate(() => sent)).toBe(2);
  expect(page.url()).toBe(original);
});

test('Extension bar: held Enter sends once, native click still works, focus ring fits the 40px view', async ({page}) => {
  const back = await ext(page);
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await page.evaluate(() => sent)).toBe(1);
  const fits = await back.evaluate(el => {
    const css = getComputedStyle(el), r = el.getBoundingClientRect();
    const ring = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset);
    return ring > 0 && r.top >= ring && r.bottom + ring <= innerHeight;
  });
  expect(fits).toBe(true);
  await back.click();
  expect(await page.evaluate(() => sent)).toBe(2);
});

test('Extension bar: reuse clears stale titles and errors, while theme and long title stay legible', async ({page}) => {
  const back = await ext(page, 'throw');
  await back.click();
  const title = page.locator('#title');
  await expect(title).toHaveText('智能客服');
  for (const value of [null, {}, {title:'  '}, {title:42}]) {
    await page.evaluate(state => nextPage(state), value);
    await expect(title).toHaveText('网页');
    await expect(page.getByRole('status')).toBeEmpty();
  }
  const label = '<b>提交申诉</b>'.repeat(10);
  await page.evaluate(value => { nextPage({title:value}); themeChanged('light'); }, label);
  await expect(title).toHaveText(label);
  await expect(title).toHaveAttribute('title',label);
  await expect(title.locator('b')).toHaveCount(0);
  await expect(title).toHaveCSS('text-overflow','ellipsis');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expect(page.locator('html')).not.toHaveAttribute('data-theme','dark');
  await page.evaluate(() => themeChanged('dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
});
