'use strict';
// Real Chromium pointer/touch regression for the mobile web touch surface.
// Uses local Chrome + Playwright already present in this test folder. The
// touch port is a deterministic local fixture (no real host is claimed).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const base = path.join(__dirname, '..');
const assets = JSON.parse(fs.readFileSync(path.join(base, 'ASSETS.json'), 'utf8')).files;
const app = fs.readFileSync(path.join(base, assets['app.js']), 'utf8');
const touchSource = app.split('// TOUCH5 CLIENT BEGIN')[1].split('// TOUCH5 CLIENT END')[0];
const attachStart = app.indexOf('function qfAttachTouchControls(');
const attachEnd = app.indexOf('\nfunction renderProductDirectory(', attachStart);
const attachSource = app.slice(attachStart, attachEnd);
const chromePath = process.env.QF_CHROMIUM || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
let browser;

before(async () => {
  assert.ok(attachStart > 0 && attachEnd > attachStart, 'web touch functions must be extractable');
  browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); });

async function pageWithTouch({ dpr = 1, ackDelayMs = 0 } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: dpr, isMobile: true, hasTouch: true,
  });
  const page = await context.newPage();
  await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#fff"><canvas id="view" width="320" height="240" style="display:block;width:320px;height:240px;background:#111"></canvas></body></html>');
  await page.addScriptTag({ content: touchSource });
  await page.addScriptTag({ content: 'function qfSpeedMark(){};\n' + attachSource });
  await page.evaluate((ackDelayMs) => {
    window.__binding = Object.freeze({ account: 'acct', device: 'dev', session: 'sess', revision: 'rev' });
    window.__calls = [];
    let seq = 0;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    window.__port = {
      permits: (scope) => scope === 'input',
      begin: async (action) => {
        seq++;
        return '00000000-0000-4000-8000-' + seq.toString(16).padStart(12, '0');
      },
      finish: async (action, id, scope, payload) => {
        const acceptedAt = performance.now();
        if (ackDelayMs > 0) await wait(ackDelayMs);
        const at = performance.now();
        window.__calls.push({ action, payload: JSON.parse(JSON.stringify(payload)), ackAt: at });
        return {
          id, action, ...window.__binding, state: 'applied', openKeyboard: false,
          timing: {
            serverReceivedAtMs: performance.timeOrigin + acceptedAt + 0.2,
            serverReplyAtMs: performance.timeOrigin + at + 0.2,
            hostReceivedAtMs: performance.timeOrigin + acceptedAt + 0.4,
            hostPerformStartAtMs: performance.timeOrigin + acceptedAt + 0.5,
            hostPerformEndAtMs: performance.timeOrigin + at,
            hostPerformMs: Math.max(0, at - acceptedAt - 0.5),
          },
        };
      },
    };
    window.__touch = qfTouchClient(window.__binding, window.__port, () => true);
    window.__canvas = document.querySelector('#view');
    window.__dispose = qfAttachTouchControls(window.__canvas, document.body, window.__touch, () => true, (_zh, en) => en || _zh);
    window.__frameTimer = setInterval(() => {
      if (typeof window.__canvas._qfTouchFrameHook === 'function') window.__canvas._qfTouchFrameHook();
    }, 16);
  }, ackDelayMs);
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp };
}
async function cleanup(s) {
  await s.page.evaluate(() => { clearInterval(window.__frameTimer); window.__dispose?.(); });
  await s.context.close();
}
async function touch(cdp, type, point) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: point ? [{ x: point.x, y: point.y, id: 1, radiusX: 1, radiusY: 1, force: 1 }] : [],
  });
}
async function trace(page) {
  return page.evaluate(() => JSON.parse(JSON.stringify(window.__canvas.__qfTouchTrace)));
}
async function calls(page) {
  return page.evaluate(() => JSON.parse(JSON.stringify(window.__calls)));
}

test('slow small vertical slide starts at the slop threshold and preserves every pixel', async () => {
  const s = await pageWithTouch();
  try {
    await touch(s.cdp, 'touchStart', { x: 160, y: 180 });
    for (let i = 1; i <= 18; i++) {
      await new Promise(r => setTimeout(r, 16));
      await touch(s.cdp, 'touchMove', { x: 160, y: 180 + i });
    }
    const beforeUp = await trace(s.page);
    assert.equal(beforeUp.gestures.length, 1);
    assert.equal(beforeUp.gestures[0].firstMoveEmitAt !== null, true, 'small slow slide must emit before pointer-up');
    assert.equal(beforeUp.gestures[0].axis, 'y');
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 80));
    const t = (await trace(s.page)).gestures[0];
    const c = (await calls(s.page)).filter(x => x.action === 'scroll');
    assert.equal(t.events.pointerup, 1);
    assert.equal(t.events.pointermove > 10, true);
    assert.equal(t.events.firstScrollCrossAt <= t.firstMoveEmitAt, true);
    assert.ok(t.stages.thresholdToFirstMoveEmitMs < 20, JSON.stringify(t.stages));
    const total = c.reduce((sum, x) => sum + x.payload.delta, 0);
    assert.equal(total, -18, 'applied scroll delta must match finger displacement');
    assert.equal(t.pendingUnits, 0);
    assert.equal(t.ackedUnits >= 18, true);
    assert.equal(t.scrollFails, 0);
    assert.ok(t.firstFrameAfterMoveAt !== null, 'frame paint after first move must be timed');
    assert.ok(t.stages.firstMoveToFirstFrameMs >= 0 && t.stages.firstMoveToFirstFrameMs < 50);
    console.log('GESTURE_SLOW_SMALL ' + JSON.stringify({ trace: t, calls: c.length }));
  } finally { await cleanup(s); }
});

test('fast large vertical slide is 1:1 during drag and has decaying inertia after release', async () => {
  const s = await pageWithTouch();
  try {
    await touch(s.cdp, 'touchStart', { x: 160, y: 230 });
    for (let i = 1; i <= 16; i++) {
      await new Promise(r => setTimeout(r, 8));
      await touch(s.cdp, 'touchMove', { x: 160, y: 230 - i * 12 });
    }
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 1150));
    const t = (await trace(s.page)).gestures[0];
    const c = (await calls(s.page)).filter(x => x.action === 'scroll');
    assert.equal(t.axis, 'y');
    assert.equal(t.pendingUnits, 0);
    assert.equal(t.scrollFails, 0);
    assert.ok(t.fingerTargetAtRelease >= 180);
    assert.ok(Math.abs(t.ackedAtRelease - t.fingerTargetAtRelease) <= 1, 'drag displacement at release matches finger');
    assert.ok(t.ackedUnits > t.fingerTargetAtRelease, 'release must continue with inertia');
    assert.ok(t.scrollRequests > 0 && c.length === t.scrollAcks);
    const maxSingle = Math.max(...c.map(x => Math.abs(x.payload.delta)));
    assert.ok(maxSingle <= 1200, 'each host scroll action stays within protocol bound');
    console.log('GESTURE_FAST_LARGE ' + JSON.stringify({ trace: t, calls: c.length, maxSingle }));
  } finally { await cleanup(s); }
});

test('horizontal slide scrolls on x axis with sign reversed and never sends vertical delta', async () => {
  const s = await pageWithTouch();
  try {
    await touch(s.cdp, 'touchStart', { x: 220, y: 120 });
    for (let i = 1; i <= 12; i++) {
      await new Promise(r => setTimeout(r, 12));
      await touch(s.cdp, 'touchMove', { x: 220 - i * 5, y: 120 });
    }
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 1050));
    const t = (await trace(s.page)).gestures[0];
    const c = (await calls(s.page)).filter(x => x.action === 'scroll');
    assert.equal(t.axis, 'x');
    assert.equal(c.length > 0, true);
    assert.equal(c.every(x => x.payload.axis === 'x'), true);
    assert.ok(c.reduce((sum, x) => sum + x.payload.delta, 0) > 50);
    assert.equal(t.pendingUnits, 0);
    console.log('GESTURE_HORIZONTAL ' + JSON.stringify({ trace: t, calls: c.length }));
  } finally { await cleanup(s); }
});

test('a long still press is right click and does not scroll; a quick double tap remains double', async () => {
  const s = await pageWithTouch();
  try {
    await touch(s.cdp, 'touchStart', { x: 140, y: 120 });
    await new Promise(r => setTimeout(r, 540));
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 30));
    let c = await calls(s.page);
    assert.deepEqual(c.map(x => x.action), ['right']);
    assert.equal(c[0].payload.x > 0 && c[0].payload.x < 1, true);
    await touch(s.cdp, 'touchStart', { x: 140, y: 120 });
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 70));
    await touch(s.cdp, 'touchStart', { x: 141, y: 121 });
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 420));
    c = await calls(s.page);
    assert.deepEqual(c.map(x => x.action), ['right', 'double']);
    const t = await trace(s.page);
    assert.equal(t.gestures.some(g => g.axis === 'y' || g.axis === 'x'), false);
    console.log('GESTURE_RIGHT_DOUBLE ' + JSON.stringify({ actions: c.map(x => x.action), gestures: t.gestures.map(g => g.mode) }));
  } finally { await cleanup(s); }
});

test('a single sub-slop tap still arrives as tap after the double-tap window', async () => {
  const s = await pageWithTouch();
  try {
    await touch(s.cdp, 'touchStart', { x: 100, y: 100 });
    await new Promise(r => setTimeout(r, 30));
    await touch(s.cdp, 'touchMove', { x: 100, y: 102 });
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 420));
    const c = await calls(s.page);
    assert.deepEqual(c.map(x => x.action), ['tap']);
    assert.equal((await trace(s.page)).gestures[0].axis, null);
  } finally { await cleanup(s); }
});

test('slow client ack coalesces moves without losing displacement or blocking final release', async () => {
  const s = await pageWithTouch({ ackDelayMs: 28 });
  try {
    await touch(s.cdp, 'touchStart', { x: 180, y: 230 });
    for (let i = 1; i <= 30; i++) {
      await new Promise(r => setTimeout(r, 6));
      await touch(s.cdp, 'touchMove', { x: 180, y: 230 - i });
    }
    await new Promise(r => setTimeout(r, 250));
    await touch(s.cdp, 'touchEnd', null);
    await new Promise(r => setTimeout(r, 350));
    const t = (await trace(s.page)).gestures[0];
    const c = (await calls(s.page)).filter(x => x.action === 'scroll');
    assert.equal(t.coalescedMoves > 0, true, 'in-flight moves must be coalesced rather than dropped');
    assert.equal(t.pendingUnits, 0);
    assert.equal(c.reduce((sum, x) => sum + x.payload.delta, 0), 30, 'coalescing must not lose any final displacement');
    assert.equal(t.scrollFails, 0);
    console.log('GESTURE_SLOW_ACK ' + JSON.stringify({ trace: t, calls: c.length }));
  } finally { await cleanup(s); }
});

test('DPR 1 and DPR 3 send identical normalized coordinates for identical CSS-pixel gesture', async () => {
  const results = [];
  for (const dpr of [1, 3]) {
    const s = await pageWithTouch({ dpr });
    try {
      await touch(s.cdp, 'touchStart', { x: 200, y: 100 });
      for (let i = 1; i <= 8; i++) {
        await new Promise(r => setTimeout(r, 10));
        await touch(s.cdp, 'touchMove', { x: 200 - i * 4, y: 100 + i });
      }
      await touch(s.cdp, 'touchEnd', null);
      await new Promise(r => setTimeout(r, 200));
      const c = (await calls(s.page)).filter(x => x.action === 'scroll');
      assert.ok(c.length > 0);
      results.push({ dpr, x: c[0].payload.x, y: c[0].payload.y, axis: c[0].payload.axis });
    } finally { await cleanup(s); }
  }
  assert.equal(results[0].axis, results[1].axis);
  assert.ok(Math.abs(results[0].x - results[1].x) < 1e-9);
  assert.ok(Math.abs(results[0].y - results[1].y) < 1e-9);
  console.log('GESTURE_DPR ' + JSON.stringify(results));
});
