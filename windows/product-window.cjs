'use strict';
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {randomUUID} = require('node:crypto');
const {createTouch,watchRevocation} = require('./product-touch5.cjs');
const {createViewer} = require('./product-readonly.cjs');
const {createProductNativeClient} = require('./product-native-client.cjs');

const local = name => path.join(__dirname,name);
const url = name => pathToFileURL(local(name)).href;
const shell = 'product-desktop.html';
const safe = new Map([[url(shell),'mainFrame'],[url('product-desktop.css'),'stylesheet'],
  [url('shared.css'),'stylesheet'],[url('product-desktop.js'),'script'],[url('build/icon.png'),'image']]);
const unavailable = Object.freeze({state:'unavailable'});

async function mount({app,session,BrowserWindow,powerMonitor,clipboard,shell:desktopShell}, source, controlAuthority) {
  let win, viewer;
  try {
    await app.whenReady();
    const isolated=session.fromPartition('qfr-product-'+randomUUID(),{cache:false});
    isolated.setPermissionRequestHandler((_wc,_permission,done)=>done(false));
    isolated.setPermissionCheckHandler(()=>false);
    isolated.setDisplayMediaRequestHandler((_request,done)=>done(null));
    isolated.on('will-download',event=>event.preventDefault());
    // No renderer networking or remote documents. The signed-in port lives in
    // the main process only; loading a local page grants no account authority.
    isolated.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!(d.method==='GET' &&
      safe.has(d.url) && safe.get(d.url)===d.resourceType)}));
    win=new BrowserWindow({
      title:'QFRemote · 我的设备', icon:local('build/icon.png'), width:980,height:720,
      minWidth:420,minHeight:420,backgroundColor:'#ffffff',
      webPreferences:{session:isolated,preload:local('product-preload.js'),sandbox:true,contextIsolation:true,
        nodeIntegration:false,nodeIntegrationInSubFrames:false,webviewTag:false,webSecurity:true,
        allowRunningInsecureContent:false,devTools:false,navigateOnDragDrop:false,disableDialogs:true}
    });
    win.removeMenu();
    const wc=win.webContents;
    let destroyed=false, initial=true, hidden=false, locked=false, sleeping=false, resumable=false, epoch=0;
    const here = () => !destroyed && !win.isDestroyed() && !wc.isDestroyed() &&
      wc.getURL()===url(shell) && wc.mainFrame.url===url(shell);
    const active = () => here() && !sleeping && !locked && !hidden && win.isVisible() && !win.isMinimized();
    let touch=null,currentFrame=null,touchEpoch=0,touchWatch=null;
    const dropTouch=()=>{
      touchEpoch++;touch=null;currentFrame=null;
      const cancel=touchWatch;touchWatch=null;cancel?.();
    };
    const send = reason => {
      dropTouch();epoch++;
      try { if (here()) wc.send('qfr-product-clear',reason); } catch (_) {win.destroy();}
    };
    viewer=createViewer(source,reason=>{resumable=false;send(reason);});
    wc.ipc.handle('qfr-product-feedback', async(event,...args)=>{
      if(args.length || !active() || event.sender!==wc || event.senderFrame!==wc.mainFrame || !win.isFocused())return false;
      try{await desktopShell.openExternal('https://qfremote.top/#feedback');return true;}catch{return false;}
    });
    if(source?.login) {
      wc.ipc.handle('qfr-product-login',async(event,...args)=>{
        if(!active()||!win.isFocused()||event.sender!==wc||event.senderFrame!==wc.mainFrame||args.length!==3)return false;
        try{
          const result=await source.login(...args);
          if(!active()){source.logout();return false;}
          return result;
        }catch{return false;}
      });
      wc.ipc.handle('qfr-product-logout',(event)=>{
        if(active()&&event.sender===wc&&event.senderFrame===wc.mainFrame)source.logout();
      });
    }
    const forbid = e=>e.preventDefault();
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for (const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview']) wc.on(name,forbid);
    const quit = ()=>{ if (!win.isDestroyed()) win.destroy(); };
    wc.on('did-start-navigation',details=>{
      if (!initial || details.url!==url(shell) || details.isMainFrame!==true) { quit();return; }
      initial=false;
    });
    wc.on('did-navigate-in-page',quit);
    wc.on('render-process-gone',quit);
    wc.on('unresponsive',quit);
    const hold = ()=>{
      if (hidden) return;
      hidden=true;
      if(touchWatch){resumable=false;viewer.stop();}else resumable=viewer.hide();
      send('hidden');
    };
    const show = ()=>{
      if (!hidden || win.isMinimized() || !win.isVisible()) return;
      hidden=false;
      if (active()) send(resumable?'resume':'refresh');
    };
    const clear = ()=>{resumable=false;viewer.stop();send('unavailable');};
    win.on('blur',()=>{if(touchWatch)clear();else dropTouch();});
    win.on('hide',hold);win.on('minimize',hold);win.on('restore',show);win.on('show',show);
    const power={
      'lock-screen':()=>{locked=true;clear();},
      'unlock-screen':()=>{locked=false;clear();},
      suspend:()=>{sleeping=true;clear();},
      resume:()=>{sleeping=false;clear();},
    };
    for (const [name,fn] of Object.entries(power)) powerMonitor.on(name,fn);
    const channels = ['list','next','view','pull','stop','resume'];
    for (const kind of channels) {
      // Per-WebContents only, never registered against the legacy ipcMain.
      wc.ipc.handle('qfr-product-'+kind,async(event,...args)=>{
        try {
          if (!here() || event.sender!==wc || event.senderFrame!==wc.mainFrame) return unavailable;
          const needsKey=kind==='view'||kind==='pull';
          if (needsKey ? args.length!==1 || typeof args[0]!=='string' || !/^[a-f0-9]{32}$/.test(args[0]) :
              args.length!==0) return unavailable;
          if (kind==='stop') {dropTouch();epoch++;resumable=false;return viewer.stop();}
          if (!active() || (kind==='resume' && !resumable)) return unavailable;
          if (kind!=='pull')dropTouch();
          if (kind==='resume' || kind==='list') resumable=false;
          const requestEpoch=epoch, result=await viewer[kind](...args);
          if(requestEpoch!==epoch||!active()||event.senderFrame!==wc.mainFrame)return unavailable;
          if(result.state==='frame'){
            if(currentFrame!==result.id){dropTouch();currentFrame=result.id;}
            if(!touchWatch&&typeof controlAuthority?.resolve==='function'){
              const device=currentFrame, receiptEpoch=touchEpoch;
              const bound=controlAuthority.resolve(device);
              const allowed=()=>requestEpoch===epoch&&receiptEpoch===touchEpoch&&active()&&currentFrame===device;
              if(bound?.binding?.device===device){
                const watch=watchRevocation(bound,()=>{if(allowed())clear();});
                if(!allowed()){watch?.();return unavailable;}
                if(watch){touchWatch=watch;touch=createTouch(bound,device,()=>allowed()&&win.isFocused(),clipboard);}
              }
            }
          }else if(kind==='pull'||kind==='view'||kind==='resume')dropTouch();
          return result;
        } catch (_) {clear();return unavailable;}
      });
    }
    if(typeof controlAuthority?.resolve==='function')wc.ipc.handle('qfr-product-touch',async(event,action,payload)=>{
      if(!active()||event.sender!==wc||event.senderFrame!==wc.mainFrame||!win.isFocused()||!touch)return unavailable;
      try {
        if(action==='availability')return {state:'ready',actions:['tap','key','double','right','scroll','copy','paste'].filter(touch.available)};
        if(typeof action!=='string')return unavailable;
        return await touch.perform(action,payload);
      }catch{return unavailable;}
    });
    win.once('closed',()=>{
      destroyed=true; epoch++;dropTouch();
      viewer.dispose();
      for(const [name,fn] of Object.entries(power)) powerMonitor.off(name,fn);
      app.quit();
    });
    await win.loadFile(local(shell));
  } catch (_) {
    viewer?.dispose();
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(1); // never hand startup to the legacy engine on error
  }
}
function start(electron,windowsAuthority,controlAuthority) {
  // Only the trusted app composition can install an already authenticated
  // provider. The product app opens unavailable when there is none.
  if(windowsAuthority===undefined)return mount(electron,require('./product-login.cjs').createLogin(),controlAuthority);
  return mount(electron,createProductNativeClient(windowsAuthority),controlAuthority);
}
module.exports={start};
