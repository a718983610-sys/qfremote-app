'use strict';
// Linux Electron smoke test for Windows shell lifecycle. All responses stay
// inside a temporary in-memory partition. No accounts, desktop or real network.
const {app,BaseWindow,WebContentsView,session,screen}=require('electron');
process.on('uncaughtException',err=>{console.error(err);app.exit(1);});
process.on('unhandledRejection',err=>{console.error(err);app.exit(1);});
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const viewsMod=require('../views');
const main=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
const modern=main.includes('const viewRegistry =');
function segment(a,b){
  const start=main.indexOf(a),end=main.indexOf(b,start+1);
  assert.ok(start>=0 && end>start,a);
  return main.slice(start,end);
}
const source=[
  segment('let rendererCrashRebuilds =','function createSplash()'),
  segment('let offlineDelay =','// ---------- 缩放'),
  segment('function createWindow()', '\n}')+'\n}',
  segment("app.on('window-all-closed',","\n});")+'\n});'
].join('\n');
const log=[],events=[],pages=[];
const noop=()=>{},later=async()=>{};
async function until(check,label){
  const limit=Date.now()+5500;
  while(Date.now()<limit){if(check())return;await delay(25);}
  throw Error(label+' '+JSON.stringify({log:log.slice(-10),events}));
}
app.whenReady().then(async()=>{
  const ses=session.fromPartition('recover-ephemeral');
  const origin='https://recover.invalid/';
  ses.protocol.handle('https',()=>new Response('<!doctype html><title>local fixture</title><main>Devices</main>',
    {headers:{'Content-Type':'text/html'}}));
  const registered=ses.cookies.listenerCount('changed');
  function surface(){
    const v=new WebContentsView({webPreferences:{session:ses,sandbox:true,contextIsolation:true}});
    const wc=v.webContents;
    wc.loadFile=()=>wc.loadURL('data:text/html,toolbar');
    pages.push(wc);
    return v;
  }
  const c={
    process,URL,path,__dirname:path.join(__dirname,'..'),screen,BaseWindow,WebContentsView:surface,
    Date,setTimeout,clearTimeout,setImmediate,clearInterval,setInterval,
    app:{on:(e,fn)=>app.on(e,fn),getVersion:()=>app.getVersion(),isReady:()=>true,
      exit:n=>events.push('exit-'+n),quit:()=>events.push('quit')},
    dialog:{showMessageBoxSync:()=>{events.push('dialog');return 0;},showErrorBox:()=>events.push('error')},
    session:{fromPartition:()=>ses},testPolicy:{consolePartition:()=>''},permissionPolicy:{installPermissionPolicy:noop},
    CONSOLE_URL:origin, ALLOWED_HOST:'recover.invalid', PREVIEW:'', CHAT_URL_PREFIX:origin+'chat', FRIENDS_URL:origin+'friends',
    FRIENDS_FALLBACK_URL:'',isTargetUrl:u=>u.startsWith(origin),
    viewRegistry:modern?require('../view-registry').createViewRegistry():null,
    viewMgr:viewsMod.createViewManager(),viewsMod,accountGeneration:1,activeConsoleUser:'fixture',accountLogout:null,
    mainShown:false,win:null,view:null,toolbarView:null,consoleSes:null,splash:null,splashBornAt:0,devicesLanded:false,
    desktopChromeActive:()=>false,desktopToolbarReady:false,offlineActive:false,failStreak:0,consoleLoaded:false,friendsFallbackTried:false,
    desktopWindow:{active:()=>false},socialViews:{},homeView:null,gateView:null,extBarView:null,devicesView:null,
    sessionView:null,sessionBarView:null,sessionCtx:null,openSessionSeq:0,sessionRelayOrigin:'',watchdog:null,
    probeTimer:null,heartbeatTimer:null,preloadTimer:null,appQuitting:false,suppressShowMain:false,gateDecision:null,
    browsingExt:false,extReturnGate:false,extReturnRecheck:false,safeMode:true,settings:{auth:{}},validBounds:()=>null,
    themeBg:()=>'#ffffff',windowBgColor:()=> '#ffffff',windowBackgroundMaterial:()=>undefined,contentBg:()=>'#ffffff',currentTheme:()=> 'light',
    bootLog:(tag,detail)=>log.push(tag.endsWith('.throw')?tag+': '+detail:tag),
    checkAdminStatus:noop,broadcastAdmin:noop,applyViewVisibility:noop,broadcastViewState:noop,createSplash:noop,
    watchThemeSelection:noop,scheduleCookieFlush:noop,attachShortcuts:noop,applyZoom:noop,persistBounds:noop,layout:noop,
    startupAuthFlow:later,startWatchdog:noop,startProbeLoop:noop,startPointsHeartbeat:noop,maybeChatUnlock:later,
    bumpStat:noop,clearAccountTheme:noop,stopDesktopWindow:noop,exitDesktopFocus:noop,broadcastFs:noop,
    stopSessionStatePoll:noop,gateForced:false,authProcessing:false,licenseCheckBusy:false,
    closeSession:()=>{events.push('released');c.sessionCtx=null;},
    processAuthPage:async()=>{
      c.viewMgr.noteLogin();
      if(!c.devicesLanded){
        c.devicesLanded=true;
        c.devicesView=new surface();
        c.win.contentView.addChildView(c.devicesView);
        c.viewRegistry?.register('devices',c.devicesView,{parent:c.win.contentView});
        c.viewMgr.markCreated('devices');c.viewMgr.switchTo('devices');
        await c.devicesView.webContents.loadURL('data:text/html,devices');
        c.viewMgr.markLoaded('devices');
      }
    }
  };
  vm.runInNewContext(source,c);
  try{
    assert.ok(c.createWindow(),JSON.stringify(log));
    const live=()=>c.win?.isVisible() && c.viewMgr.state().views.devices.loaded && c.devicesView && !c.devicesView.webContents.isDestroyed();
    await until(live,'initial window');
    const windows=[];
    for(let n=1;n<=2;n++){
      const prior=c.win,held=pages.slice(),wc=c.view.webContents;
      c.sessionCtx={nodeId:'fixture-node',mode:'desktop',name:'fixture'};
      wc.forcefullyCrashRenderer();
      await until(()=>c.win && c.win!==prior && live(),'visible recovery '+n);
      await until(()=>held.every(w=>w.isDestroyed()),'retired web contents '+n);
      assert.ok(prior.isDestroyed());
      assert.equal(c.viewMgr.state().active,'devices');
      assert.equal(events.filter(x=>x==='released').length,n);
      assert.equal(events.includes('quit'),false);
      assert.equal(ses.cookies.listenerCount('changed'),registered+1);
      windows.push({crash:n,visible:c.win.isVisible(),liveViews:pages.filter(w=>!w.isDestroyed()).length});
    }
    c.view.webContents.forcefullyCrashRenderer();
    await until(()=>events.includes('exit-1'),'bounded recovery');
    assert.equal(events.filter(x=>x==='dialog').length,1);
    assert.equal(events.includes('quit'),false);
    console.log(JSON.stringify({pass:true,windows,events}));
  } finally {if(c.win && !c.win.isDestroyed())c.win.destroy();}
}).then(()=>app.exit(0),e=>{console.error(e,log.slice(-8),events);app.exit(1);});
