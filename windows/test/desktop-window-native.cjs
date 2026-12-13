'use strict';
// Explicit opt-in only: from windows/, .\node_modules\.bin\electron.cmd test\desktop-window-native.cjs
// This is a standalone Electron fixture. Never boot main.js or navigate to a service.
if (process.platform !== 'win32' || !process.versions.electron) {
  console.error('NOT_RUN: interactive Windows with Electron required');
  process.exit(2);
}
const { app, session, BaseWindow, WebContentsView, ipcMain, Menu } = require('electron');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createViewRegistry } = require('../view-registry');
const { createDesktopWindow } = require('../desktop-window');
const trust = require('../ipc-trust');
const root = path.resolve(__dirname, '..');
const result = { os: process.platform, electron: process.versions.electron, tests: [], networkAttempts: 0, frames: [], captureAttempts: [] };
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'qf-window-fixture-')));
app.commandLine.appendSwitch('disable-background-networking');
// CI's virtual display may not have a working GPU. This is the offline fixture only.
app.disableHardwareAcceleration();
app.enableSandbox();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, name) {
  for (let n=0; n<100; n++) {
    if (await fn()) { result.tests.push(name); return; }
    await wait(40);
  }
  throw new Error('timeout: '+name);
}
// A visible BaseWindow is not proof that a reparented WebContentsView has a
// compositor surface. Wait for actual layout and paint, then require real pixels.
async function captureBar(host, bar) {
  const wc = bar.webContents;
  result.stage = 'bar-render-ready';
  const ready = await wc.executeJavaScript(`(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const dock=document.querySelector('#dock'), back=document.querySelector('#back');
    return !document.hidden && document.body.classList.contains('detached') &&
      dock.getBoundingClientRect().width>0 && back.getBoundingClientRect().width>0;
  })()`);
  assert.ok(ready, 'local bar controls not rendered');
  const {width,height} = bar.getBounds();
  assert.ok(width>0 && height===40, 'unexpected native bar bounds');
  for (let attempt=1; attempt<=5; attempt++) {
    result.stage = 'bar-capture';
    await wait(200*attempt);
    assert.ok(!host.isDestroyed() && host.isVisible() && !wc.isDestroyed(), 'host closed during paint');
    const row = { mount: result.frames.length+1, attempt };
    result.captureAttempts.push(row);
    let image;
    try {
      image = await wc.capturePage({x:0,y:0,width,height});
    } catch (err) {
      row.error = err.message;
      if (!/UnknownVizError/.test(err.message) || attempt===5) throw err;
      continue;
    }
    if (image.isEmpty()) { row.error = 'empty frame'; continue; }
    const size = image.getSize(), bytes = image.toBitmap(), shades = new Set();
    for (let i=0;i<bytes.length;i+=4) shades.add(Math.floor((bytes[i]+bytes[i+1]+bytes[i+2])/12));
    if (size.width<8 || size.height<8 || shades.size<8) { row.error = 'flat or undersized frame'; continue; }
    result.frames.push({...size,tones:shades.size,pngSha256:createHash('sha256').update(image.toPNG()).digest('hex')});
    result.stage = 'bar-painted';
    return;
  }
  throw new Error('no non-flat native bar frame');
}
function finish(error) {
  if (error) result.error = error.message;
  console.log(JSON.stringify(result));
  app.exit(error ? 1 : 0);
}
setTimeout(() => finish(new Error('offline native fixture timed out')), 45000).unref();
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const guest = session.fromPartition('qf-window-isolated');
  for (const ses of [guest,session.defaultSession]) {
    ses.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false));
    ses.setPermissionCheckHandler(()=>false);
    ses.webRequest.onBeforeRequest((d, cb) => {
      const blocked = !/^(file:|data:|about:blank)/.test(d.url);
      if (blocked) result.networkAttempts++;
      cb({cancel:blocked});
    });
  }
  const owner = new BaseWindow({width:910,height:620,show:false});
  const prefs = {session:guest,sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false};
  const page = new WebContentsView({webPreferences:prefs});
  const bar = new WebContentsView({webPreferences:{...prefs,preload:path.join(root,'session-bar-preload.js')}});
  const registry = createViewRegistry();
  for (const [name,v] of [['session',page],['sessionBar',bar]]) {
    owner.contentView.addChildView(v);
    v.setBounds({x:0,y:0,width:800,height:400});
    registry.register(name,v,{parent:owner.contentView});
    v.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  }
  const doc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><h1>Offline native fixture</h1><input id="same">';
  await Promise.all([page.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(doc)),
    bar.webContents.loadFile(path.join(root,'session-bar.html'))]);
  bar.setVisible(false);
  await page.webContents.executeJavaScript('document.querySelector("#same").value="kept"');
  const pageID=page.webContents.id, barID=bar.webContents.id;
  let navigations=0, ends=0, docks=0;
  page.webContents.on('did-start-loading',()=>{navigations++;});
  const context={mode:'desktop',name:'Offline fixture'};
  const placements = [];
  const controller = createDesktopWindow({BaseWindow, registry, barHeight:40,
    savePlacement(p){placements.push(p);},
    isAllowed:r=>r.owner===owner && r.page===page && r.bar===bar && r.context===context,
    endSession(){ends++;controller.release(false);},
    dockSession(){
      assert.ok(controller.release(true)); docks++;
      page.setBounds({x:0,y:0,width:780,height:410});
      page.setVisible(true);owner.show();owner.focus();page.webContents.focus();
    }});
  const ctx={dirname:root,platform:process.platform,allWindows:()=>BaseWindow.getAllWindows()};
  ipcMain.on('qf-sessionbar-window',(e,action)=>{
    assert.ok(trust.assertTrustedIpcSender(e,'qf-sessionbar-window',ctx));
    assert.ok(trust.validateIpcArgs('qf-sessionbar-window',[action]).ok);
    controller.command(e.sender,action);
  });
  async function mount() {
    owner.show(); owner.focus();
    await until(()=>owner.isFocused(),'owner focused');
    assert.ok(controller.mount({owner,page,bar,context,options:{width:720,height:480,minWidth:640,minHeight:420}}));
    const w = BaseWindow.getAllWindows().find(w=>w!==owner);
    await until(()=>w && w.isFocused() && w.isVisible() && bar.webContents.executeJavaScript('document.body.classList.contains("detached")'),'visible host');
    assert.equal(trust.findHostWindow(bar.webContents, BaseWindow.getAllWindows()), w);
    assert.equal(trust.findHostWindow(page.webContents, BaseWindow.getAllWindows()), w);
    assert.equal(page.webContents.session,guest);
    assert.equal(page.webContents.id,pageID);assert.equal(bar.webContents.id,barID);
    assert.equal(page.getBounds().y,40);
    await captureBar(w,bar);
    result.tests.push('same two views, original partition and painted local bar');
    return w;
  }
  // Only exercise the offline local bar. No remote input or product session is created.
  const click = id=>bar.webContents.executeJavaScript('document.getElementById('+JSON.stringify(id)+').click()');
  const first=await mount();
  const [x,y]=first.getPosition();first.setPosition(x+8,y+8);
  await until(()=>first.getPosition()[0] !== x,'independent move');
  first.setContentSize(800,520);
  await until(()=>page.getBounds().width===first.getContentBounds().width && page.getBounds().height===first.getContentBounds().height-40,'resize');
  await click('max');await until(()=>first.isMaximized(),'maximize');
  await click('max');await until(()=>!first.isMaximized(),'unmaximize');
  await click('min');await until(()=>first.isMinimized(),'minimize');
  controller.focus();await until(()=>first.isFocused()&&!first.isMinimized(),'restore');
  await click('full');await until(()=>first.isFullScreen()&&!owner.isFullScreen(),'host fullscreen only');
  await click('full');await until(()=>!first.isFullScreen(),'exit fullscreen');
  const beforeDock = first.getNormalBounds();
  await click('dock');await until(()=>docks===1&&first.isDestroyed()&&owner.isFocused()&&page.webContents.isFocused(),'dock and restore owner focus');
  assert.equal(await page.webContents.executeJavaScript('document.querySelector("#same").value'),'kept');
  assert.equal(navigations,0);assert.equal(ends,0);
  assert.equal(placements.length,1);
  assert.deepEqual(placements[0],{...beforeDock,maximized:false});
  const second=await mount();
  // BaseWindow teardown clears a WebContentsView's getter. Retain the native
  // objects themselves so the test still verifies that closing destroyed both.
  const pageContents=page.webContents, barContents=bar.webContents;
  assert.ok(pageContents && barContents && !pageContents.isDestroyed() && !barContents.isDestroyed());
  const beforeClose=second.getNormalBounds();
  second.close();
  await until(()=>ends===1&&registry.size()===0&&second.isDestroyed()&&pageContents.isDestroyed()&&barContents.isDestroyed(),'native close and dispose once');
  assert.equal(placements.length,2);
  assert.deepEqual(placements[1],{...beforeClose,maximized:false});
  result.normalFramesSaved=placements.length;
  assert.equal(result.networkAttempts,0);
  assert.equal(result.frames.length,2);
  assert.equal(result.tests.length,16);
  result.stage = 'complete';
  finish();
}).catch(finish);
