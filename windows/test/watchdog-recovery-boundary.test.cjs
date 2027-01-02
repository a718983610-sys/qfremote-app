'use strict';
// No Electron, server, account or remote device. Exercise both actual renderer
// probes in a synthetic DOM and the real main-process controller on a fake clock.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require.resolve('../watchdog');
const { DETECT_JS, CLICK_JS } = require(path);

const deferred = () => { let done; const promise = new Promise(r => { done = r; }); return { promise, done }; };
function fixture() {
  let timer, current, enabled = true, state = 'disconnected';
  const events = [], before = deferred(), clicked = deferred();
  const mod = {exports:{}};
  vm.runInNewContext(fs.readFileSync(path, 'utf8'), {
    module:mod, require:createRequire(path), setTimeout(fn){ timer = fn; return 1; }, clearTimeout(){ timer = null; }
  });
  const wc = current = { id:1, url:'session-a', isDestroyed:()=>false, getURL(){ return this.url; },
    async executeJavaScript(s) {
      if (s === DETECT_JS) return state;
      assert.equal(s, CLICK_JS);
      events.push('click'); return clicked.promise;
    }};
  const guard = mod.exports.createWatchdog(() => current, {confirmScans:1,
    enabled:() => enabled, onBeforeReconnect:() => before.promise, onStatus:s => events.push(s),
    onAttempt:() => events.push('attempt'), onRecovered:() => events.push('recovered'),
    onReconnect:() => events.push('sent') });
  guard.start();
  return {wc, events, guard, before, clicked, tick:() => timer(), disable:()=>{enabled=false;},
    change:() => { current={...wc,id:2}; }, setState:s=>{state=s;}, healthy:()=>{ state='ok'; }};
}
const flush = () => new Promise(done => setImmediate(done));
for (const action of ['cancel','stop','disable','change','navigate','destroy']) {
  test('discard stale asynchronous status before action: '+action, async () => {
    const f = fixture(), tick = f.tick();
    await flush();
    assert.deepEqual(f.events,['reconnecting']);
    if (action === 'navigate') f.wc.url = 'session-b';
    else if (action === 'destroy') f.wc.isDestroyed=()=>true;
    else if (action in f) f[action]();
    else f.guard[action]();
    f.before.done({proceed:true}); f.clicked.done(true); await tick;
    assert.equal(f.events.includes('click'),false);
    assert.equal(f.events.includes('ok'),false);
    assert.equal(f.guard.getAttemptInfo().attempt,0);
    f.guard.stop();
  });
}
test('cancel after dispatch suppresses late click receipt and recovered toast', async () => {
  const f = fixture(), tick = f.tick();
  f.before.done({proceed:true}); await flush();
  assert.equal(f.events.includes('click'),true);
  f.guard.cancel(); f.clicked.done(true); await tick;
  assert.deepEqual(f.events,['reconnecting','click','reconnect-cancelled']);
  f.healthy(); await f.tick(); f.guard.stop();
  assert.equal(f.events.includes('recovered'),false);
});
test('only an explicit current desktop status can establish recovery, not an empty page', () => {
  const el = textContent => ({children:[],textContent,getBoundingClientRect:()=>({width:50,height:20})});
  const status=el('Connected'), button=el('Connect');
  const ctx={window:{getComputedStyle:()=>({})},document:{
    querySelector:q=>q==='#deskstatus'?status:null, querySelectorAll:q=>q.startsWith('div')?[status]:[]
  }};
  assert.notEqual(vm.runInNewContext(DETECT_JS,ctx),'ok');
  ctx.window.currentNode={_id:'node//A'}; ctx.window.desktop={State:3,nodeid:'node//A',m:{State:3}};
  assert.equal(vm.runInNewContext(DETECT_JS,ctx),'ok');
  ctx.window.desktop.nodeid='node//B'; assert.notEqual(vm.runInNewContext(DETECT_JS,ctx),'ok');
  status.textContent=''; assert.notEqual(vm.runInNewContext(DETECT_JS,ctx),'ok');
  let clicked=0; button.click=()=>{clicked++;};
  ctx.document.querySelectorAll=q=>q.startsWith('div')?[status]:[button];
  assert.equal(vm.runInNewContext(CLICK_JS,ctx),false);
  status.textContent='Disconnected'; button.disabled=true;
  assert.equal(vm.runInNewContext(CLICK_JS,ctx),false);
  button.disabled=false;
  assert.equal(vm.runInNewContext(CLICK_JS,ctx),true);
  assert.equal(clicked,1);
});

test('same tab login redirect terminates the current episode exactly once', async () => {
  const f = fixture();
  f.before.done({proceed:true}); f.clicked.done(true); await f.tick();
  f.wc.url = 'login'; f.setState('login'); await f.tick(); await f.tick();
  assert.equal(f.guard.getAttemptInfo().attempt,1);
  assert.equal(f.guard.getAttemptInfo().stopped,true);
  assert.equal(f.guard.isReconnecting(),false);
  assert.deepEqual(f.events,['reconnecting','click','sent','attempt','reconnect-stopped']);
  f.guard.stop();
});
test('same tab navigation does not renew the retry budget or bypass cooldown', async () => {
  const f = fixture();
  f.before.done({proceed:true}); f.clicked.done(true); await f.tick();
  f.wc.url = 'session-b'; await f.tick();
  assert.equal(f.guard.getAttemptInfo().attempt,1);
  assert.equal(f.events.filter(x=>x==='click').length,1);
  f.guard.stop();
});
for (const kind of ['navigate','change']) {
  test('no recovery receipt from another ' + kind + ' identity', async () => {
    const f = fixture();
    f.before.done({proceed:true}); f.clicked.done(true); await f.tick();
    if (kind === 'navigate') f.wc.url = 'session-b';
    else f.change();
    f.healthy(); await f.tick();
    assert.deepEqual(f.events,['reconnecting','click','sent','attempt']);
    f.guard.stop();
  });
}
test('login navigation while dispatch is pending consumes budget but not the stale receipt', async () => {
  const f = fixture(), tick = f.tick();
  f.before.done({proceed:true}); await flush();
  f.wc.url='login'; f.setState('login'); f.clicked.done(true); await tick;
  await f.tick();
  assert.equal(f.guard.getAttemptInfo().attempt,1);
  assert.deepEqual(f.events,['reconnecting','click','reconnect-stopped']);
  f.guard.stop();
});

// Run the actual probes returned by createWatchdog, with a separate VM for the page.
function boundFixture(opts = {}) {
  const tasks = new Map(), events = [], listeners = new Map();
  let serial=0, now=1000, clicks=0, enabled=true, target={nodeId:'A',url:'https://test.invalid/?node=A&viewmode=11'};
  const runtime={exports:{}};
  vm.runInNewContext(fs.readFileSync(path,'utf8'),{
    module:runtime,require:createRequire(path),URL,Date:{now:()=>now},
    setTimeout(fn,ms){tasks.set(++serial,{fn,ms});return serial;},
    clearTimeout(id){tasks.delete(id);}
  });
  const el=(textContent, extra={})=>Object.assign({
    textContent,children:[],getBoundingClientRect:()=>({width:40,height:20}),
    getAttribute:()=>null,closest(){return this;},click(){clicks++;}},extra);
  const desk=el('Disconnected'),connect=el('Connect'),buttons=[connect],pw=[];
  const page={
    URL,window:{getComputedStyle:()=>({}),currentNode:{_id:'node//A'},location:new URL(target.url),performance:{timeOrigin:100}},
    document:{querySelector:sel=>sel==='#deskstatus'?desk:sel.includes('password')?pw[0]:null,
      querySelectorAll:q=>q.includes('password')?pw:q.startsWith('div')?[desk]:buttons,
      addEventListener:(name,fn)=>listeners.set(name,fn)}
  };
  const wc={id:1,isDestroyed:()=>false,getURL:()=>page.window.location.href,
    executeJavaScript:async src=>vm.runInNewContext(src,page)};
  const guard=runtime.exports.createWatchdog(()=>wc,{
    target:()=>target,persistentNetwork:true,pollMs:600,confirmScans:2,backoffStartMs:1000,backoffMaxMs:15000,
    enabled:()=>enabled,onStatus:s=>events.push(s),onAttempt:x=>events.push(x),...opts
  });
  guard.start();
  async function tick(){
    assert.equal(tasks.size,1,'one pending timer');
    const [id,task]=tasks.entries().next().value;
    tasks.delete(id);now+=task.ms;
    await task.fn();
  }
  return {tick,guard,desk,pw,buttons,page,events,el,tasks,now:()=>now,clicks:()=>clicks,
    target:t=>{target=t;},enable:x=>{enabled=x;},
    press:(label,trusted=true)=>listeners.get('click')?.({isTrusted:trusted,target:el(label)})};
}
test('network outages stay recoverable beyond five attempts with bounded backoff and no false denominator',async()=>{
  const f=boundFixture();
  for(let k=0;k<1000;k++) await f.tick();
  assert.ok(f.clicks()>=35 && f.clicks()<55, 'bounded retries over ten virtual minutes: '+f.clicks());
  assert.equal(f.guard.getAttemptInfo().stopped,false);
  assert.equal(f.events.includes('reconnect-failed'),false);
  assert.ok(f.events.filter(v=>v.attempt).every(v=>!v.maxAttempts));
  f.guard.stop();
  assert.equal(f.tasks.size,0);
});
test('clear confirmation across account, page, or visibility changes',async()=>{
  const f=boundFixture();
  await f.tick();
  f.enable(false);await f.tick();
  f.enable(true);await f.tick();
  assert.equal(f.clicks(),0);
  f.target({nodeId:'A',url:f.page.window.location.href});
  await f.tick();
  assert.equal(f.clicks(),0);
  await f.tick();
  assert.equal(f.clicks(),1);
  f.guard.stop();
});
for (const reason of ['device','login','duplicate','manual','document','expired-view','aria-disabled']) {
  test('final click rejects changed '+reason+' after async ticket request',async()=>{
    const wait=deferred();
    const f=boundFixture({onBeforeReconnect:()=>wait.promise});
    await f.tick();
    const pending=f.tick();await flush();
    assert.ok(f.events.includes('reconnecting'));
    if(reason==='device') f.page.window.currentNode._id='node//B';
    if(reason==='login') f.pw.push(f.el('',{type:'password',getBoundingClientRect:()=>({width:0,height:0})}),f.el('',{type:'password'}));
    if(reason==='duplicate') f.buttons.push(f.el('Connect'));
    if(reason==='manual') f.press('断开连接');
    if(reason==='document') f.page.window.performance.timeOrigin++;
    if(reason==='expired-view') f.target({nodeId:'A',url:f.page.window.location.href});
    if(reason==='aria-disabled') f.buttons[0].getAttribute=k=>k==='aria-disabled'?'true':null;
    wait.done({proceed:true});await pending;
    assert.equal(f.clicks(),0);
    f.guard.stop();
  });
}
test('a trusted disconnect remains stopped until a trusted reconnect and a fresh confirmation',async()=>{
  const f=boundFixture();
  await f.tick();
  f.press('Disconnect');
  for(let i=0;i<10;i++)await f.tick();
  assert.equal(f.clicks(),0);
  f.press('Connect',false);await f.tick();await f.tick();assert.equal(f.clicks(),0);
  f.press('Connect');await f.tick();assert.equal(f.clicks(),0);
  await f.tick();await f.tick();
  assert.equal(f.clicks(),1);
  f.guard.stop();
});
test('toolbar cancellation remains stopped through a stale connected report, reset starts a fresh intent',async()=>{
  const f=boundFixture();
  await f.tick();f.guard.cancel();
  f.page.window.desktop={nodeid:'node//A',State:3,m:{State:3}};f.desk.textContent='Connected';
  await f.tick();await f.tick();
  f.desk.textContent='Disconnected';delete f.page.window.desktop;
  await f.tick();await f.tick();assert.equal(f.clicks(),0);
  f.guard.reset();await f.tick();await f.tick();assert.equal(f.clicks(),1);
  f.guard.stop();
});
test('a different deep link never gets a retry even if its page globals are stale',async()=>{
  const f=boundFixture();
  for (const url of ['https://test.invalid/?node=B&viewmode=11','https://test.invalid/?node=A&viewmode=12','https://other.invalid/?node=A&viewmode=11']){
    f.page.window.location=new URL(url);
    await f.tick();await f.tick();
  }
  assert.equal(f.clicks(),0);
  f.guard.stop();
});
