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
