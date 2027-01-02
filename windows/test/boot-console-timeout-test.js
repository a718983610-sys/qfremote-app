'use strict';
// Exercise the production startup and console handlers under a local clock and stubbed
// Electron API. No service traffic, computer settings, or native windows are used.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
function section(a, b) {
  const first = main.indexOf(a);
  const last = main.indexOf(b, first + a.length);
  assert.ok(first >= 0 && last > first, a);
  return main.slice(first, last);
}
const consoleURL = 'https://app.qfremote.top/';
const source = [
  section('let rendererCrashRebuilds =', 'function createSplash()'),
  section('let offlineDelay =', '// ---------- 缩放'),
  section('function createWindow()', '// RC-04：重连状态广播'),
].join('\n');

function fixture(options = {}) {
  const noop = () => {};
  const asyncNoop = async () => {};
  const logs = [], actions = [], timers = new Map();
  let time = 100000;
  class Contents extends EventEmitter {
    loadURL(url) { this.url = url; return Promise.resolve(); }
    loadFile(file, opt) {
      this.url = 'file:///' + path.basename(file);
      this.offlineQuery = opt.query;
      return file.endsWith('offline.html') && options.badLocalPage
        ? Promise.reject(new Error('read failed')) : Promise.resolve();
    }
    getURL() { return this.url || ''; }
    isDestroyed() { return false; }
    setWindowOpenHandler() {}
    send() {}
  }
  class View {
    constructor() { this.webContents = new Contents(); }
    setBackgroundColor() {}
  }
  class Host extends EventEmitter {
    constructor() { super(); this.dead = false; this.visible = false; this.contentView = { addChildView: noop }; }
    isDestroyed() { return this.dead; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    focus() {}
    destroy() { this.dead = true; this.emit('closed'); }
  }
  const context = {
    win: null, view: null, toolbarView: null, splash: null, splashBornAt: time, mainShown: false,
    suppressShowMain: Boolean(options.tray), desktopToolbarReady: false, failStreak: 0, offlineActive: false,
    PREVIEW: '', CONSOLE_URL: consoleURL, __dirname: path.join(__dirname, '..'), path, Date: { now: () => time },
    setTimeout(f, ms) { const id = Symbol(); timers.set(id, { f, at: time + ms }); return id; },
    setImmediate(f) { return context.setTimeout(f, 0); },
    clearTimeout(id) { timers.delete(id); },
    bootLog: (tag, detail) => logs.push(tag.endsWith('.throw') ? tag + ': ' + detail : tag),
    dialog: { showErrorBox: () => actions.push('native-error') },
    app: { quit: () => actions.push('quit') }, settings: {}, validBounds: () => null,
    windowBgColor: noop, windowBackgroundMaterial: noop, contentBg: noop,
    BaseWindow: Host, WebContentsView: View, currentTheme: () => 'light', viewRegistry: { register: noop, disposeAll: noop },
    session: { fromPartition: () => ({ cookies: { on: noop }, webRequest: { onBeforeRequest: noop, onHeadersReceived: noop, onBeforeSendHeaders: noop } }) },
    testPolicy: { consolePartition: noop }, permissionPolicy: { installPermissionPolicy: noop }, watchThemeSelection: noop,
    attachShortcuts: noop, persistBounds: noop, layout: noop, applyZoom: noop, startWatchdog: noop,
    clearAccountTheme: noop, stopDesktopWindow: noop, exitDesktopFocus: noop, broadcastFs: noop,
    viewsMod:require('../views'),viewMgr:require('../views').createViewManager(), appQuitting:false, accountGeneration:1,
    activeConsoleUser:null, accountLogout:null, authProcessing:false,sessionCtx:null,openSessionSeq:0,sessionRelayOrigin:'',
    stopSessionStatePoll:noop,devicesLanded:false,browsingExt:false,extReturnGate:false,extReturnRecheck:false,
    watchdog: null, probeTimer: null, heartbeatTimer: null, preloadTimer: null,
    socialViews: {}, homeView: null, gateView: null, extBarView: null, devicesView: null, sessionView: null, sessionBarView: null,
    createSplash() { context.splashBornAt = time; },
    safeMode: true, startProbeLoop: noop, processAuthPage: asyncNoop, maybeChatUnlock: asyncNoop, bumpStat: noop,
    checkAdminStatus: noop, consoleLoaded: false, friendsFallbackTried: false,
    FRIENDS_URL: 'https://app.qfremote.top/friends', FRIENDS_FALLBACK_URL: '',
    isTargetUrl: (url) => String(url).startsWith(consoleURL),
  };
  vm.runInNewContext(source, context);
  function advance(ms) {
    const end = time + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]);
      time = next[1].at;
      next[1].f();
    }
    time = end;
  }
  assert.equal(context.createWindow(), true, logs.join(', '));
  return { context, advance, logs, actions, wc: context.view.webContents, host: context.win };
}

(async () => {
  let failed = 0;
  async function check(label, fn) {
    try { await fn(); console.log('PASS ' + label); }
    catch (err) { failed++; console.error('FAIL ' + label + ': ' + err.message); }
  }
  await check('stalled console shows local timeout only when its document is ready', () => {
    const x = fixture();
    x.advance(14999);
    assert.equal(x.host.visible, false);
    assert.equal(x.wc.offlineQuery, undefined);
    x.advance(1);
    assert.equal(x.host.visible, false, 'must not uncover an empty WebContents');
    assert.ok(x.logs.includes('startup.console-timeout'));
    assert.equal(x.wc.offlineQuery.reason, 'startup-timeout');
    assert.equal(x.wc.offlineQuery.u, consoleURL);
    assert.equal(x.wc.offlineQuery.code, undefined);
    x.wc.emit('did-finish-load');
    x.advance(0);
    assert.equal(x.host.visible, true);
  });
  await check('a loaded console is not displaced', () => {
    const x = fixture();
    x.wc.emit('did-finish-load');
    x.advance(15000);
    assert.equal(x.host.visible, true);
    assert.equal(x.wc.offlineQuery, undefined);
  });
  await check('actual first navigation failure retains the normal offline page', () => {
    const x = fixture();
    x.wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', consoleURL, true);
    x.wc.emit('did-finish-load');
    x.advance(16000);
    assert.equal(x.host.visible, true);
    assert.ok(!x.wc.offlineQuery.reason);
    assert.ok(!x.logs.includes('startup.console-timeout'));
  });
  await check('a new main window is visible after its own renderer loads', () => {
    const x = fixture();
    x.wc.emit('did-finish-load');
    x.advance(1000);
    assert.equal(x.host.visible, true);
    x.wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    x.advance(0);
    assert.notEqual(x.context.win, x.host);
    const newView = x.context.view.webContents;
    newView.emit('did-finish-load');
    x.advance(18000);
    assert.equal(x.context.win.visible, true);
    assert.equal(newView.offlineQuery, undefined);
  });
  await check('retired host never starts a probe or a heartbeat on its replacement', () => {
    const x = fixture();
    const calls = [];
    Object.assign(x.context, {safeMode:false, startupAuthFlow:async()=>{},
      startProbeLoop:()=>calls.push('probe'),startPointsHeartbeat:()=>calls.push('heartbeat')});
    x.advance(500);
    x.host.destroy();
    assert.equal(x.context.createWindow(),true);
    x.advance(1600);
    assert.deepEqual(calls,[]);
    x.advance(400);
    assert.deepEqual(calls,['probe','heartbeat']);
  });
  await check('an old deadline cannot reveal or replace a newer pending view', () => {
    const x = fixture();
    x.advance(5000);
    x.host.destroy();
    assert.equal(x.context.createWindow(), true);
    x.advance(10000);
    assert.equal(x.context.win.visible, false);
    assert.equal(x.context.view.webContents.offlineQuery, undefined);
  });
  await check('the timeout page failing to load produces native recovery, not a black window', async () => {
    const x = fixture({ badLocalPage: true });
    x.advance(15000);
    await Promise.resolve();
    assert.equal(x.host.visible, false);
    assert.deepEqual(x.actions, ['native-error', 'quit']);
  });
  await check('start-to-tray remains a deliberate hidden launch', () => {
    const x = fixture({ tray: true });
    x.advance(15000);
    x.wc.emit('did-finish-load');
    x.advance(0);
    assert.equal(x.host.visible, false);
  });
  if (failed) process.exitCode = 1;
})();
