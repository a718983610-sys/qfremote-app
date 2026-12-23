#!/usr/bin/env node
/**
 * 真实无头浏览器（Chromium/Chrome via Playwright）Windows 自动重连观察脚本
 * 覆盖 3 个核心场景：
 *   1. 断网恢复（含连续两次 offline）锁定原设备 slot-A
 *   2. 页面隐藏（visibilitychange -> hidden）时不触发重连，恢复可见后再重连
 *   3. 目标撤权且原槽位 slot-A 被另一已授权设备 dev-B 复用时，绝不开错设备
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WIN_DIR = path.join(REPO_ROOT, 'windows');
const OUT_PATH = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, 'evidence', 'browser-reconnect-observation.json');

const require = createRequire(import.meta.url);
let playwright;
for (const candidate of ['playwright', 'playwright-core', path.join(REPO_ROOT, 'website/official/node_modules/playwright')]) {
  try { playwright = require(candidate); break; } catch {}
}
if (!playwright) {
  console.error('[browser-reconnect-observation] playwright not found');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'product-desktop.html' : urlPath.replace(/^\/+/, '');
      const full = path.join(WIN_DIR, rel);
      if (!full.startsWith(WIN_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404); res.end('Not Found'); return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function setupMockDesktopApi(page, initialDevices) {
  await page.addInitScript(({ devices, png }) => {
    window.__obs = { listCalls: 0, viewCalls: [], devices, resetHandlers: [] };
    window.qfrProduct = {
      list: async () => {
        window.__obs.listCalls++;
        return { state: 'directory', more: false, devices: window.__obs.devices };
      },
      view: async (slot) => {
        window.__obs.viewCalls.push(slot);
        const dev = window.__obs.devices.find((d) => d && d.slot === slot);
        return { state: 'frame', width: 2, height: 2, pixels: new Uint8Array(16), turn: 1, id: dev ? dev.id : 'dev-A' };
      },
      pull: () => new Promise(() => {}),
      stop: async () => ({ state: 'stopped' }),
      touch: async () => ({ state: 'unavailable', actions: [] }),
      onReset: (fn) => { window.__obs.resetHandlers.push(fn); },
    };
  }, { devices: initialDevices, png: PNG_1X1 });
}

const { srv, port } = await startServer();
const baseUrl = `http://127.0.0.1:${port}/product-desktop.html`;
const chromeBins = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
const executablePath = chromeBins.find((p) => fs.existsSync(p));
const browser = await playwright.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const t0 = Date.now();
const dt = () => Date.now() - t0;
const scenarios = [];

try {
  // Scenario 1: Double offline -> online recovery locks original dev-A (slot-A)
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const events = [];
    await setupMockDesktopApi(page, [
      { id: 'dev-A', name: 'Office-A', slot: 'slot-A', available: true, online: true, busy: false, platform: 'Windows' },
      { id: 'dev-B', name: 'Office-B', slot: 'slot-B', available: true, online: true, busy: false, platform: 'Windows' },
    ]);
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('li button');
    events.push({ tMs: dt(), step: 'initial_devices_rendered', status: await page.textContent('#status'), count: await page.locator('li button').count() });

    await page.locator('li button').first().click();
    await page.waitForTimeout(150);
    events.push({ tMs: dt(), step: 'opened_dev_A', status: await page.textContent('#status'), viewCalls: await page.evaluate(() => [...window.__obs.viewCalls]) });

    await ctx.setOffline(true);
    await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('offline')); });
    await page.waitForTimeout(150);
    events.push({ tMs: dt(), step: 'after_double_offline', status: await page.textContent('#status'), detail: await page.textContent('#detail') });

    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(600);
    const afterOnline = await page.evaluate(() => ({
      status: document.querySelector('#status')?.textContent || '',
      detail: document.querySelector('#detail')?.textContent || '',
      viewCalls: [...window.__obs.viewCalls],
      listCalls: window.__obs.listCalls,
    }));
    events.push({ tMs: dt(), step: 'after_online_recovery', ...afterOnline });
    const passed = afterOnline.status.includes('正在只读查看') && JSON.stringify(afterOnline.viewCalls) === JSON.stringify(['slot-A', 'slot-A']);
    scenarios.push({ scenario: '1_double_offline_to_online_locked_target_recovery', passed, events });
    await ctx.close();
  }

  // Scenario 2: Page hidden blocks reconnect until visible again
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const events = [];
    await setupMockDesktopApi(page, [{ id: 'dev-A', name: 'Office-A', slot: 'slot-A', available: true, online: true, busy: false, platform: 'Windows' }]);
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('li button').first().click();
    await page.waitForTimeout(150);

    await ctx.setOffline(true);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(600);
    const whileHidden = await page.evaluate(() => ({
      status: document.querySelector('#status')?.textContent || '',
      listCalls: window.__obs.listCalls,
      viewCalls: [...window.__obs.viewCalls],
    }));
    events.push({ tMs: dt(), step: 'online_while_hidden', ...whileHidden });

    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(600);
    const afterVisible = await page.evaluate(() => ({
      status: document.querySelector('#status')?.textContent || '',
      listCalls: window.__obs.listCalls,
      viewCalls: [...window.__obs.viewCalls],
    }));
    events.push({ tMs: dt(), step: 'after_visibility_restored', ...afterVisible });
    const passed = whileHidden.listCalls === 1 && afterVisible.listCalls === 2 && JSON.stringify(afterVisible.viewCalls) === JSON.stringify(['slot-A', 'slot-A']);
    scenarios.push({ scenario: '2_page_hidden_blocks_until_visible', passed, events });
    await ctx.close();
  }

  // Scenario 3: Target revoked & slot-A reused by dev-B -> MUST NOT open dev-B
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const events = [];
    await setupMockDesktopApi(page, [
      { id: 'dev-A', name: 'Office-A', slot: 'slot-A', available: true, online: true, busy: false, platform: 'Windows' },
      { id: 'dev-B', name: 'Office-B', slot: 'slot-B', available: true, online: true, busy: false, platform: 'Windows' },
    ]);
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('li button').first().click();
    await page.waitForTimeout(150);

    await ctx.setOffline(true);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.__obs.devices = [
        { id: 'dev-B', name: 'Office-B', slot: 'slot-A', available: true, online: true, busy: false, platform: 'Windows' },
        { id: 'dev-A', name: 'Office-A', slot: 'slot-B', available: false, online: false, busy: false, platform: 'Windows' },
      ];
    });
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(600);
    const afterRevoked = await page.evaluate(() => ({
      status: document.querySelector('#status')?.textContent || '',
      listCalls: window.__obs.listCalls,
      viewCalls: [...window.__obs.viewCalls],
    }));
    events.push({ tMs: dt(), step: 'after_target_revoked_slot_reused', ...afterRevoked });
    const passed = afterRevoked.status.includes('已不可用或已撤销授权') && JSON.stringify(afterRevoked.viewCalls) === JSON.stringify(['slot-A']);
    scenarios.push({ scenario: '3_target_revoked_slot_reused_no_wrong_device', passed, events });
    await ctx.close();
  }
} finally {
  await browser.close();
  srv.close();
}

const allPassed = scenarios.every((s) => s.passed);
const report = {
  observedAt: new Date().toISOString(),
  browser: 'Chromium (headless via Playwright)',
  pageServed: 'windows/product-desktop.html + windows/product-desktop.js (HTTP 127.0.0.1)',
  allPassed,
  scenarios,
};
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log('[browser-reconnect-observation] allPassed=' + allPassed + ' scenarios=' + scenarios.map((s) => s.scenario + ':' + s.passed).join(', ') + ' out=' + OUT_PATH);
if (!allPassed) process.exit(1);
