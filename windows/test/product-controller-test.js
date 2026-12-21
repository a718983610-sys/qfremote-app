'use strict';
// All authorities and Electron windows in this test are synthetic. No socket or OS activity.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {EventEmitter} = require('node:events');
const {pathToFileURL} = require('node:url');
const dir = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
const legacy = 'qfr.legacy.mesh.v1', product = 'qfr.product-session.v1';
const origin = 'https://app.qfremote.top';
const shellURL = pathToFileURL(path.join(dir, 'product-desktop.html')).href;
const covered = ['product-window.cjs','product-native-client.cjs','product-readonly.cjs','product-desktop.html',
  'product-desktop.js','product-desktop.css','product-preload.js','shared.css','build/icon.png'];
function boot(mode, flavor='production') {
  const seen = [];
  const code = read('main.js').replace(/const PRODUCT_ENGINE = '[^']+';/,
    'const PRODUCT_ENGINE = '+JSON.stringify(mode)+';');
  function load(name) {
    seen.push(name);
    if (name==='electron') return {};
    if (name==='./build-flavor') return {BUILD_FLAVOR:flavor,TEST_CLIENT_SHA256:''};
    if (name==='./product-window.cjs') return {start: (e, source) => seen.push(source===null?'closed':'unexpected')};
    throw Error('legacy:'+name);
  }
  try { new Function('require', '__dirname', code)(load,dir); }
  catch(e) { seen.push(e.message); }
  return seen;
}
test('product boot diverts before any legacy module, default is legacy, TEST and unknown cannot drop into it',()=>{
  const pkg=JSON.parse(read('package.json'));
  assert.equal(pkg.main,'main.js');
  assert.match(read('main.js'),/const PRODUCT_ENGINE = 'qfr\.(legacy\.mesh|product-session)\.v1';/);
  assert.deepEqual(boot(product),['./build-flavor','./product-window.cjs','electron','closed']);
  assert.ok(boot(legacy).some(s=>s.startsWith('legacy:')));
  for (const trace of [boot('unknown'),boot(null),boot(product,'test'),boot(product,undefined+'')]) {
    assert.ok(!trace.some(s=>s.startsWith('legacy:')||s==='electron'||s==='closed'));
  }
  for (const file of covered) {
    assert.ok(pkg.build.files.includes(file),file);
    assert.ok(fs.statSync(path.join(dir,file)).size>0,file);
  }
});
const {SCHEMA,card,scope,frame,packet,jsonReply,page,mockClient}=require('./product-native-fixture.cjs');
const make=(...args)=>require('../product-readonly.cjs').createViewer(...args);
const id='dev-01';
const rootClient=(...args)=>require('../product-native-client.cjs').createProductNativeClient(...args);
test('closed when missing independent native login and unable to turn a web identity, enum or Promise into authority',async t=>{
  for(const source of [null,{},rootClient({user:'admin',verified:true}),mockClient({schema:product}),mockClient({channel:'web'}),
    mockClient({account_id:''}),mockClient({login_id:'x\n'}),mockClient({login_generation:-1}),mockClient({expiresAtMs:1}),
    {...mockClient(),current:()=>Promise.resolve(true)}]){
    const c=make(source,()=>{});t.after(()=>c.dispose());
    assert.deepEqual(await c.list(),{state:'unavailable'});
    assert.deepEqual(await c.view(id),{state:'unavailable'});
  }
});
test('only opaque selector can open matching device ID; preflight and fresh frame are bound to exact scope',async t=>{
  const a=mockClient(),c=make(a,()=>{});t.after(()=>c.dispose());
  const p=await c.list(), d=p.devices[1];
  assert.equal(p.state,'directory');assert.equal(d.id,'dev-02');assert.match(d.slot,/^[a-f0-9]{32}$/);
  for(const bad of [id,d.id,'--run','file:///x',{deviceId:d.id},'qfcore-controller.exe']){
    assert.deepEqual(await c.view(bad),{state:'unavailable'});
  }
  assert.equal(a.requests.length,1);
  a.media(q=>packet(q,[frame().subarray(0,6),frame().subarray(6),frame(2)]));
  const f=await c.view(d.slot);
  assert.deepEqual([f.state,f.id,...f.pixels],['frame','dev-02',201,123,62,255]);
  assert.deepEqual(a.requests.map(x=>[x.action,x.deviceId??null]),[
    ['directory',null],['revalidate','dev-02'],['view','dev-02'],['revalidate','dev-02']]);
  assert.ok(!/account_id|login_generation|authorization|access_revision|binding_revision|nonce|proof/i.test(JSON.stringify({p,f})));
  const n=await c.pull(f.turn);assert.equal(n.state,'frame');assert.notEqual(n.turn,f.turn);
  assert.deepEqual(await c.pull(f.turn),{state:'unavailable'});
  assert.deepEqual(await c.pull(n.turn),{state:'ended'});
  assert.deepEqual(await c.view(d.slot),{state:'unavailable'});
});
test('directory rejects wrong nonce and login, duplicate keys/rows, changed scope, extra keys and malformed content',async t=>{
  const devices=[card(id),card('dev-02')];
  const rep=(q,f,opts)=>packet(q,typeof f==='string'?f:JSON.stringify(f),opts);
  for(const bad of [
    q=>rep(q,{ok:true,connected:true}),
    q=>rep(q,JSON.stringify(page(q,devices)).replace('"ok":true','"ok":false,"ok":true')),
    q=>rep(q,{...page(q,devices),request_nonce:'0'.repeat(64)}),
    q=>rep(q,{...page(q,devices),schema:product}),
    q=>rep(q,{...page(q,devices),channel:'web'}),
    q=>rep(q,{...page(q,devices),login:{...page(q,devices).login,login_id:'another'}}),
    q=>rep(q,page(q,[card(id),card(id)])),
    q=>rep(q,page(q,[card(id,{url:'file:///x'})])),
    q=>rep(q,page(q,[card(id,{name:'<svg>'})])),
    q=>{const d=page(q,devices);d.devices[1].access_revision='4.17.8.29';return rep(q,d);},
    q=>rep(q,page(q,devices),{headers:{'cache-control':'public'}}),
    q=>rep(q,page(q,devices),{headers:{'content-encoding':'gzip'}}),
    q=>rep(q,page(q,devices),{headers:{'content-length':'1'}}),
    q=>rep(q,'x'.repeat(65537)),
  ]){
    const a=mockClient(),c=make(a,()=>{});t.after(()=>c.dispose());a.reply=bad;
    assert.deepEqual(await c.list(),{state:'unavailable'});
  }
});
test('current page, pagination, offline/busy, no worker and changing page revision fail closed',async t=>{
  const a=mockClient(), c=make(a,()=>{});t.after(()=>c.dispose());
  const first=Array.from({length:32},(_,i)=>card('dev-'+String(i).padStart(2,'0')));
  first[0].busy=true;first[1].online=false;let phase=0;
  a.reply=q=>{
    const d=q.after?page(q,[card('dev-32')]):page(q,first,first.at(-1).id,phase!==1);
    if(phase===2&&q.after)d.devices[0].access_revision='4.17.8.29';
    return packet(q,JSON.stringify(d));
  };
  const p=await c.list();assert.ok(p.more);
  for(const row of p.devices.slice(0,2))assert.deepEqual(await c.view(row.slot),{state:'unavailable'});
  const n=await c.next();assert.equal(n.devices[0].id,'dev-32');assert.equal(a.requests.at(-1).after,'dev-31');
  assert.deepEqual(await c.view(p.devices.at(-1).slot),{state:'unavailable'});
  phase=1;
  const closed=await c.list();assert.ok(closed.devices.every(d=>!d.available));
  assert.deepEqual(await c.view(closed.devices.at(-1).slot),{state:'unavailable'});
  phase=2;
  const old=await c.list();assert.ok(old.more);assert.deepEqual(await c.next(),{state:'unavailable'});
});
test('nonimage, zero sequence, dimensions, partial record and repeated sequence cannot become a frame',async t=>{
  for(const invalid of [
    q=>packet(q,JSON.stringify({ok:true,connected:true})),q=>packet(q,frame(0)),q=>packet(q,frame(1,961)),
    q=>packet(q,frame(1,1,541)),q=>packet(q,frame(1,0)),q=>packet(q,frame().subarray(0,23)),
    q=>packet(q,frame(),{headers:{'content-type':'application/json'}}),
    q=>packet(q,frame(),{headers:{'cross-origin-resource-policy':'cross-origin'}}),
  ]){
    const a=mockClient(),c=make(a,()=>{});t.after(()=>c.dispose());
    const p=await c.list();a.media(invalid);
    assert.deepEqual(await c.view(p.devices[0].slot),{state:'unavailable'});
  }
  const a=mockClient(),c=make(a,()=>{});t.after(()=>c.dispose());
  const p=await c.list();a.media(q=>packet(q,[frame(),frame()]));
  const f=await c.view(p.devices[0].slot);assert.equal(f.state,'frame');
  assert.deepEqual(await c.pull(f.turn),{state:'unavailable'});
});
test('binding or ACL revision changes both before and after the first frame suppress it',async t=>{
  for(const mode of ['preflight','first-raster','switch-id','switch-nonce']){
    const a=mockClient(),c=make(a,()=>{});t.after(()=>c.dispose());
    const {devices}=await c.list();let checks=0;
    a.reply=q=>{
      if(q.action!=='revalidate')return a.default(q);
      checks++;
      if(mode==='first-raster'&&checks===1)return a.default(q);
      const d=jsonReply(q,{device:scope(q.deviceId,q.lease.expiresAtMs,
        mode==='switch-id'?{id:'dev-02'}:mode==='preflight'?{binding_revision:13}:{access_revision:'4.17.9.23'})});
      if(mode==='switch-nonce')d.request_nonce='0'.repeat(64);
      return packet(q,JSON.stringify(d));
    };
    assert.deepEqual(await c.view(devices[0].slot),{state:'unavailable'});
    assert.equal(a.requests.some(q=>q.action==='view'),mode==='first-raster');
  }
});
test('stopping or switching account discards stale responses even from an uncooperative port',async t=>{
  for(const op of ['change','stop','dispose']){
    const a=mockClient(), events=[],c=make(a,e=>events.push(e));t.after(()=>c.dispose());
    const {devices}=await c.list();
    let finish,entered;const ready=new Promise(resolve=>{entered=resolve;});
    a.media(q=>new Promise(resolve=>{finish=()=>resolve(packet(q,frame()));entered();}));
    const pending=c.view(devices[0].slot);
    await ready;
    if(op==='change')a.change({login_generation:2});else c[op]();
    assert.ok(a.requests.at(-1).signal.aborted);
    assert.deepEqual(await pending,{state:'unavailable'});finish();
    if(op==='change')assert.ok(events.includes('unavailable'));
    assert.deepEqual(await c.view(devices[0].slot),{state:'unavailable'});
  }
});
test('hide/show only after painted pixels and on same fresh scope; stop, relogin or changed ACL cannot resume',async t=>{
  for(const mode of ['normal','prepaint','stop','relogin','change-scope']){
    const a=mockClient(),c=make(a,()=>{});t.after(()=>c.dispose());
    const p=await c.list();a.media(q=>packet(q,frame(),{hold:true}));
    const f=await c.view(p.devices[0].slot);assert.equal(f.state,'frame');
    const wait=mode==='prepaint'?null:c.pull(f.turn);
    assert.equal(c.hide(),mode!=='prepaint');
    if(wait)await wait;
    if(mode==='stop')c.stop();
    if(mode==='relogin')a.change({login_generation:2});
    if(mode==='change-scope')a.reply=q=>q.action==='revalidate'?
      packet(q,JSON.stringify(jsonReply(q,{device:scope(q.deviceId,q.lease.expiresAtMs,{access_revision:'4.18.8.23'})}))):a.default(q);
    const seen=a.requests.length, r=await c.resume();
    if(mode==='normal'){
      assert.equal(r.state,'frame');assert.notEqual(r.turn,f.turn);
      assert.deepEqual(a.requests.slice(seen).map(q=>[q.action,q.deviceId]),[
        ['revalidate','dev-01'],['view','dev-01'],['revalidate','dev-01']]);
    }else assert.equal(r.state,'unavailable');
    assert.deepEqual(await c.resume(),{state:'unavailable'});
  }
});
function fakeApp(){
  const powerMonitor=new EventEmitter(), app=new EventEmitter(), store=new EventEmitter(), e={app,powerMonitor};
  app.whenReady=()=>Promise.resolve();app.quit=()=>{e.quit=true;};
  app.exit=()=>{e.exit=true;};
  store.webRequest={onBeforeRequest(h){store.guard=h;}};
  store.setPermissionRequestHandler=fn=>store.permit=fn;
  store.setPermissionCheckHandler=fn=>store.check=fn;
  store.setDisplayMediaRequestHandler=fn=>store.capture=fn;
  e.session={fromPartition(name,options){e.partition=name;e.storage=options;return store;}};
  e.store=store;
  e.BrowserWindow=class extends EventEmitter{
    constructor(options){
      super();this.options=options;e.win=this;
      const handlers=new Map(), wc=this.webContents=new EventEmitter();
      wc.ipc={handle:(name,fn)=>handlers.set(name,fn),removeHandler:n=>handlers.delete(n)};
      wc.setWindowOpenHandler=fn=>wc.popup=fn;
      wc.isDestroyed=()=>!!this.gone;wc.getURL=()=>wc.mainFrame.url;
      wc.mainFrame={url:shellURL};
      wc.send=(channel,signal)=>{e.events.push([channel,signal]);};
      e.events=[];
      e.handlers=handlers;
      e.call=(name,...args)=>handlers.get('qfr-product-'+name)({sender:wc,senderFrame:wc.mainFrame},...args);
    }
    removeMenu(){}
    isDestroyed(){return !!this.gone;}
    isMinimized(){return !!this.mini;}
    isVisible(){return !this.mini;}
    destroy(){this.gone=true;this.emit('closed');}
    async loadFile(filename){this.loaded=filename;this.webContents.emit('did-start-navigation',{url:shellURL,isMainFrame:true});}
  };
  return e;
}
const start=(...args)=>require('../product-window.cjs').start(...args);
// Test-only access to the window's trusted mount, no product export.
const winFile=path.join(dir,'product-window.cjs');
const mount=new Function('require','module','__dirname',read('product-window.cjs')+'\n return mount;')(
  require('node:module').createRequire(winFile),{exports:{}},dir);
test('actual product BrowserWindow has a transient partition, locked local resources, no external navigation or subframe commands',async t=>{
  const e=fakeApp(), a=mockClient();
  await mount(e,a);
  const win=e.win,wc=win.webContents,store=e.store, prefs=win.options.webPreferences;
  t.after(()=>win.destroy());
  assert.equal(win.loaded,path.join(dir,'product-desktop.html'));
  assert.equal(prefs.preload,path.join(dir,'product-preload.js'));
  for (const k of ['webSecurity','sandbox','contextIsolation'])assert.equal(prefs[k],true);
  for (const k of ['nodeIntegration','webviewTag','devTools'])assert.equal(prefs[k],false);
  assert.ok(!e.partition.startsWith('persist:'));assert.equal(e.storage.cache,false);
  assert.equal(store.check(),false);store.permit(null,'media',x=>assert.equal(x,false));
  assert.deepEqual(wc.popup({url:origin}),{action:'deny'});
  let prevented=0;
  for(const key of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview'])
    wc.emit(key,{preventDefault(){prevented++;}});
  assert.equal(prevented,4);
  for(const [url,allowed] of [[shellURL,true],[shellURL+'?name=x',false],[origin,false],['file:///other',false]]) {
    store.guard({url,method:'GET',resourceType:'mainFrame'},data=>assert.equal(data.cancel,!allowed));
  }
  const list=e.handlers.get('qfr-product-list');
  for(const event of [{sender:wc,senderFrame:{url:shellURL}},{sender:{},senderFrame:wc.mainFrame}])
    assert.equal((await list(event)).state,'unavailable');
  assert.equal((await e.call('list','https://invalid')).state,'unavailable');
  assert.equal(a.requests.length,0);
  const p=await e.call('list');
  assert.equal(p.state,'directory');
  assert.equal((await e.call('view',p.devices[0].slot,'extraArg')).state,'unavailable');
  assert.equal(a.requests.length,1);
  wc.mainFrame.url+='?other=1';assert.equal((await e.call('list')).state,'unavailable');wc.mainFrame.url=shellURL;
  assert.equal(a.requests.length,1);
  e.powerMonitor.emit('lock-screen');assert.equal((await e.call('list')).state,'unavailable');
  e.powerMonitor.emit('unlock-screen');assert.equal((await e.call('view',p.devices[0].slot)).state,'unavailable');
  wc.emit('render-process-gone');assert.equal(win.gone,true);
  assert.equal(e.powerMonitor.listenerCount('suspend'),0);
});
test('no adapter in the real launch path stays unavailable; no general IPC, request or auth methods',async t=>{
  const e=fakeApp();await start(e,null);
  t.after(()=>e.win.destroy());
  const calls=Array.from(e.handlers.keys()).sort();
  assert.deepEqual(calls,['installed-version','list','next','pull','resume','stop','view'].map(x=>'qfr-product-'+x));
  assert.deepEqual(await e.call('list'),{state:'directory-not-configured'});
  for (const name of ['next','resume'])assert.equal((await e.call(name)).state,'unavailable');
  assert.equal((await e.call('list','unexpected argument')).state,'unavailable');
  assert.equal((await e.call('view','0'.repeat(32))).state,'unavailable');
  let exports;const seen=[];
  new Function('require',read('product-preload.js'))(name=>{
    assert.equal(name,'electron');
    return {contextBridge:{exposeInMainWorld(n,o){assert.equal(n,'qfrProduct');exports=o;}},ipcRenderer:{invoke(...args){seen.push(args);return Promise.reject(Error('unavailable'));}}};
  });
  assert.deepEqual(Object.keys(exports).sort(),['installedVersion','list','next','onReset','pull','resume','stop','touch','view']);
  assert.equal((await exports.touch('arbitrary')).state,'unavailable');
  assert.equal(seen.length,0);
  assert.equal((await exports.touch('availability')).state,'unavailable');
  assert.deepEqual(seen,[['qfr-product-touch','availability',{}]]);
});
test('installed version uses Electron app metadata through the dedicated read-only preload method',async t=>{
  const e=fakeApp();
  e.app.getVersion=()=> '3.8.1-preview.2';
  await start(e,null);
  t.after(()=>e.win.destroy());
  let exports;
  const seen=[];
  new Function('require',read('product-preload.js'))(()=>({
    contextBridge:{exposeInMainWorld(_name,methods){exports=methods;}},
    ipcRenderer:{invoke(name,...args){
      seen.push([name,...args]);
      return Promise.resolve(e.call('installed-version',...args));
    }},
  }));
  assert.equal(await exports.installedVersion(),'3.8.1-preview.2');
  assert.deepEqual(seen,[['qfr-product-installed-version']]);
  e.app.getVersion=()=>null;
  assert.equal(await exports.installedVersion(),null);
  assert.equal(e.exit,undefined);
});
test('minimize clears active canvas and interrupt, resume only on restore; later screen lock drops scoped selection',async t=>{
  const e=fakeApp(), a=mockClient();await mount(e,a);
  t.after(()=>e.win.destroy());
  const p=await e.call('list');
  a.media(q=>packet(q,frame(),{hold:true}));
  const f=await e.call('view',p.devices[0].slot);
  const pull=e.call('pull',f.turn);
  e.win.mini=true;e.win.emit('minimize');e.win.emit('hide');
  assert.equal((await pull).state,'unavailable');
  assert.deepEqual(e.events.at(-1),['qfr-product-clear','hidden']);
  assert.equal((await e.call('resume')).state,'unavailable');
  assert.equal(a.requests.length,4);
  a.media(q=>packet(q,frame()));
  e.win.mini=false;e.win.emit('restore');e.win.emit('show');
  assert.deepEqual(e.events.at(-1),['qfr-product-clear','resume']);
  assert.equal((await e.call('resume')).state,'frame');
  e.powerMonitor.emit('lock-screen');e.powerMonitor.emit('unlock-screen');
  assert.equal((await e.call('resume')).state,'unavailable');assert.equal(a.requests.length,7);
});
test('background candidate cannot outlive the original monotonic view window on a rolled wall clock',async t=>{
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const a=mockClient(),c=make(a,()=>{});t.after(()=>c.dispose());
  const p=await c.list();a.media(q=>packet(q,frame(),{hold:true}));
  const f=await c.view(p.devices[0].slot);
  const reading=c.pull(f.turn);
  assert.equal(c.hide(),true);
  await reading;
  const before=a.requests.length;
  clock=25000;
  assert.deepEqual(await c.resume(),{state:'unavailable'});
  assert.equal(a.requests.length,before);
});
test('trusted host revocation clears this product window and drops an in-flight focus response',async t=>{
  const e=fakeApp(), source=mockClient();
  e.BrowserWindow.prototype.isFocused=()=>true;
  let notice, finish, enter;
  const started=new Promise(resolve=>{enter=resolve});
  const op='12345678-1234-1234-1234-123456789abc';
  const binding={account:'fixture',device:null,session:'control-session',revision:'r1'};
  const authority={resolve(device){
    binding.device=device;
    return {binding,port:{
      permits:scope=>scope==='input',
      watchRevocation:(b,received)=>{notice=received;return ()=>{};},
      begin:()=>op,
      finish:()=>{enter();return new Promise(resolve=>{finish=()=>resolve({...binding,id:op,action:'tap',state:'applied',openKeyboard:true});});}
    }};
  }};
  await mount(e,source,authority);t.after(()=>e.win.destroy());
  const directory=await e.call('list');
  source.media(q=>packet(q,frame(),{hold:true}));
  const first=await e.call('view',directory.devices[0].slot);assert.equal(first.state,'frame');
  const pending=e.call('touch','tap',{x:.1,y:.2});await started;
  notice({...binding,session:'other'});assert.equal(e.events.some(x=>x[0]==='qfr-product-clear'),false);
  notice({...binding});assert.deepEqual(e.events.at(-1),['qfr-product-clear','unavailable']);
  finish();assert.equal((await pending).state,'unavailable');
  assert.equal((await e.call('pull',first.turn)).state,'unavailable');
  assert.equal((await e.call('resume')).state,'unavailable');
});

for (const scenario of ['valid copy', 'revoked before copy receipt', 'blur and refocus before copy receipt', 'revoked before local paste read']) {
  test('synthetic clipboard lifecycle: '+scenario,{timeout:4000},async t=>{
    const e=fakeApp(), source=mockClient();
    let focused=true, notice, binding, reached, release;
    const entered=new Promise(resolve=>{reached=resolve;});
    const writes=[];
    let reads=0, finishes=0;
    e.BrowserWindow.prototype.isFocused=()=>focused;
    e.clipboard={readText(){reads++;return 'local fixture';},writeText(text){writes.push(text);}};
    const paste=scenario==='revoked before local paste read';
    const action=paste?'paste':'copy';
    const id='471e5ce8-c7b7-4111-9a52-3ea12718dc9b';
    const authority={resolve(device){
      binding={account:'fixture',device,session:'clipboard-fixture',revision:'rev-1'};
      return {binding,port:{
        permits:permission=>permission===(paste?'clipboard:write-host':'clipboard:read-host'),
        watchRevocation:(_scope,cb)=>{notice=cb;return ()=>{};},
        begin:()=>paste?new Promise(resolve=>{release=()=>resolve(id);reached();}):id,
        finish:(kind,op)=>{finishes++;return new Promise(resolve=>{
          release=()=>resolve({...binding,id:op,action:kind,state:'applied',text:'host fixture'});
          reached();
        });}
      }};
    }};
    await mount(e,source,authority);t.after(()=>e.win.destroy());
    const directory=await e.call('list');
    source.media(q=>packet(q,frame(),{hold:true}));
    assert.equal((await e.call('view',directory.devices[0].slot)).state,'frame');
    const pending=e.call('touch',action,{});
    await entered;
    assert.deepEqual(writes,[]);
    assert.equal(reads,0);
    if(scenario.startsWith('revoked'))notice({...binding});
    if(scenario.startsWith('blur')){
      focused=false;e.win.emit('blur');focused=true;e.win.emit('focus');
    }
    if(scenario!=='valid copy'){
      assert.deepEqual(e.events.at(-1),['qfr-product-clear','unavailable']);
    }
    release();
    assert.equal((await pending).state,scenario==='valid copy'?'applied':'unavailable');
    assert.deepEqual(writes,scenario==='valid copy'?['host fixture']:[]);
    assert.equal(reads,0);
    assert.equal(finishes,paste?0:1);
  });
}
