'use strict';
const {app,BrowserWindow,protocol,session,screen}=require('electron');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const assert=require('node:assert/strict'), {createHash}=require('node:crypto');
const hash=b=>createHash('sha256').update(b).digest('hex');
const tmp=process.env.QFR_RENDER_DIR, evidence={checks:[],frames:[]};
const receipt=path.join(tmp,'receipt.json');
const assetRoot=path.resolve(__dirname,'../../..');
assert.equal(process.versions.electron,'45.0.0');
assert.ok(tmp && path.dirname(tmp)===os.tmpdir() && path.basename(tmp).startsWith('qfr-render-'));
for(const [key,dir] of [['userData','profile'],['crashDumps','dump']]){
  const p=path.join(tmp,dir);fs.mkdirSync(p,{recursive:true});app.setPath(key,p);
}
app.disableHardwareAcceleration(); app.enableSandbox();
for(const flag of ['disable-background-networking','disable-component-update','disable-domain-reliability','disable-sync']) app.commandLine.appendSwitch(flag);
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
protocol.registerSchemesAsPrivileged([{scheme:'qfr-smoke',privileges:{standard:true,secure:true}}]);
const host='qfr-smoke://fixture', routes=new Map([
  ['/devices.html','text/html; charset=utf-8'], ['/force-update.html','text/html; charset=utf-8'],
  ['/shared.css','text/css; charset=utf-8'], ['/build/icon.png','image/png']
]);
const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const ready=ms=>new Promise(ok=>setTimeout(ok,ms));
let finish=false, violations=0, emptyIconRequests=0, win, pageErrors=[];
const failures=reason=>{
  if(finish)return;finish=true;
  fs.writeFileSync(receipt,JSON.stringify({...evidence,result:'fail',reason:String(reason).slice(0,500)}));
  app.exit(1);
};
process.on('uncaughtException',e=>failures(e.message));process.on('unhandledRejection',e=>failures(e.message));
const timer=setTimeout(()=>failures('Window/render timed out'),65000);
const evaluate=js=>win.webContents.executeJavaScript(js);
async function until(js){
  const until=Date.now()+6500;while(Date.now()<until){if(await evaluate(js))return;await ready(75);}throw Error('Condition did not become visible: '+js.slice(0,110));
}
async function geom(selector){
  const box=await evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)return null;e.scrollIntoView({block:"center",inline:"nearest"});const r=e.getBoundingClientRect();return {x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width),height:Math.floor(r.height)};})()');
  assert.ok(box && box.width>2 && box.height>2,'non-empty CSS rectangle: '+selector);return box;
}
async function input(selector){
  const b=await geom(selector),point={x:b.x+Math.floor(b.width/2),y:b.y+Math.floor(b.height/2)};
  assert.ok(await evaluate('document.elementFromPoint('+point.x+','+point.y+').closest('+JSON.stringify(selector)+') !== null'),'target is not covered: '+selector);
  win.webContents.sendInputEvent({type:'mouseMove',...point});
  for(const type of ['mouseDown','mouseUp'])win.webContents.sendInputEvent({type,button:'left',clickCount:1,...point});
}
async function frame(name,rect){
  await ready(200);const image=await win.webContents.capturePage(rect),size=image.getSize(),bytes=image.toBitmap();
  assert.ok(!image.isEmpty() && size.width>=8 && size.height>=8,'empty compositor result');
  const shades=new Set();for(let i=0;i<bytes.length;i+=4)shades.add(Math.floor((bytes[i]+bytes[i+1]+bytes[i+2])/12));
  assert.ok(shades.size>=8,'flat compositor result: '+name);
  const info={name,...size,tones:shades.size,pngSha256:hash(image.toPNG())};evidence.frames.push(info);return info;
}
async function navigate(page,theme){
  await win.loadURL(host+'/'+page+'?t='+theme);await until('document.readyState==="complete"');
  assert.ok(await evaluate('typeof require==="undefined" && typeof process==="undefined"'),'node integration unexpectedly available');
}
app.whenReady().then(async()=>{
  const guest=session.fromPartition('qfr-owner14-disposable');
  for(const s of [session.defaultSession,guest]){
    s.setPermissionCheckHandler(()=>false);s.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
    s.on('will-download',e=>{e.preventDefault();violations++;});
    s.webRequest.onBeforeRequest((d,cb)=>{
      const u=new URL(d.url);const allow=s===guest && d.method==='GET' && u.protocol==='qfr-smoke:' && u.host==='fixture' && (routes.has(u.pathname) || u.pathname==='/favicon.ico');
      if(!allow)violations++;cb({cancel:!allow});
    });
  }
  const served=new Set();guest.protocol.handle('qfr-smoke',req=>{
    const u=new URL(req.url);if(req.method!=='GET'||u.host!=='fixture')throw Error('Non-fixture request');
    if(u.pathname==='/favicon.ico'){emptyIconRequests++;return new Response(null,{status:204});} // Optional Chromium favicon probe; no file or network.
    assert.ok(routes.has(u.pathname),'Non-allowlisted resource');
    served.add(u.pathname);
    return new Response(fs.readFileSync(path.join(assetRoot,...u.pathname.slice(1).split('/'))),{
      headers:{'Content-Type':routes.get(u.pathname),'Content-Security-Policy':csp,'Cache-Control':'no-store'}
    });
  });
  const display=screen.getPrimaryDisplay();assert.ok(display.size.width>=640 && display.size.height>=480,'No usable display');
  evidence.os=process.platform;evidence.electron=process.versions.electron;evidence.chromium=process.versions.chrome;
  evidence.display={width:display.size.width,height:display.size.height,scale:display.scaleFactor};
  win=new BrowserWindow({show:false,width:Math.min(960,display.workAreaSize.width),height:Math.min(720,display.workAreaSize.height),autoHideMenuBar:true,
    webPreferences:{session:guest,preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false,devTools:false}});
  win.removeMenu();win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>{e.preventDefault();violations++;});
  win.webContents.on('will-attach-webview',e=>{e.preventDefault();violations++;});
  win.webContents.on('render-process-gone',(_e,detail)=>failures('Renderer lost: '+detail.reason));
  win.webContents.on('preload-error',(_e,_p,err)=>failures('Fixture preload: '+err.message));
  win.webContents.on('console-message',details=>{if(details.level==='error')pageErrors.push(details.message.slice(0,80));});
  await navigate('devices.html','light');win.show();win.focus();win.webContents.focus();
  assert.ok(win.isVisible());assert.ok(win.getNativeWindowHandle().some(byte=>byte!==0),'No native window handle');await until('!document.hidden && document.querySelectorAll(".row").length===2');
  evidence.focused=win.isFocused();evidence.checks.push('native-window-visible');
  const selector=id=>'.row[data-node-id="'+id+'"]';const online=selector('fixture-online'), offline=selector('fixture-offline');
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".row .st")].map(e=>e.textContent)'),['在线','离线']);
  await until('document.querySelector("#count").textContent.includes("在线 1 台")');
  await input(online);await until('document.querySelector("#dName").textContent==="Sample A"');
  const flags='["actConnect","actFiles","actTerminal"].map(i=>document.getElementById(i).disabled)';
  assert.deepEqual(await evaluate(flags),[false,false,false]);assert.ok(await evaluate('document.querySelector("#detail").classList.contains("show")'));await frame('online-panel');evidence.checks.push('native-input-online-panel');
  await evaluate('document.querySelector('+JSON.stringify(offline)+').focus()');
  assert.ok(await evaluate('document.activeElement.dataset.nodeId==="fixture-offline"'));
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
  await until('document.querySelector("#dName").textContent==="Sample B"');assert.deepEqual(await evaluate(flags),[true,true,true]);
  await frame('offline-panel');evidence.checks.push('keyboard-offline-panel');
  for(const theme of ['light','dark']){
    await navigate('force-update.html',theme);const icon='img[data-qfr-brand="standard-a"]';
    await until('document.querySelector("img").complete&&document.querySelector("img").naturalWidth===512');
    assert.equal(await evaluate('document.documentElement.dataset.theme||"light"'),theme);
    assert.equal(await evaluate('getComputedStyle(document.querySelector("img")).filter'),'none');
    await frame(theme+'-brand-crop',await geom(icon));evidence.checks.push(theme+'-real-image-composited');
  }
  await input('#forceBtn');await until('document.querySelector("#res").textContent==="Fixture: launch not confirmed"');
  assert.ok(await evaluate('!document.querySelector("#forceBtn").disabled&&getComputedStyle(document.querySelector("#releaseBtn")).display==="none"'));
  await frame('update-error-panel');evidence.checks.push('native-click-displays-fixture-error');
  assert.deepEqual([...served].sort(),[...routes.keys()].sort());assert.equal(violations,0,'An unapproved request/navigation/download was attempted');
  assert.deepEqual(pageErrors,[],'page logged an error');evidence.checks.push('only-four-local-resources');
  clearTimeout(timer);finish=true;
  fs.writeFileSync(receipt,JSON.stringify({...evidence,result:'pass',networkAttempts:violations,emptyLocalFaviconResponses:emptyIconRequests}));app.exit(0);
}).catch(e=>failures(e.message));
