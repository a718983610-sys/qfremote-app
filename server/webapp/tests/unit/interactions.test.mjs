// WEB244-IX-20261212：导航数据隔离和浮层交互回归。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, tick, deferred } from './load-app.mjs';

const json = (x) => JSON.parse(JSON.stringify(x));
function visit(run, key) {
  run("history.pushState({}, '', '#" + key + "'); _acceptRouteVisit('" + key + "'); _renderedKey='" + key + "'");
}

test('history entries distinguish a repeat visit from Back and retain the forward branch', (t) => {
  const { run } = loadApp(t);
  visit(run, 'home'); visit(run, 'devices'); const deviceState = run('history.state');
  visit(run, 'profile'); visit(run, 'devices');
  assert.equal(run('_visits.length'), 4);
  assert.equal(run('_visitIndex'), 3);
  run('history.replaceState(' + JSON.stringify(deviceState) + ", '', '#devices'); _acceptRouteVisit('devices')");
  assert.equal(run('_visitIndex'), 1);
  assert.equal(run('_visitDirection'), 'back');
  assert.equal(run('_visits.length'), 4);
  visit(run, 'files');
  assert.deepEqual(json(run('_visits.map(v=>v.key)')), ['home','devices','files']);
});

test('history snapshots retain filters and tabs but exclude passwords, payment choices and body', (t) => {
  const { run } = loadApp(t); visit(run, 'devices');
  run('document.getElementById("view").innerHTML=' + JSON.stringify('<input id="searchBox" value="alpha"><input id="password" type="password" value="secret"><select id="payMethod"><option value="alipay">Alipay</option></select><select id="deviceFilter"><option value="mine">Mine</option></select><textarea id="body">draft</textarea><div class="tabs"><button class="on" data-tab="mine">Mine</button></div>') + '; _saveRouteState()');
  assert.deepEqual(json(run('_activeVisit.state.fields')), {searchBox:'alpha',deviceFilter:'mine'});
  assert.deepEqual(json(run('_activeVisit.state.tabs')), ['mine']);
  assert.equal(JSON.stringify(run('_activeVisit.state')).includes('secret'), false);
  assert.equal(JSON.stringify(run('_activeVisit.state')).includes('draft'), false);
});

test('identity reset discards visits, focus snapshots and recovery state', (t) => {
  const { run } = loadApp(t); visit(run, 'home'); visit(run, 'device/old');
  run('_saveRouteState(); _historyRecovery={delta:1}; _allowedVisit=2; resetRouteVisits()');
  assert.equal(run('_visits.length'),0); assert.equal(run('_routeState.size'),0);
  assert.equal(run('_activeVisit'),null); assert.equal(run('_historyRecovery'),null);
  assert.equal(run('_allowedVisit'),null);
});

test('route URLs encode opaque parameters and only ordinary left click is intercepted', (t) => {
  const { run } = loadApp(t);
  assert.equal(run("routeHref('device','PC / A#B')"),'#device/PC%20%2F%20A%23B');
  assert.equal(run("routeHref('unknown')"),'#home');
  assert.equal(run('plainRouteClick({button:0})'),true);
  for (const event of [{button:1},{ctrlKey:true},{metaKey:true},{shiftKey:true},{altKey:true},{defaultPrevented:true}]) assert.equal(run('plainRouteClick('+JSON.stringify(event)+')'),false);
});

test('row destinations expose native links while form actions remain buttons', (t) => {
  const { w, run } = loadApp(t);
  const box=w.document.createElement('div');
  box.innerHTML=run("rowHtml('cart','购买','说明','purchase') + rowHtml('lock','改密码','说明')");
  assert.equal(box.children[0].tagName,'A'); assert.equal(box.children[0].getAttribute('href'),'#purchase');
  assert.equal(box.children[1].tagName,'BUTTON');
});

test('leave guard prioritizes active transfer, preserves chat drafts and detects unsent form text', (t) => {
  const { run } = loadApp(t);
  run('document.getElementById("view").innerHTML=\'<textarea id="chInput">chat draft</textarea>\'');
  assert.equal(run('routeLeaveReason()'),'');
  run('document.getElementById("view").innerHTML=\'<textarea id="feedback">unsent</textarea>\'');
  assert.match(run('routeLeaveReason()'),/未提交/);
  run('QF_FILE_TASKS=1'); assert.match(run('routeLeaveReason()'),/文件仍在传输/);
});

test('a pending leave prompt cannot be duplicated and can be reopened after cancellation', (t) => {
  const { w, run } = loadApp(t);
  run('_confirmRouteLeave(()=>{}); _confirmRouteLeave(()=>{})');
  assert.equal(w.document.querySelectorAll('#modalRoot .mask').length,1);
  w.document.querySelector('#modalRoot .mops button').click();
  assert.equal(run('_leavePrompt'),null);
  run('_confirmRouteLeave(()=>{})'); assert.equal(w.document.querySelectorAll('#modalRoot .mask').length,1);
});

test('nested modals isolate background and restore original inert state', (t) => {
  const { w, run } = loadApp(t); const d=w.document;
  d.getElementById('authRoot').setAttribute('inert','');
  run("showModal('A','<p>A</p>'); showModal('B','<p>B</p>')");
  assert.equal(d.getElementById('shellRoot').hasAttribute('inert'),true);
  assert.equal(d.querySelectorAll('#modalRoot .mask')[0].hasAttribute('inert'),true);
  assert.equal(d.querySelectorAll('#modalRoot .mask')[1].hasAttribute('inert'),false);
  run('closeModal()'); assert.equal(d.querySelector('#modalRoot .mask').hasAttribute('inert'),false);
  run('closeModal()'); assert.equal(d.getElementById('shellRoot').hasAttribute('inert'),false);
  assert.equal(d.getElementById('authRoot').hasAttribute('inert'),true);
});

test('busy modal blocks Escape and close until async completion', async (t) => {
  const done=deferred(); const { w, run }=loadApp(t,{ixPending:done.promise});
  run("showModal('提交','<input value=\"kept\">',[{label:'提交',onClick:()=>window.ixPending}])");
  w.document.querySelector('#modalRoot .mops button').click();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(w.document.querySelectorAll('#modalRoot .mask').length,1);
  assert.equal(w.document.querySelector('.modal-close').disabled,true);
  done.resolve(); await tick(); assert.equal(w.document.querySelectorAll('#modalRoot .mask').length,0);
});

test('failed modal action keeps form data with inline error and retry enabled', async (t) => {
  const { w, run }=loadApp(t);
  run("showModal('提交','<input value=\"kept\">',[{label:'提交',onClick:()=>Promise.reject(Error('offline'))}])");
  w.document.querySelector('#modalRoot .mops button').click(); await tick();
  assert.equal(w.document.querySelector('#modalRoot input').value,'kept');
  assert.equal(w.document.querySelector('.modal-feedback').hidden,false);
  assert.equal(w.document.querySelector('#modalRoot .mops button').disabled,false);
});


test('Back closes the top modal, then respects the active session sheet chain', (t) => {
  const { w, run }=loadApp(t);visit(run,'home');visit(run,'devices');
  run("showModal('A','<p>A</p>');showModal('B','<p>B</p>');routeBack()");
  assert.equal(run('_modalStack.length'),1);run('routeBack()');assert.equal(run('_modalStack.length'),0);
  run('Sess.active=true;Sess.root=document.createElement("div");Sess._anySheetOpen=()=>true;Sess._closeAllSheets=()=>window.ixSheetClosed=true;routeBack()');
  assert.equal(w.ixSheetClosed,true);assert.equal(run('_visitIndex'),1);
});

test('clearing an edited input still needs leave confirmation even if its value is empty', (t) => {
  const { run }=loadApp(t);
  run('document.getElementById("view").innerHTML=\'<input id="pfNick" data-dirty="1" value="">\'');
  assert.match(run('routeLeaveReason()'),/未提交/);
});
