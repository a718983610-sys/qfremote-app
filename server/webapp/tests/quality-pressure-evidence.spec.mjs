// Actual session settings entry, with an inert fixture and local probe responses only.
import { test, expect } from '@playwright/test';

const site = new URL('../index.html', import.meta.url).href;
const pressure = '#qfQualityBp';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.goto(site);
  await page.waitForSelector('.authwrap');
  await page.clock.install();
  await page.evaluate(async () => {
    document.getElementById('authRoot').hidden = true;
    document.getElementById('shellRoot').hidden = false;
    const view = document.getElementById('view');
    view.classList.add('view-session');
    await Views.session(view, '');
    if (Sess.maskCode !== 'NOT_FOUND') throw Error('fixture must not resolve a device');
    document.getElementById('qfMask').hidden = true;
    document.getElementById('qfConnecting').hidden = true;
    const frame = document.createElement('iframe');
    frame.srcdoc = '<main>Local sample</main>';
    await new Promise(resolve => { frame.onload = resolve; document.body.append(frame); });
    Sess.frame = frame;
    Sess.state = 'connected';
    window.pressureFixture = 'L2';
    window.fetch = async url => {
      if (!String(url).endsWith('/session/probe'))
        return new Response(JSON.stringify({ok:false,code:'POLICY_OFF'}));
      const level = window.pressureFixture;
      if (level === 'error') return new Response('{}', {status:503});
      return new Response(JSON.stringify({ok:true, tier:'balanced', decision:{decision:null},
        backpressure:{level, action:level === 'L2' ? 'reduce-resolution-bitrate' : 'reduce-fps'}}));
    };
    sessStartL5Clients(view);
  });
  await page.locator('[data-act="settings"]').evaluate(el => el.click());
  await expect(page.locator(pressure)).toContainText('网络压力 L2');
});

test('a sampled recommendation expires when there is no fresh evidence', async ({ page }) => {
  await page.evaluate(() => { window.pressureFixture = 'error'; });
  await page.clock.runFor(6800);
  await expect(page.locator(pressure)).toContainText('网络压力 L2');
  await page.clock.runFor(1000);
  await expect(page.locator(pressure)).toHaveText('');
  await page.evaluate(async () => {
    window.pressureFixture = 'L1';
    await Sess.qualityCtl.sendOnce();
  });
  await expect(page.locator(pressure)).toContainText('网络压力 L1');
});

test('connection loss hides prior advice, including later probe replies while lost', async ({ page }) => {
  await page.evaluate(() => { setLost(document.getElementById('view'), true); });
  await expect(page.locator(pressure)).toHaveText('');
  await page.evaluate(async () => {
    window.pressureFixture = 'L1';
    await Sess.qualityCtl.sendOnce();
  });
  await expect(page.locator(pressure)).toHaveText('');
});
