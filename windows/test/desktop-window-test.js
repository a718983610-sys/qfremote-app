'use strict';
// Run the actual window controller, registry, UI entry points and shutdown handlers against
// local event emitters. No Electron, OS permissions, production navigation or remote host.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { createDesktopWindow } = require('../desktop-window');
const { createViewRegistry } = require('../view-registry');
const { createViewManager } = require('../views');
const ipcTrust = require('../ipc-trust');
const dirname = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(dirname, 'main.js'), 'utf8');
const cases = [];
function check(name, test) { assert.ok(test, name); cases.push(name); }
function fn(name) {
  const i = main.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name);
  return main.slice(main.slice(i-6, i) === 'async ' ? i-6 : i, main.indexOf('\n}', i) + 2);
}
function block(start, end = '\n});') {
  const i = main.indexOf(start), j = main.indexOf(end, i);
  assert.ok(i >= 0 && j > i, start);
  return main.slice(i, j + end.length);
}
const code = [
  ...['rememberDesktopWindow','desktopWindowAllowed','disposeDesktopWindow','stopDesktopWindow','openDesktopWindow','dockDesktopWindow',
    'desktopChromeActive','desktopChromeState','exitDesktopFocus','refreshDesktopChrome','focusDesktopContent',
    'broadcastViewState','sessionInBackground','layout','applyViewVisibility','attachShortcuts','activeKey','activeWc','showView',
    'sendSessionBarState','setSessionState','openSession','closeSession','showGate','handleManualLogout','ticketResumeBeforeReconnect','openLockWindow',
    'handleForceLogoutSignal','gateTerminateSession','processAuthPage'].map(fn),
  block("trustedOn('qf-nav',"), block("trustedOn('qf-sessionbar-back',"),
  block("trustedOn('qf-sessionbar-window',", ');'), block("app.on('before-quit',"),
  block("win.on('hide',", ');'), block("powerMonitor.on('lock-screen',", ');')
].join('\n');
function fixture() {
  const events = [], hosts = [], handlers = {}, noop = () => {}, later = async () => {};
  let focused = null;
  class Host extends EventEmitter {
    constructor(options) {
      super();
      this.opts = options;
      this.contentView = {
        children: [],
        addChildView(v) {
          if (this.failOn === v) throw new Error('fixture transfer failure');
          assert.ok(!this.children.includes(v));
          this.children.push(v);
        },
        removeChildView(v) { this.children = this.children.filter(other => v !== other); }
      };
      this.bounds = { x:0, y:0, width:960, height:540 };
      hosts.push(this);
    }
    isFocused() { return focused === this; }
    focus() { focused = this; }
    show() { this.visible = true; this.focus(); }
    isVisible() { return !!this.visible; }
    hide() { this.visible = false; this.emit('hide'); }
    getBounds() { return this.bounds; }
    getNormalBounds() { return this.normalBounds || this.bounds; }
    getContentBounds() { return this.bounds; }
    isDestroyed() { return !!this.dead; }
    close() { let prevent=false; this.emit('close', {preventDefault(){prevent=true;}}); if (!prevent) this.destroy(); }
    destroy() { if (this.dead) return; this.dead = true; this.emit('closed'); }
    minimize() { this.min = true; focused = null; }
    restore() { this.min = false; this.emit('restore'); }
    isMinimized() { return !!this.min; }
    isMaximized() { return !!this.max; }
    maximize() { this.max = true; this.emit('maximize'); }
    unmaximize() { this.max = false; this.emit('unmaximize'); }
    isFullScreen() { return !!this.full; }
    setFullScreen(v) { this.full = v; this.emit(v?'enter-full-screen':'leave-full-screen'); }
    loadFile(name) { assert.equal(path.basename(name), 'lock.html'); }
  }
  const owner = new Host(); owner.show();
  const registry = createViewRegistry(), viewMgr = createViewManager();
  viewMgr.noteLogin(); viewMgr.switchTo('session');
  function view(name) {
    const wc = Object.assign(new EventEmitter(), {
      isDestroyed(){ return this.closed > 0; }, closed:0,
      close(){ this.closed++; this.emit('destroyed'); },
      isLoadingMainFrame(){return !!this.busy;}, session:{}, messages:[], focuses:0,
      focus(){this.focuses++;}, isFocused(){return false;},
      getURL(){return this.url;}, url:pathToFileURL(path.join(dirname, name + '.html')).href,
      send(...args){this.messages.push(args);}, loadURL(){events.push(name+'-navigated');}
    });
    const v = { webContents:wc, setVisible(value){this.visible=value;}, setBounds(value){this.rect=value;} };
    owner.contentView.addChildView(v);
    return v;
  }
  const page = view('fixture'), bar = view('session-bar');
  registry.register('session', page, {parent:owner.contentView});
  registry.register('sessionBar', bar, {parent:owner.contentView});
  const s = {
    clearAccountPresentation:noop, win:owner, viewMgr, viewRegistry:registry, sessionView:page, sessionBarView:bar,
    path, __dirname:dirname, process:{platform:process.platform}, ipcTrust, socialViews:{},
    clampSizeToWorkArea:()=>({width:1000,height:700,workArea:{x:-1000,y:0,width:1000,height:700}}),
    windowBgColor:()=> '#101010', windowBackgroundMaterial:noop, currentTheme:()=> 'dark',
    desktopToolbarReady:true, desktopFocus:null, sessionCtx:{barId:1,mode:'desktop',name:'设备样例',nodeId:'not-disclosed',url:'fixture'},
    view:view('console'), devicesView:view('devices'), toolbarView:view('toolbar'), gateView:view('gate'),
    homeView:null, extBarView:null, browsingExt:false, gateDecision:null, appQuitting:false, lockWin:null, forceWin:null,
    activeWc:()=>null, sessionRelayOrigin:'fixture', openSessionSeq:1, createDevicesView:noop,
    TOOLBAR_HEIGHT:52,SESSION_BAR_HEIGHT:40,DESKTOP_FOCUS_HEIGHT:36,DESKTOP_CHROME_HEIGHT:44,
    trustedOn:(name,cb)=>{handlers[name]=cb;}, sessionWiring:{stop:()=>events.push('stop')},
    qfProtocol:{unbindSession:why=>events.push(why)}, bootLog:noop, ensureGateView:noop, sendGateState:noop,
    app:new EventEmitter(),powerMonitor:new EventEmitter(),BrowserWindow:Host, PREVIEW:false, IS_TEST:false, flushConsoleCookies:noop,
    reconnectTicketStore:{hasUsableTicket:()=>true,attemptResume:async()=>({kind:'credential'}),stopSession:noop},
    leaBindingSession:null, accountGeneration:1, accountLogout:null, activeConsoleUser:'a', lastLoginPostAt:0,
    resetAdminStatus:noop, checkAdminStatus:later, observeConsoleAccount:noop, licenseCheckBusy:false,
    notifyLeaLogout:later,terminateSubSessions:later,credStore:{clear:noop,has:()=>false},settings:{auth:{}},
    saveSettings:noop,reloadSocialViewsToStart:noop,recoverConsoleViewAfterLogout:noop,
    authSession:noop, CONSOLE_URL:'fixture',autologinMod:{clearConsoleSession:later},gateCredsMemory:null,
    authProcessing:false,pendingVerify:null,gateUsername:'A',authPolicy:{noteSuccess:noop},isTargetUrl:()=>true,
    devicesLanded:true,runLicenseGateCheck:later,maybeInstallSystemServices:later,maybeCheckLeaHealth:later,
    notifyLeaLogin:later,currentGateUsername:()=>s.gateUsername,refreshReconnectTicketAfterLogin:later,schedulePreload:noop
  };
  const host = createDesktopWindow({BaseWindow:Host,registry,barHeight:40,isAllowed:r=>s.desktopWindowAllowed(r),
    endSession:()=>s.closeSession(),dockSession:()=>s.dockDesktopWindow(),savePlacement:p=>s.rememberDesktopWindow(p)});
  s.desktopWindow = host;
  vm.runInNewContext(code, s);
  s.attachShortcuts(page.webContents);
  const pop = (sender=s.toolbarView.webContents)=>handlers['qf-nav']({sender}, 'popout-desktop');
  const command = (action,sender=bar.webContents)=>handlers['qf-sessionbar-window']({sender},action);
  return { s,owner,page,bar,registry,viewMgr,events,hosts,host,pop,command,handlers };
}
async function run() {
  const {s,owner,page,bar,registry,host,hosts,pop,command,events,viewMgr} = fixture();
  const wc = page.webContents, original = wc.session;
  pop(wc); check('only actual toolbar can request popout', !host.active());
  pop(); const w=hosts[1];
  check('separate taskbar host, no additional web preferences or parent', host.active() && !w.opts.parent && !w.opts.webPreferences && !w.opts.skipTaskbar && w.opts.x===-1000);
  check('single page and local bar moved',w.contentView.children[0]===page && w.contentView.children[1]===bar && !owner.contentView.children.includes(page));
  check('device list restored in main',viewMgr.state().active==='devices' && s.devicesView.visible && s.desktopChromeState()===null);
  check('same session, no navigation, one visible bar',wc.session===original && !events.length && bar.visible && page.visible && page.rect.y===40 && page.rect.height===500);
  check('display state only',Object.keys(bar.webContents.messages.at(-1)[1]).sort().join(',')==='background,barId,detached,fullScreen,maximized,mode,state,title' && bar.webContents.messages.at(-1)[1].barId === 1 && bar.webContents.messages.at(-1)[1].background === false);
  check('relocated sender in live tree',ipcTrust.findHostWindow(bar.webContents,[owner,w])===w);
  w.bounds.width=1366;w.bounds.height=768;w.emit('resize');owner.bounds.width=801;s.layout();s.applyViewVisibility();
  check('resize scopes isolated',page.rect.width===1366&&page.rect.height===728&&s.devicesView.rect.width===801&&page.visible);
  command('max',wc); check('page cannot drive host',!w.isMaximized());
  command('max');check('maximize',w.isMaximized());command('max');check('unmaximize',!w.isMaximized());
  command('min');check('minimize',w.isMinimized());
  await s.openSession('fixture-other','other','files');
  check('new request restores existing without opening/rebinding', w.isFocused() && !w.isMinimized() && events.length===0 && s.openSessionSeq===2);
  function key(key,mods={},sender=wc){ let intercepted=false;sender.emit('before-input-event',{preventDefault(){intercepted=true;}},{type:'keyDown',key,...mods});return intercepted; }
  check('F11 only in dedicated host',key('F11')&&w.isFullScreen()&&!owner.isFullScreen());
  check('no auto-repeat bounce and modified Esc passes through',key('F11',{isAutoRepeat:true})&&!key('Escape',{shift:true})&&w.isFullScreen());
  check('exit on bar Esc only when full',key('Escape',{},bar.webContents)&&!w.isFullScreen()&&!key('Escape'));
  check('no shortcut hits main tab',key('F5')&&key('F9')&&key('F10')&&key('0',{control:true})&&!key('a'));
  owner.minimize(); w.focus(); command('dock');
  check('dock restores same page and focus, no reload',w.isDestroyed()&&!host.active()&&s.activeKey()==='session'&&owner.isFocused()&&!owner.isMinimized()&&page.visible&&!bar.visible&&page.rect.y===44&&wc.focuses>=2&&!events.length);
  check('bar action no-op after dock',!command('fullscreen')&&!w.isFullScreen()&&ipcTrust.findHostWindow(bar.webContents,[owner])===owner);
  for(let i=0;i<12;i++){pop();command('dock');}
  check('12 redocks leak no listeners or windows',registry.size()===2&&wc.listenerCount('destroyed')===0&&bar.webContents.eventNames().length===0&&hosts.slice(1).every(v=>v.dead));
  pop(); w.emit('closed');check('stale close ignored',host.active());
  hosts.at(-1).close();
  check('native close disconnects once and restores device focus',!host.active()&&events.join(',')==='stop,session-close'&&owner.isFocused()&&s.devicesView.webContents.focuses===1&&registry.size()===0);
  for(const [name,act] of Object.entries({
    gated:f=>f.s.gateDecision={}, external:f=>f.s.browsingExt=true, loggedOut:f=>f.viewMgr.noteLogout(),
    ownerUnfocused:f=>f.owner.minimize(), lock:f=>f.s.lockWin=f.owner, forcedUpdate:f=>f.s.forceWin=f.owner,
    quitting:f=>f.s.appQuitting=true, barLoading:f=>f.bar.webContents.busy=true, wrongBar:f=>f.bar.webContents.url='about:blank',
    files:f=>f.s.sessionCtx.mode='files', terminal:f=>f.s.sessionCtx.mode='terminal', focusMode:f=>f.s.desktopFocus={}
  })) {
    const f=fixture();act(f);f.pop();check('deny-'+name,!f.host.active()&&f.hosts.length===1&&!f.events.length);
  }
  for(const [name,act] of Object.entries({
    'bar disconnect':f=>f.handlers['qf-sessionbar-back']({sender:f.bar.webContents},'close',1),
    'unexpected close':f=>f.hosts[1].destroy(), 'bar process gone':f=>f.bar.webContents.emit('render-process-gone'),
    'page process gone':f=>f.page.webContents.emit('render-process-gone'),'bar navigation':f=>f.bar.webContents.emit('did-start-loading'),
    'gate':f=>f.s.showGate({allow:false},true), 'lock dialog':f=>f.s.openLockWindow(),
    'screen lock':f=>f.s.powerMonitor.emit('lock-screen'), 'close to tray':f=>f.owner.hide(),
    'before quit':f=>f.s.app.emit('before-quit'), 'manual logout':f=>f.s.handleManualLogout(),
    'credential rejected':f=>f.s.ticketResumeBeforeReconnect(),'forced logout':f=>f.s.handleForceLogoutSignal('G1'),
    'login switch':f=>{f.s.view.webContents.executeJavaScript=async()=>({state:'console',username:'B'});return f.s.processAuthPage();},
    'external cover':f=>{f.s.browsingExt=true;f.s.applyViewVisibility();},
    'partial dock failure':f=>{f.owner.contentView.failOn=f.bar;f.command('dock');}
  })) {
    const f=fixture();f.pop();await act(f); f.hosts[1].emit('closed');
    const expected = name === 'forced logout' ? 'stop,logout,console-navigated' :
      name === 'manual logout' ? 'stop,logout' : 'stop,session-close';
    check('end-'+name,!f.host.active() && f.hosts[1].dead && !f.s.sessionCtx && !f.s.sessionRelayOrigin &&
      !f.registry.has('session')&&!f.registry.has('sessionBar')&&!f.registry.has('desktopWindow') &&
      f.page.webContents.closed===1 && f.bar.webContents.closed===1 && f.events.join(',')===expected);
  }
  // P1-07: simulate closing the host, a clean application restart and changed monitors.
  const savedHost = fixture();
  let saves = 0;
  savedHost.s.saveSettings = () => { saves++; };
  const left = { x:-1536, y:-30, width:1536, height:864 };
  const primary = { x:0, y:0, width:1080, height:680 };
  const fit = areas => (width,height,point) => {
    const workArea = areas.find(a => point.x >= a.x && point.x < a.x+a.width &&
      point.y >= a.y && point.y < a.y+a.height) || primary;
    return {width:Math.min(width,workArea.width),height:Math.min(height,workArea.height),workArea};
  };
  savedHost.pop();
  const moved = savedHost.hosts[1];
  moved.normalBounds = {x:-1400,y:20,width:900,height:600,extra:'not persistent'};
  moved.bounds = left;
  moved.emit('resize'); moved.maximize(); moved.emit('move');
  check('geometry writes do not run on each motion', saves===0);
  savedHost.command('dock');
  const saved = savedHost.s.settings.desktopWindowBounds;
  check('dock saves the normal frame and maximized state once', saves===1 && saved &&
    saved.x===-1400 && saved.y===20 && saved.width===900 && saved.height===600 && saved.maximized===true);
  check('only local geometry, not device or session metadata, is retained',
    Object.keys(saved).sort().join(',')==='height,maximized,width,x,y' &&
    !('desktopWindowBounds' in require('../settings-store').splitLayers(savedHost.s.settings).account));
  savedHost.s.rememberDesktopWindow({...saved});
  check('identical geometry does not churn setting snapshots', saves===1);
  const launch = (bounds,areas,overrides={}) => {
    const f=fixture();
    f.s.settings.desktopWindowBounds=bounds;
    f.s.clampSizeToWorkArea=fit(areas);
    Object.assign(f.s,overrides); f.pop();
    return f;
  };
  const fresh=launch(JSON.parse(JSON.stringify(saved)),[primary,left]), restored=fresh.hosts[1];
  check('clean restart restores left monitor frame without reopening or navigating',
    restored.opts.x===-1400 && restored.opts.y===20 && restored.opts.width===900 && restored.opts.height===600 &&
    restored.isMaximized() && !restored.isFullScreen() && !fresh.events.length);
  const unplugged=launch(saved,[primary]).hosts[1];
  check('removed monitor falls back to centered owner, not an offscreen maximize',
    unplugged.opts.x===0 && unplugged.opts.y===0 && !unplugged.isMaximized() &&
    unplugged.opts.width===1080 && unplugged.opts.height===680);
  const smaller={x:0,y:0,width:570,height:370};
  const scaled=launch({x:-30,y:-50,width:970,height:720},[smaller]).hosts[1].opts;
  check('smaller DPI work area clamps size, minimum and position',
    scaled.x===0 && scaled.y===0 && scaled.width===570 && scaled.height===370 && scaled.minWidth===570 && scaled.minHeight===370);
  const clipped=launch({x:650,y:260,width:740,height:511},[primary]).hosts[1].opts;
  check('partially clipped saved geometry remains fully accessible',clipped.x===340&&clipped.y===169);
  for(const bad of [{...saved,x:Infinity},{...saved,width:0},{...saved,y:'2'},{...saved,width:1e20},null]) {
    const w=launch(bad,[primary,left]).hosts[1];
    check('invalid geometry falls back without throwing: '+JSON.stringify(bad),
      w.opts.x===0 && w.opts.y===0 && w.opts.width===1080 && !w.isMaximized());
  }
  for(const mode of ['PREVIEW','IS_TEST']) {
    const f=launch(saved,[primary,left],{[mode]:true});
    const w=f.hosts[1]; w.close();
    check(mode+' ignores and cannot replace remembered work area', w.opts.x===0 && f.s.settings.desktopWindowBounds===saved);
  }
  const full=launch(saved,[primary,left]);
  full.hosts[1].normalBounds={x:105,y:15,width:750,height:470};
  full.command('fullscreen'); full.hosts[1].close();
  check('native close from fullscreen persists only the normal frame',
    full.s.settings.desktopWindowBounds.width===750 && !full.s.settings.desktopWindowBounds.maximized &&
    !full.host.active() && full.registry.size()===0);
  const minimized=launch(saved,[primary,left]);
  minimized.hosts[1].normalBounds={x:5,y:8,width:760,height:460};
  minimized.hosts[1].bounds={x:-32000,y:-32000,width:0,height:0};
  minimized.command('min'); minimized.hosts[1].close();
  check('minimized frame never replaces the normal position',
    minimized.s.settings.desktopWindowBounds.x===5 && minimized.s.settings.desktopWindowBounds.y===8);
  const interrupted=launch(saved,[primary,left]);
  interrupted.s.saveSettings=()=>{throw new Error('fixture: unavailable settings');};
  interrupted.hosts[1].close();
  check('storage failure does not prevent closing the detached window',
    !interrupted.host.active() && interrupted.registry.size()===0 && interrupted.events.join(',')==='stop,session-close');
  const inactive=fixture();inactive.pop();inactive.hosts[1].minimize();inactive.hosts[1].close();
  check('background close does not steal focus', !inactive.owner.isFocused()&&!inactive.s.devicesView.webContents.focuses);
  check('module is included in release files',require('../package.json').build.files.includes('desktop-window.js'));
  const output={mode:'Node mock window and real UI lifecycle methods; no native Windows',total:cases.length,passed:cases.length,cases};
  if(process.env.QFTEST_OUT)fs.writeFileSync(process.env.QFTEST_OUT,JSON.stringify(output,null,2));
  console.log('PASS',cases.length);
}
run().catch(e=>{console.error(e);process.exitCode=1;});
