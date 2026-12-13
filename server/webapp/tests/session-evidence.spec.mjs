// Synthetic, same-origin engine surface. No device lookup, pixels read, key
// events, server access or remote-control methods. Exercise the real sentinel.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const origin = 'http://127.0.0.1:18745';
const site = new URL('../', import.meta.url);
async function mount(page, mode = 'normal') {
  await page.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) return r.abort();
    if (url.pathname === '/console-engine/') return r.fulfill({contentType:'text/html', body:
      '<span id="deskstatus">Connected</span><canvas id="Desk" width="640" height="360"></canvas>' +
      '<span id="DeskControlSpan"><input id="DeskControl" type="checkbox" checked></span>'});
    if (!/^\/(?:[\w.-]+\.(?:js|mjs|css|html|ico)|locales\/[\w.-]+\.json)$/.test(url.pathname)) return r.abort();
    return r.fulfill({path:fileURLToPath(new URL(url.pathname.slice(1), site))});
  });
  await page.goto(origin + '/index.html');
  await page.waitForSelector('.authwrap');
  await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:02Z'));
  await page.evaluate(async mode => {
    document.getElementById('authRoot').hidden = true;
    document.getElementById('shellRoot').hidden = false;
    const view = document.getElementById('view');
    view.classList.add('view-session');
    await Views.session(view, '');
    if (Sess.maskCode !== 'NOT_FOUND') throw Error('device must not resolve');
    document.getElementById('qfMask').hidden = true;
    document.getElementById('qfConnecting').hidden = false;
    history.replaceState(null, '', '#session/fixture');
    const f = document.createElement('iframe');
    f.src = '/console-engine/?node=fixture&viewmode=11&qfm=frame';
    f.id = 'qfFrame'; f.className = 'qf-session-frame';
    await new Promise(done => { f.onload = () => done(); document.body.append(f); });
    const w = f.contentWindow, doc = f.contentDocument;
    const desk = doc.querySelector('#Desk');
    const tile = new w.Image();
    tile.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="black"/></svg>');
    await tile.decode();
    // Preserve the production view/sentinel/SM, but never start any services.
    sessStartL5Clients = () => {};
    QFReconnect = () => ({issue:async()=>{}, stop(){}, start(){this.state='reconnecting';}});
    Object.assign(Sess, {frame:f, state:'connecting', name:'fixture', nodeid:'fixture', vm:11,
      sm:QFSessionSM({now:performance.now()}), t0:performance.now(), maskCode:''});
    w.currentNode = {_id:'node//fixture'};
    w.xxcurrentView = 11;
    const renderer = () => ({State:3, protocol:2, DoPendingOperations(){}, stopInput:false, CanvasId:desk, Canvas:desk.getContext('2d'),
      TilesDrawn:0, tilesReceived:0, PendingOperations:[]});
    w.desktop = {State:3,nodeid:'node//fixture',m:renderer()};
    if (mode === 'shell') { w.desktop = {}; delete w.currentNode; }
    if (mode === 'busy') w.desktop.m.onPreDrawImage = () => { window.fixture.foreign++; };
    if (mode === 'cold') { doc.querySelector('#deskstatus').textContent = 'Connecting'; w.desktop.State = 2; }
    window.fixture = {w, desk, doc, renderer, foreign:0, control:doc.querySelector('#DeskControl'),
      paint(kind='picture', m=w.desktop.m) {
        // MeshCentral 1.3.1 also notifies for copy, failed decode and
        // aborted draw. Only a completed picture is independent evidence.
        const op = [++m.tilesReceived, kind === 'skip' ? 0 : kind === 'copy' ? 1 : 2, tile];
        m.PendingOperations.push(op);
        m.onPreDrawImage?.();
        if (kind === 'picture') { m.Canvas.drawImage(tile, 0, 0); delete op[2]; }
        m.PendingOperations.shift();
        m.TilesDrawn++;
        if (m.TilesDrawn === m.tilesReceived) m.TilesDrawn = m.tilesReceived = 0;
      }};
    syncSessionFrameGeometry();
    setStage(view, 'peer-connecting');
    startSentinel(view);
  },mode);
}
const tick = (page,n=1) => page.clock.runFor(n*250);
const state = page => page.evaluate(() => ({state:Sess.state, sm:Sess.sm.state,
  text:document.querySelector('#qfBadgeTxt').textContent,
  pending:document.querySelector('#qfBadge').classList.contains('sv-badge--retry'),
  visible:document.querySelector('#qfConnecting').hidden && !Sess.frame.inert}));
async function pending(page,text='画面确认中') {
  const sample = await state(page);
  expect(sample).toMatchObject({state:'connected', text, pending:true, visible:true});
  expect(sample.sm).not.toBe('HEALTHY');
}
async function healthy(page) {
  expect(await state(page)).toMatchObject({state:'connected', sm:'HEALTHY', text:'会话已连接', pending:false, visible:true});
}
test('an empty engine and a sized canvas do not attest either surface', async ({page}) => {
  await mount(page,'shell');
  await tick(page,2);
  await pending(page);
  expect(await page.evaluate(() => sessInputReady())).toBe(false);
});
test('status, resize, decode errors, copy and incomplete draw cannot confirm first frame', async ({page}) => {
  await mount(page);
  await tick(page,2);
  await page.evaluate(() => {
    fixture.desk.width = 640;
    fixture.desk.getContext('2d').fillRect(0,0,640,360);
    for (const kind of ['skip','copy','aborted']) fixture.paint(kind);
  });
  await tick(page,2);
  await pending(page);
  await page.evaluate(() => { fixture.control.checked=false; fixture.paint(); });
  await tick(page,2);
  await pending(page,'输入待确认');
  await page.evaluate(() => { fixture.control.checked=true; });
  await tick(page);
  expect((await state(page)).sm).not.toBe('HEALTHY');
  await tick(page);
  await healthy(page);
});
test('first tile between polling ticks counts; blocked local input never implies remote effect', async ({page}) => {
  await mount(page,'cold');
  await page.evaluate(async () => {
    fixture.w.desktop.State=3;
    fixture.doc.querySelector('#deskstatus').textContent='Connected';
    await Promise.resolve();
    fixture.paint();
  });
  await tick(page,2);
  await healthy(page);
  await page.evaluate(() => { fixture.w.desktop.m.stopInput=true; });
  await tick(page);
  await pending(page,'输入待确认');
  await page.evaluate(() => { fixture.w.desktop.m.stopInput=false; fixture.control.disabled=true; });
  await tick(page,2);
  await pending(page,'输入待确认');
  await page.evaluate(() => { fixture.control.disabled=false; fixture.doc.querySelector('#DeskControlSpan').hidden=true; });
  await tick(page,2);
  await pending(page,'输入待确认');
  await page.evaluate(() => { fixture.doc.querySelector('#DeskControlSpan').hidden=false; });
  await tick(page,2);
  await healthy(page);
});
test('engine replacement, canvas reset and reconnect each require new independent draw', async ({page}) => {
  await mount(page);
  await tick(page,2);
  await page.evaluate(() => fixture.paint());
  await tick(page,2);
  await healthy(page);
  await page.evaluate(() => {
    fixture.old=fixture.w.desktop.m;
    fixture.w.desktop.m=fixture.renderer();
    fixture.paint('picture',fixture.old);
  });
  await tick(page);
  await pending(page);
  await page.evaluate(() => fixture.paint());
  await tick(page,2);
  await healthy(page);
  await page.evaluate(() => { fixture.desk.width=fixture.desk.width; });
  await tick(page);
  await pending(page);
  await page.evaluate(() => fixture.paint());
  await tick(page,2);
  await healthy(page);
  await page.evaluate(() => { fixture.doc.querySelector('#deskstatus').textContent='Disconnected'; });
  await tick(page);
  expect((await state(page)).state).toBe('lost');
  await page.evaluate(() => { fixture.doc.querySelector('#deskstatus').textContent='Connected'; });
  await page.clock.runFor(1700);
  await pending(page);
  await page.evaluate(() => fixture.paint());
  await page.clock.runFor(1500);
  await healthy(page);
  expect(await page.evaluate(() => {
    teardownSession();
    return [fixture.old.onPreDrawImage, fixture.w.desktop.m.onPreDrawImage].every(v => v == null);
  })).toBe(true);
});
test('busy observer is never overwritten; transport remains available without a render receipt', async ({page}) => {
  await mount(page,'busy');
  await tick(page,2);
  await page.evaluate(() => fixture.paint());
  await tick(page,2);
  await pending(page);
  expect(await page.evaluate(() => fixture.foreign)).toBe(1);
});
test('an old target or renderer cannot supply evidence for this session', async ({page}) => {
  await mount(page);
  await tick(page,2);
  await page.evaluate(() => { fixture.w.desktop.nodeid='node//old'; fixture.paint(); });
  await tick(page,2);
  await pending(page);
  await page.evaluate(() => { fixture.w.desktop.nodeid='node//fixture'; });
  await tick(page,2);
  await pending(page);
  await page.evaluate(() => fixture.paint());
  await tick(page,2);
  await healthy(page);
  await page.evaluate(() => { delete fixture.w.currentNode; });
  await tick(page,2);
  await pending(page);
});
test('a reset and new draw in the same task cannot borrow a previous positive', async ({page}) => {
  await mount(page);
  await tick(page,2);
  await page.evaluate(() => fixture.paint());
  await tick(page,2);
  await healthy(page);
  await page.evaluate(() => { fixture.desk.height=fixture.desk.height; fixture.paint(); });
  await tick(page);
  expect((await state(page)).sm).not.toBe('HEALTHY');
  await tick(page);
  await healthy(page);
});
test('observer handoff, teardown and invalid input records stay conservative', async ({page}) => {
  await mount(page);
  await tick(page,2);
  await page.evaluate(() => { fixture.paint(); delete fixture.w.desktop.m.stopInput; });
  await tick(page,2);
  await pending(page,'输入待确认');
  await page.evaluate(() => { fixture.w.desktop.m.stopInput=false; });
  await tick(page,2);
  await healthy(page);
  await page.evaluate(() => {
    fixture.callback = () => fixture.foreign++;
    fixture.w.desktop.m.onPreDrawImage = fixture.callback;
  });
  await tick(page);
  await pending(page);
  expect(await page.evaluate(() => {
    teardownSession();
    return fixture.w.desktop.m.onPreDrawImage === fixture.callback;
  })).toBe(true);
});
