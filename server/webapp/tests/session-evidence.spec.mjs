// Synthetic, same-origin engine surface. No device lookup, pixels read, key
// events, server access or remote-control methods. Exercise the real sentinel.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const defaultOrigin = 'http://127.0.0.1:18745';
const site = new URL('../', import.meta.url);
async function mount(page, mode = 'normal', origin = defaultOrigin) {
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
    if (mode === 'tools') {
      S.auth='in'; S.user='fixture-user';
      S.license={username:S.user,ok:true,decision:{allow:true},hasKey:true,webEnabled:true};
    }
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
    if (mode === 'network') {
      const controller = QFReconnect;
      QFReconnect = opts => controller({...opts,fetchFn:async()=>({status:404})});
    } else QFReconnect = () => ({issue:async()=>{}, stop(){}, start(){this.state='reconnecting';}});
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

// Synthetic, local-only MeshCentral-shaped UI. All domain methods below are
// counters or focus targets; no real external server, clipboard or keys.
const toolsPanel='#qfDesktopTools', openTools='[data-act="settings"]';
const action = name => '[data-desktop-action="'+name+'"]';
async function setupTools(page) {
  await mount(page,'tools');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>{
    const {w,doc}=fixture;
    fixture.calls=[];
    Object.assign(QF_PRE,{frame:Sess.frame,owner:S.user,nodeid:'fixture'});
    Object.assign(Sess,{adopted:true,effVm:11,identityCheck:'match'});
    Object.assign(w,{userinfo:{_id:'user//fixture-user',name:S.user},meshes:{m:{}},features2:0,desktopsettings:{autoclipboard:false},
      GetNodeRights:()=>8,deskSendKeys:()=>fixture.calls.push('unexpected-key'),
      showDeskClip:()=>fixture.calls.push('open-blank-dialog'),showDesktopSettings:()=>{
        fixture.calls.push('open-settings');w.xxdialogMode=7;doc.querySelector('#d7bitmapscaling').hidden=false;
      }});
    Object.assign(w.currentNode,{meshid:'m',conn:1,agent:{id:4}});
    w.desktop.contype=1;
    Object.assign(w.desktop.m,{
      displays:{1:'one',2:'two',65535:'all'},selectedDisplay:1,
      SetDisplay:id=>fixture.calls.push(['select',id]),GetDisplayNumbers:()=>fixture.calls.push('readback'),
      SendCompressionLevel:()=>fixture.calls.push('unexpected-encoder-write')
    });
    doc.body.insertAdjacentHTML('beforeend',
      '<span id="DeskMonitorSelectionSpan"><span id="DeskMonitorSelectionX1">1</span><span id="DeskMonitorSelectionX2">2</span><span id="DeskMonitorSelectionX65535">all</span></span>'+
      '<select id="deskkeys"><option>test</option></select><button id="DeskWD">Send</button><button id="DeskClip">Clipboard</button>'+
      '<button id="deskActionsSettings">Settings</button><select id="d7bitmapscaling" hidden><option>1024</option><option>768</option><option>512</option></select>');
    Object.defineProperty(w.navigator,'clipboard',{value:{
      readText:()=>fixture.calls.push('unexpected-read'),writeText:()=>fixture.calls.push('unexpected-write')}});
    fixture.paint();
  });
  await tick(page,2);
  await healthy(page);
  await page.locator(openTools).click();
  await expect(page.locator(action('monitor'))).toBeDisabled();
  await expect(page.locator(action('combo'))).toBeEnabled({timeout:1500});
}
test('manual tools: monitor options are engine-owned; changing selection and a script click do nothing',async({page})=>{
  await setupTools(page);
  await expect(page.locator('[data-display-info]')).toContainText('640 × 360');
  await expect(page.locator('[data-display-info]')).toContainText('远端系统分辨率与 DPI 未上报');
  await page.locator('[data-monitor-choice]').selectOption('2');
  await page.locator(action('monitor')).evaluate(el=>el.click());
  expect(await page.evaluate(()=>fixture.calls)).toEqual([]);
  await page.locator(action('monitor')).click();
  expect(await page.evaluate(()=>fixture.calls)).toEqual([['select',2],'readback']);
  await expect(page.locator(action('monitor'))).toBeDisabled();
  await expect(page.locator('[data-tool-feedback]')).toContainText('等待显示器回读');
  await page.evaluate(()=>{fixture.w.desktop.m.selectedDisplay=2;});
  await tick(page);
  await expect(page.locator('[data-tool-feedback]')).toContainText('等待显示器回读');
  await page.evaluate(()=>{const m=fixture.w.desktop.m; m.displays={...m.displays};});
  await tick(page);
  await expect(page.locator('[data-tool-feedback]')).toContainText('引擎报告已选显示器 2');
  await expect(page.locator('[data-tool-feedback]')).toContainText('等待新画面');
  await expect(page.locator(action('combo'))).toBeDisabled();
  await page.evaluate(()=>fixture.paint());
  await tick(page,2);
  await expect(page.locator(action('combo'))).toBeEnabled();
  await page.locator('[data-monitor-choice]').selectOption('65535');
  await page.locator(action('monitor')).click();
  await page.clock.runFor(6200);
  await expect(page.locator('[data-tool-feedback]')).toContainText('未收到');
  expect(await page.evaluate(()=>fixture.calls)).toEqual([['select',2],'readback',['select',65535],'readback']);
});
async function selectSecond(page) {
  await setupTools(page);
  await page.locator('[data-monitor-choice]').selectOption('2');
  await page.locator(action('monitor')).click();
}
async function secondReport(page) {
  await page.evaluate(()=>{
    const m=fixture.w.desktop.m;
    m.selectedDisplay=2;
    m.displays={...m.displays};
  });
  await tick(page);
}
async function waitingForDisplay(page) {
  expect((await state(page)).sm).not.toBe('HEALTHY');
  expect((await state(page)).text).toBe('画面确认中');
  await expect(page.locator(action('combo'))).toBeDisabled();
  await expect(page.locator('[data-display-info]')).not.toContainText('640 × 360');
}
test('display change: a list, old picture, cancelled or copied tile do not qualify; a new completed draw does',async({page})=>{
  await selectSecond(page);
  await waitingForDisplay(page);
  await page.evaluate(()=>{fixture.paint();});
  await tick(page,2);
  await secondReport(page);
  await page.evaluate(()=>{for (const kind of ['skip','copy','aborted']) fixture.paint(kind);});
  await tick(page,2);
  await waitingForDisplay(page);
  await expect(page.locator('[data-tool-feedback]')).toContainText('等待新画面');
  await page.evaluate(()=>fixture.paint());
  await tick(page);
  expect((await state(page)).sm).not.toBe('HEALTHY');
  await tick(page);
  expect((await state(page)).sm).toBe('HEALTHY');
  await expect(page.locator(action('combo'))).toBeEnabled();
  await expect(page.locator('[data-tool-feedback]')).toContainText('新绘制');
  await expect(page.locator('[data-tool-feedback]')).not.toContainText('切换成功');
  expect(await page.evaluate(()=>fixture.calls)).toEqual([['select',2],'readback']);
});
test('display change: queued old tile completed after target list cannot verify a new surface',async({page})=>{
  await selectSecond(page);
  await page.evaluate(()=>{
    const m=fixture.w.desktop.m;
    m.PendingOperations.push([++m.tilesReceived,2,fixture.desk]);
  });
  await secondReport(page);
  await page.evaluate(()=>{
    const m=fixture.w.desktop.m;
    m.onPreDrawImage();
    const old=m.PendingOperations.shift();delete old[2];
    m.TilesDrawn=m.tilesReceived=0;
  });
  await tick(page,2);await waitingForDisplay(page);
  await page.evaluate(()=>fixture.paint());await tick(page,2);
  await expect(page.locator(action('combo'))).toBeEnabled();
});
test('display change: closing and reopening settings does not remove the barrier or replay the choice',async({page})=>{
  await selectSecond(page);
  await page.locator('[data-close="qfScrimSettings"]').click();
  await expect(page.locator('#qfFrame')).toHaveAttribute('inert','');
  await tick(page,2);
  await secondReport(page);
  await page.locator(openTools).click();
  await waitingForDisplay(page);
  await expect(page.locator('[data-tool-feedback]')).toContainText('等待新画面');
  await page.clock.runFor(6200);
  await waitingForDisplay(page);
  await expect(page.locator('[data-tool-feedback]')).toContainText('未收到');
  await secondReport(page);
  await page.evaluate(()=>fixture.paint());await page.clock.runFor(1800);
  await expect(page.locator('[data-tool-feedback]')).not.toContainText('新绘制');
  expect(await page.evaluate(()=>fixture.calls)).toEqual([['select',2],'readback']);
});
test('display change: changing selected id on a previously mismatched reply is not a fresh reply',async({page})=>{
  await selectSecond(page);
  await page.evaluate(()=>{const m=fixture.w.desktop.m;m.displays={...m.displays};});
  await tick(page);
  await page.evaluate(()=>{fixture.w.desktop.m.selectedDisplay=2;fixture.paint();});
  await tick(page,2);await waitingForDisplay(page);
  await expect(page.locator('[data-tool-feedback]')).toContainText('等待显示器回读');
  await secondReport(page);
  await page.evaluate(()=>fixture.paint());await tick(page,2);
  await expect(page.locator(action('combo'))).toBeEnabled();
});
for (const reason of ['different-target','different-renderer','revoked','account-change','old-navigation','attempt-change','lost']) {
  test('display change: late list or draw cannot settle after '+reason,async({page})=>{
    await selectSecond(page);await secondReport(page);
    await page.evaluate(reason=>{
      const {w,doc}=fixture;
      const m=w.desktop.m;
      if (reason==='different-target') w.currentNode._id='node//other';
      if (reason==='different-renderer') w.desktop.m={...fixture.renderer(),displays:m.displays,selectedDisplay:2};
      if (reason==='revoked') w.GetNodeRights=()=>256;
      if (reason==='account-change') S.sessGen++;
      if (reason==='old-navigation') QF_PRE.navGen++;
      if (reason==='attempt-change') Sess.attemptGen++;
      if (reason==='lost') doc.querySelector('#deskstatus').textContent='Disconnected';
      fixture.paint('picture',m);
    },reason);
    await tick(page,2);
    await expect(page.locator('[data-tool-feedback]')).not.toContainText('新绘制');
    await expect(page.locator('[data-tool-feedback]')).not.toContainText('引擎报告已选');
    await expect(page.locator(action('combo'))).toBeDisabled();
    expect(await page.evaluate(()=>fixture.calls)).toEqual([['select',2],'readback']);
  });
}
test('display change: no follow-up read when the initial action synchronously loses its connection', async({page})=>{
  await setupTools(page);
  await page.evaluate(()=>{
    fixture.w.desktop.m.SetDisplay=id=>{
      fixture.calls.push(['select',id]);
      fixture.doc.querySelector('#deskstatus').textContent='Disconnected';
    };
  });
  await page.locator('[data-monitor-choice]').selectOption('2');
  await page.locator(action('monitor')).click();
  await tick(page);
  expect(await page.evaluate(()=>fixture.calls)).toEqual([['select',2]]);
  await expect(page.locator(action('combo'))).toBeDisabled();
});
test('display change: stale success does not survive clearing the canvas',async({page})=>{
  await selectSecond(page);await secondReport(page);
  await page.evaluate(()=>fixture.paint());await tick(page,2);
  await expect(page.locator('[data-tool-feedback]')).toContainText('新绘制');
  await page.evaluate(()=>{fixture.desk.width=fixture.desk.width;});
  await tick(page);
  await waitingForDisplay(page);
  await expect(page.locator('[data-tool-feedback]')).not.toContainText('新绘制');
});
test('native selected display change also invalidates a settled picture without opening settings',async({page})=>{
  await setupTools(page);
  await page.locator('[data-close="qfScrimSettings"]').click();
  await page.evaluate(()=>{fixture.w.desktop.m.selectedDisplay=2;});
  await tick(page,2);await pending(page);
  await page.evaluate(()=>fixture.paint());await tick(page,2);
  await healthy(page);
  expect(await page.evaluate(()=>fixture.calls)).toEqual([]);
});
test('manual tools: input and combination keys hand focus to the original controls; clipboard is an empty dialog only',async({page})=>{
  await setupTools(page);
  for (const [name,id] of [['input','DeskControl'],['combo','deskkeys']]) {
    await page.locator(action(name)).click();
    expect(await page.evaluate(()=>fixture.doc.activeElement.id)).toBe(id);
    await page.locator(openTools).click();
  }
  await page.locator(action('clip')).click();
  expect(await page.evaluate(()=>fixture.calls)).toEqual(['open-blank-dialog']);
});
test('manual tools: video scaling only stages the existing dialog; never claims OS resolution',async({page})=>{
  await setupTools(page);
  await page.locator('[data-stream-choice]').selectOption('768');
  await page.locator(action('scale')).click();
  expect(await page.evaluate(()=>[fixture.calls,fixture.doc.querySelector('#d7bitmapscaling').value,
      fixture.w.xxdialogMode,fixture.doc.activeElement.id])).toEqual([['open-settings'],'768',7,'d7bitmapscaling']);
});
test('manual tools: asymmetric clipboard policy and native availability remain authoritative',async({page})=>{
  await setupTools(page);
  for(const conf of ['both-blocked','no-agent-clipboard','automatic','hidden','disabled','missing']) {
    await page.evaluate(kind=>{
      const {w,doc}=fixture;
      w.features2=kind==='both-blocked'?0x1800:0;w.currentNode.agent.id=kind==='no-agent-clipboard'?11:4;
      w.desktopsettings.autoclipboard=kind==='automatic';
      const b=doc.getElementById('DeskClip');b.hidden=kind==='hidden';b.disabled=kind==='disabled';
      if(kind==='missing') delete w.showDeskClip;
    },conf);
    await tick(page);
    await expect(page.locator(action('clip'))).toBeDisabled();
    await expect(page.locator(action('combo'))).toBeEnabled();
  }
  expect(await page.evaluate(()=>fixture.calls)).toEqual([]);
});
for (const reason of ['no-rights','view-only','restricted','unknown','stale-frame','wrong-node','wrong-owner','wrong-account',
    'non-agent','disabled-input','wrong-grant','replaced-engine','wrong-url','duplicate-node','rebind','offline']) {
  test('manual tools fail closed immediately before user action: '+reason,async({page})=>{
    await setupTools(page);
    await page.locator('[data-monitor-choice]').selectOption('2');
    await page.evaluate(reason=>{
      const {w,doc}=fixture;
      switch(reason) {
        case 'no-rights': w.GetNodeRights=()=>0;break;
        case 'view-only': w.GetNodeRights=()=>8|256;break;
        case 'restricted': w.GetNodeRights=()=>8|4096;break;
        case 'unknown': delete w.GetNodeRights;break;
        case 'stale-frame': QF_PRE.navGen++; break;
        case 'wrong-node': w.currentNode._id='node//fixture-old';break;
        case 'wrong-owner': w.userinfo.name='new-user';break;
        case 'wrong-account': S.sessGen++;break;
        case 'non-agent': w.desktop.contype=4;break;
        case 'disabled-input': doc.getElementById('DeskControl').checked=false;break;
        case 'wrong-grant': S.license.webEnabled=false;break;
        case 'replaced-engine': w.desktop={...w.desktop};break;
        case 'wrong-url': w.history.replaceState(null,'','/?node=fixture&qfm=frame');break;
        case 'duplicate-node': w.history.replaceState(null,'','/console-engine/?node=fixture&node=other&qfm=frame');break;
        case 'rebind': Sess.identityCheck='unknown';break;
        case 'offline': doc.getElementById('deskstatus').textContent='Disconnected';break;
      }
    },reason);
    await page.locator(action('monitor')).click();
    expect(await page.evaluate(()=>fixture.calls)).toEqual([]);
  });
}
for (const [width,height] of [[320,568],[667,320],[1024,768]]) {
  test('manual tools: no horizontal overflow and 44px targets at '+width+'×'+height,async({page})=>{
    await page.setViewportSize({width,height});await setupTools(page);
    await page.evaluate(()=>document.documentElement.style.fontSize='24px');
    const misses=await page.locator(toolsPanel).evaluate(p=>[p,...p.querySelectorAll('select,button,p,div')].filter(el=>
      el.getClientRects().length && (el.scrollWidth>el.clientWidth+1 || el.matches('button,select')&&el.clientHeight<42 ||
        el.getBoundingClientRect().right>innerWidth + 1)).map(el=>el.outerHTML.slice(0,120)));
    expect(misses).toEqual([]);
  });
}
async function offlineDesktop(page) {
  await mount(page,'network');
  await page.evaluate(()=>{
    fixture.links=0;fixture.w.connectDesktop=()=>fixture.links++;fixture.paint();
  });
  await tick(page,2);await healthy(page);
  await page.context().setOffline(true);
  await page.waitForFunction(()=>navigator.onLine===false,null,{polling:50,timeout:2000});
  await tick(page,1);
  expect(await page.evaluate(()=>[Sess.state,Sess.frame.inert,Sess.reconnectCtl.attempts])).toEqual(['lost',true,0]);
}
test('browser transport: real offline/online without a fresh paint cannot recover the old surface',async({page})=>{
  await offlineDesktop(page);
  await page.clock.runFor(11000);
  expect(await page.evaluate(()=>[Sess.reconnectCtl.attempts,fixture.links])).toEqual([0,0]);
  await page.context().setOffline(false);
  await page.clock.runFor(2500);
  expect(await page.evaluate(()=>[Sess.state,Sess.frame.inert])).toEqual(['lost',true]);
  await page.evaluate(()=>fixture.paint());await page.clock.runFor(1800);
  await healthy(page);
  expect(await page.evaluate(()=>[Sess.recovery,fixture.links])).toEqual([null,0]);
});
test('browser transport: cancel remains reachable and is terminal through return of network',async({page})=>{
  await page.setViewportSize({width:320,height:568});await offlineDesktop(page);
  const button=page.locator('[data-act="reconnect-cancel"]');
  await expect(button).toBeVisible();await button.click({timeout:2000});
  await expect(page.locator('#qfMaskT')).toHaveText('已取消重连');
  await page.context().setOffline(false);
  await page.clock.runFor(25000);
  expect(await page.evaluate(()=>[Sess.state,Sess.frame.inert,fixture.links,Sess.reconnectCtl])).toEqual(['failed',true,0,null]);
  await expect(page.locator('[data-act=retry]')).toBeVisible();
});
test('browser transport: confirmed offline waits are bounded; exit never reconnects',async({page})=>{
  await offlineDesktop(page);await page.clock.runFor(61500);
  expect(await page.evaluate(()=>[Sess.state,Sess.reconnectCtl,fixture.links])).toEqual(['failed',null,0]);
  await page.evaluate(()=>teardownSession());await page.context().setOffline(false);
  await page.clock.runFor(10000);
  expect(await page.evaluate(()=>[Sess.state,fixture.links])).toEqual(['idle',0]);
});

// Exercise the exact Dart-embedded detector and click guard. This is a
// cross-client DOM contract check, not an Android native WebView run.
test('browser transport: Android host cannot reopen a declined or cancelled Web recovery',async({page})=>{
  const {readFileSync}=await import('node:fs');
  const dart=readFileSync(new URL('../../../android-app/lib/core/watchdog_core.dart',import.meta.url),'utf8');
  const script=name=>dart.split("const String "+name+" = r'''")[1].split("'''")[0];
  await offlineDesktop(page);
  const sample=async()=>[await page.evaluate(script('kDetectJs')),await page.evaluate(script('kClickJs'))];
  await expect(page.locator('#qfViewer')).toHaveAttribute('data-qf-recovery','web');
  expect(await sample()).toEqual(['unknown',false]);
  await page.locator('[data-act=reconnect-cancel]').click();
  await expect(page.locator('#qfViewer')).toHaveAttribute('data-qf-recovery','manual');
  expect(await sample()).toEqual(['unknown',false]);
  await page.evaluate(()=>document.querySelector('[data-act=retry]').click());
  await expect(page.locator('#qfMaskT')).toHaveText('已取消重连');
  await page.context().setOffline(false);
  await page.clock.runFor(10000);
  expect(await page.evaluate(()=>[Sess.state,Sess.frame.inert,fixture.links])).toEqual(['failed',true,0]);
});

test('loopback TCP: actual stream interruption, one bounded reconnect, a new draw and no auto-replay',async({page})=>{
  const {createServer}=await import('node:http');
  // Test-only transport and renderer. A real local TCP connection is torn
  // down; the OS network adapter and a real remote host are never touched.
  let stream, requests=0;
  const server=createServer((req,res)=>{
    if (req.method!=='GET' || req.url!=='/sample') {res.writeHead(404);res.end();return;}
    requests++;stream=res;
    res.writeHead(200,{'X-Content-Type-Options':'nosniff','Content-Type':'text/plain','Cache-Control':'no-store'});
    res.write('connected');
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  try {
    const url='http://127.0.0.1:'+server.address().port+'/sample';
    await mount(page,'network',new URL(url).origin);
    await page.route(url,r=>r.continue());
    await page.evaluate(url=>{
      const output=fixture.doc.getElementById('deskstatus');
      fixture.links=0;fixture.receipts=0;
      async function open() {
        try {
          const response=await fetch(url);
          if (!response.ok) throw Error('local transport unavailable');
          const reader=response.body.getReader();
          if (!(await reader.read()).done) { output.textContent='Connected'; fixture.receipts++; }
          while (!(await reader.read()).done) { /* drain until test interrupts */ }
        } catch {} finally { output.textContent='Disconnected'; }
      }
      fixture.w.connectDesktop=()=>{fixture.links++;void open();};
      void open();
    },url);
    await expect.poll(()=>page.evaluate(()=>fixture.receipts)).toBe(1);
    await page.evaluate(()=>fixture.paint());await tick(page,2);await healthy(page);
    expect(requests).toBe(1);stream.destroy();
    await expect.poll(()=>page.evaluate(()=>fixture.doc.querySelector('#deskstatus').textContent)).toBe('Disconnected');
    await tick(page);
    await expect.poll(()=>page.evaluate(()=>fixture.receipts)).toBe(2);
    await tick(page,2);await pending(page);
    expect(requests).toBe(2);
    await page.evaluate(()=>fixture.paint());await tick(page,2);await healthy(page);
    await page.clock.runFor(16000);
    expect(await page.evaluate(()=>[fixture.links,Sess.recovery])).toEqual([1,null]);
    expect(requests).toBe(2);
    await page.evaluate(()=>teardownSession());
  } finally {
    stream?.destroy();server.closeAllConnections();await new Promise(done=>server.close(done));
  }
});
