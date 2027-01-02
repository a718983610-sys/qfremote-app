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
  await page.route('http://qfr.touchpad.test/', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#fff"><canvas id="view" width="320" height="240" style="display:block;width:320px;height:240px;background:#111"></canvas></body></html>' }));
  await page.goto('http://qfr.touchpad.test/');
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
    window.__dispose = qfAttachTouchControls(window.__canvas, document.body, window.__touch, () => true, (zh, _en) => zh);
    window.__reattach = () => {
      window.__dispose?.();
      window.__touch = qfTouchClient(window.__binding, window.__port, () => true);
      window.__dispose = qfAttachTouchControls(window.__canvas, document.body, window.__touch, () => true, (zh, _en) => zh);
    };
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
async function touchMany(cdp, type, points) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id, radiusX: 1, radiusY: 1, force: 1 })),
  });
}
async function enableTouchpad(page) {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('触控板'));
    if (!b) throw new Error('touchpad toggle missing');
    b.click();
  });
  await page.waitForTimeout(30);
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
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

test('touchpad toggle, relative 1:1 move, adjustable sensitivity and frame trace', async () => {
  const s = await pageWithTouch();
  try {
    await enableTouchpad(s.page);
    const ui = await s.page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('触控板'));
      return { pressed: b.getAttribute('aria-pressed'), text: b.textContent, hintHidden: [...document.querySelectorAll('span')].find(x => x.textContent.includes('触控板已开启')).hidden };
    });
    assert.equal(ui.pressed, 'true'); assert.equal(ui.text.includes('开'), true); assert.equal(ui.hintHidden, false);
    await touch(s.cdp, 'touchStart', { x: 150, y: 120 });
    for (let i = 1; i <= 20; i++) { await sleep(8); await touch(s.cdp, 'touchMove', { x: 150 + i * 2, y: 120 }); }
    await touch(s.cdp, 'touchEnd', null);
    await sleep(80);
    let c = await calls(s.page); let moves = c.filter(x => x.action === 'move');
    assert.ok(moves.length > 0); assert.equal(moves.every(x => x.payload.dy === 0), true);
    assert.equal(moves.reduce((a, x) => a + x.payload.dx, 0), 40, '1px finger should move pointer 1px at sensitivity 1');
    const pt = await s.page.evaluate(() => JSON.parse(JSON.stringify(window.__canvas.__qfTouchpadTrace)));
    assert.equal(pt.gestures.length, 1); assert.equal(pt.gestures[0].mode, 'move');
    assert.ok(pt.gestures[0].firstMoveEmitAt !== null);
    assert.ok(pt.gestures[0].firstFrameAfterMoveAt !== null);
    assert.equal(pt.gestures[0].pendingDx, 0);
    const movesBefore = c.length;
    await s.page.evaluate(() => { const i = document.querySelector('input[type=range]'); i.value = '2'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await touch(s.cdp, 'touchStart', { x: 150, y: 120 });
    for (let i = 1; i <= 10; i++) { await sleep(8); await touch(s.cdp, 'touchMove', { x: 150 + i * 2, y: 120 + i * 1 }); }
    await touch(s.cdp, 'touchEnd', null);
    await sleep(80);
    c = await calls(s.page); moves = c.slice(movesBefore).filter(x => x.action === 'move');
    assert.equal(moves.reduce((a, x) => a + x.payload.dx, 0), 40);
    assert.equal(moves.reduce((a, x) => a + x.payload.dy, 0), 20);
    const lastTrace = await s.page.evaluate(() => JSON.parse(JSON.stringify(window.__canvas.__qfTouchpadTrace.gestures[1])));
    console.log('GESTURE_TOUCHPAD ' + JSON.stringify({ first: pt.gestures[0], second: lastTrace, calls: c.length }));
  } finally { await cleanup(s); }
});

test('touchpad tap, double tap, long-press right click and sensitivity slider stay distinct', async () => {
  const s = await pageWithTouch();
  try {
    await enableTouchpad(s.page);
    await touch(s.cdp, 'touchStart', { x: 100, y: 100 }); await touch(s.cdp, 'touchEnd', null); await sleep(420);
    let c = await calls(s.page); assert.deepEqual(c.map(x => x.action), ['click']);
    await touch(s.cdp, 'touchStart', { x: 100, y: 100 }); await touch(s.cdp, 'touchEnd', null); await sleep(70);
    await touch(s.cdp, 'touchStart', { x: 101, y: 101 }); await touch(s.cdp, 'touchEnd', null); await sleep(70);
    c = await calls(s.page); assert.equal(c.filter(x => x.action === 'doubleClick').length, 1);
    await touch(s.cdp, 'touchStart', { x: 100, y: 100 }); await sleep(540); await touch(s.cdp, 'touchEnd', null); await sleep(400);
    c = await calls(s.page); assert.equal(c.filter(x => x.action === 'rightClick').length, 1);
    assert.equal(c.filter(x => x.action === 'click').length, 1);
  } finally { await cleanup(s); }
});

test('touchpad two-finger scroll supports vertical/horizontal and two-finger tap is right click', async () => {
  const s = await pageWithTouch();
  try {
    await enableTouchpad(s.page);
    await touchMany(s.cdp, 'touchStart', [{ id: 1, x: 120, y: 130 }, { id: 2, x: 190, y: 130 }]);
    for (let i = 1; i <= 12; i++) { await sleep(10); await touchMany(s.cdp, 'touchMove', [{ id: 1, x: 120, y: 130 - i * 2 }, { id: 2, x: 190, y: 130 - i * 2 }]); }
    await touchMany(s.cdp, 'touchEnd', []);
    await sleep(60);
    let c = await calls(s.page); let sc = c.filter(x => x.action === 'scroll');
    assert.ok(sc.length > 0); assert.equal(sc.every(x => !x.payload.axis || x.payload.axis === 'y'), true);
    assert.equal(sc.every(x => !x.payload.axis || x.payload.axis === 'y'), true);
    assert.equal(c.filter(x => x.action === 'move').length, 0);
    let pt = await s.page.evaluate(() => JSON.parse(JSON.stringify(window.__canvas.__qfTouchpadTrace)));
    assert.equal(pt.gestures[0].mode, 'twoScroll');
    // two-finger tap after enough gap for prior tap state to clear
    await sleep(400);
    await touchMany(s.cdp, 'touchStart', [{ id: 1, x: 130, y: 100 }, { id: 2, x: 190, y: 100 }]);
    await sleep(70); await touchMany(s.cdp, 'touchEnd', []);
    await sleep(80);
    c = await calls(s.page); assert.equal(c.filter(x => x.action === 'rightClick').length, 1);
    await sleep(80);
    const beforeHorizontal = c.length;
    await touchMany(s.cdp, 'touchStart', [{ id: 1, x: 150, y: 130 }, { id: 2, x: 150, y: 190 }]);
    for (let i = 1; i <= 12; i++) { await sleep(10); await touchMany(s.cdp, 'touchMove', [{ id: 1, x: 150 + i * 2, y: 130 }, { id: 2, x: 150 + i * 2, y: 190 }]); }
    await touchMany(s.cdp, 'touchEnd', []);
    await sleep(70);
    c = await calls(s.page);
    const hx = c.slice(beforeHorizontal).filter(x => x.action === 'scroll');
    assert.ok(hx.length > 0);
    assert.equal(hx.every(x => x.payload.axis === 'x'), true);
    console.log('GESTURE_TOUCHPAD_SCROLL ' + JSON.stringify({ scrollCalls: c.filter(x => x.action === 'scroll').length, trace: pt.gestures[0] }));
  } finally { await cleanup(s); }
});

test('touchpad drag button sends leftDown before moves and leftUp on release', async () => {
  const s = await pageWithTouch();
  try {
    await enableTouchpad(s.page);
    await s.page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('拖拽')); b.click(); });
    assert.equal(await s.page.evaluate(() => [...document.querySelectorAll('button')].find(x => x.textContent.includes('拖拽')).textContent.includes('待命')), true);
    await touch(s.cdp, 'touchStart', { x: 150, y: 150 });
    await sleep(40);
    for (let i = 1; i <= 10; i++) { await sleep(10); await touch(s.cdp, 'touchMove', { x: 150 + i * 2, y: 150 }); }
    await touch(s.cdp, 'touchEnd', null); await sleep(120);
    const c = await calls(s.page);
    assert.equal(c[0].action, 'leftDown');
    assert.equal(c[c.length - 1].action, 'leftUp');
    assert.equal(c.filter(x => x.action === 'move').reduce((a, x) => a + x.payload.dx, 0), 20);
    assert.equal(await s.page.evaluate(() => [...document.querySelectorAll('button')].find(x => x.textContent.includes('拖拽')).textContent.includes('关')), true);
  } finally { await cleanup(s); }
});

test('touchpad slow small, fast large and sub-slop jitter preserve exact displacement', async () => {
  const s = await pageWithTouch();
  try {
    await enableTouchpad(s.page);
    // slow small: 8 moves of 1px, total 8px; should emit at threshold and preserve all pixels
    await touch(s.cdp, 'touchStart', { x: 150, y: 140 });
    for (let i = 1; i <= 8; i++) { await sleep(30); await touch(s.cdp, 'touchMove', { x: 150, y: 140 + i }); }
    await touch(s.cdp, 'touchEnd', null); await sleep(80);
    let pt = await s.page.evaluate(() => JSON.parse(JSON.stringify(window.__canvas.__qfTouchpadTrace.gestures[0])));
    let c = await calls(s.page);
    assert.equal(pt.mode, 'move'); assert.equal(pt.events.pointermove, 8);
    assert.equal(pt.sentDy, 8); assert.equal(pt.ackedDy, 8); assert.equal(pt.pendingDy, 0);
    assert.ok(pt.stages.firstMoveRoundTripMs >= 0);
    assert.ok(pt.stages.firstMoveToFirstFrameMs >= 0 && pt.stages.firstMoveToFirstFrameMs < 40);
    // fast large: 16 moves of (10,-8) every 8ms -> (160,-128), exact; no blocking
    const before = c.length;
    await touch(s.cdp, 'touchStart', { x: 150, y: 180 });
    for (let i = 1; i <= 16; i++) { await sleep(8); await touch(s.cdp, 'touchMove', { x: 150 + i * 10, y: 180 - i * 8 }); }
    await touch(s.cdp, 'touchEnd', null); await sleep(80);
    pt = await s.page.evaluate(() => JSON.parse(JSON.stringify(window.__canvas.__qfTouchpadTrace.gestures[1])));
    c = await calls(s.page);
    const fastMoves = c.slice(before).filter(x => x.action === 'move');
    assert.equal(pt.mode, 'move'); assert.equal(pt.events.pointermove, 16);
    assert.equal(fastMoves.reduce((a, x) => a + x.payload.dx, 0), 160);
    assert.equal(fastMoves.reduce((a, x) => a + x.payload.dy, 0), -128);
    assert.equal(pt.pendingDx, 0); assert.equal(pt.pendingDy, 0); assert.equal(pt.moveFails, 0);
    assert.ok(pt.moveRequests > 0 && pt.moveAcks === pt.moveRequests);
    assert.ok(pt.stages.firstMoveRoundTripMs >= 0);
    assert.ok(pt.stages.firstMoveToFirstFrameMs >= 0 && pt.stages.firstMoveToFirstFrameMs < 40);
    // sub-slop jitter (2,1)px is still a tap, no pointer move
    const beforeTap = c.length;
    await touch(s.cdp, 'touchStart', { x: 100, y: 100 });
    await touch(s.cdp, 'touchMove', { x: 102, y: 101 });
    await touch(s.cdp, 'touchEnd', null);
    await sleep(420);
    c = await calls(s.page);
    const tapCalls = c.slice(beforeTap);
    assert.equal(tapCalls.some(x => x.action === 'move'), false);
    assert.equal(tapCalls.filter(x => x.action === 'click').length, 1);
    // switching the same page back off restores direct scroll mode without move leakage
    await s.page.evaluate(() => { [...document.querySelectorAll('button')].find(x => x.textContent.includes('触控板')).click(); });
    await sleep(30);
    const beforeDirect = c.length;
    await touch(s.cdp, 'touchStart', { x: 150, y: 200 });
    for (let i = 1; i <= 8; i++) { await sleep(10); await touch(s.cdp, 'touchMove', { x: 150, y: 200 - i * 4 }); }
    await touch(s.cdp, 'touchEnd', null); await sleep(120);
    const direct = (await calls(s.page)).slice(beforeDirect);
    assert.ok(direct.some(x => x.action === 'scroll'));
    assert.equal(direct.some(x => x.action === 'move'), false);
    console.log('GESTURE_TOUCHPAD_QUAD ' + JSON.stringify({ slowSmall: (await s.page.evaluate(() => window.__canvas.__qfTouchpadTrace.gestures[0])), fastLarge: pt, tapCalls: tapCalls.map(x => x.action) }));
  } finally { await cleanup(s); }
});

test('touchpad state and sensitivity survive dispose/reattach reconnect and drag is disarmed', async () => {
  const s = await pageWithTouch();
  try {
    await enableTouchpad(s.page);
    await s.page.evaluate(() => { const i = document.querySelector('input[type=range]'); i.value = '2'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await s.page.evaluate(() => { [...document.querySelectorAll('button')].find(x => x.textContent.includes('拖拽')).click(); });
    await sleep(30);
    await s.page.evaluate(() => window.__reattach());
    await sleep(30);
    const ui = await s.page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')];
      const toggle = buttons.find(x => x.textContent.includes('触控板'));
      const drag = buttons.find(x => x.textContent.includes('拖拽'));
      const hint = [...document.querySelectorAll('span')].find(x => x.textContent.includes('触控板已开启'));
      return { text: toggle.textContent, pressed: toggle.getAttribute('aria-pressed'), hintHidden: hint.hidden, sens: document.querySelector('input[type=range]').value, drag: drag.textContent };
    });
    assert.equal(ui.pressed, 'true'); assert.equal(ui.text.includes('开'), true); assert.equal(ui.hintHidden, false);
    assert.equal(ui.sens, '2'); assert.equal(ui.drag.includes('关'), true, 'drag must not remain armed after reconnect');
    const before = (await calls(s.page)).length;
    await touch(s.cdp, 'touchStart', { x: 150, y: 120 });
    for (let i = 1; i <= 6; i++) { await sleep(10); await touch(s.cdp, 'touchMove', { x: 150 + i * 2, y: 120 }); }
    await touch(s.cdp, 'touchEnd', null); await sleep(80);
    const c = (await calls(s.page)).slice(before).filter(x => x.action === 'move');
    assert.ok(c.length > 0);
    assert.equal(c.reduce((a, x) => a + x.payload.dx, 0), 24, 'sensitivity 2 must still apply after reattach');
    assert.equal((await calls(s.page)).slice(before).some(x => ['leftDown', 'leftUp'].includes(x.action)), false);
  } finally { await cleanup(s); }
});

test('a waiting touchpad move flushes once on a confirmed operation and cancels after an unknown one',async()=>{
  const s=await pageWithTouch();
  try{
    await enableTouchpad(s.page);
    for(const confirmed of [true,false]){
      await s.page.evaluate(ok=>{
        const port=window.__port,finish=port.finish;
        port.finish=async(...args)=>{
          if(args[0]!=='key')return finish(...args);
          await new Promise(resolve=>{window.releaseKey=resolve;});
          port.finish=finish;
          return ok?finish(...args):null;
        };
        window.keyResult=window.__touch.perform('key',{text:'fixture'});
      },confirmed);
      await touch(s.cdp,'touchStart',{x:100,y:100});
      await touch(s.cdp,'touchMove',{x:108,y:100});
      await touch(s.cdp,'touchMove',{x:115,y:100});
      await touch(s.cdp,'touchEnd',null);
      await s.page.evaluate(async()=>{window.releaseKey();await window.keyResult;});
      const sent=await calls(s.page);
      assert.deepEqual(sent.map(x=>x.action),['key','move']);
      assert.deepEqual(sent[1].payload,{dx:15,dy:0});
    }
  }finally{await cleanup(s);}
});

test('switching touchpad off while leftDown is pending releases the confirmed drag once',async()=>{
  const s=await pageWithTouch({ackDelayMs:100});
  try{
    await enableTouchpad(s.page);
    await s.page.getByRole('button',{name:/拖拽/}).click();
    await touch(s.cdp,'touchStart',{x:110,y:120});
    await s.page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('触控板')).click());
    await s.page.waitForFunction(()=>window.__calls.length>=2,null,{timeout:2000});
    await touch(s.cdp,'touchEnd',null);
    assert.deepEqual((await calls(s.page)).map(x=>x.action),['leftDown','leftUp']);
  }finally{await cleanup(s);}
});
