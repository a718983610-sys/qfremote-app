// QFR-WEB-244-R02 QA02 回归：抽屉 / 浮层 / 远控桩。
// 已知未修缺陷（RC01/RC02/RC07/RC08/WR01/WR02）以 todo 形式保留可执行复现：
// 修复线合入后去掉 todo 标记即转为正式门禁；当前失败即缺陷仍在的证据，不冒认 PASS。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, tick } from './load-app.mjs';

function shell(run, w) {
  run(`document.getElementById('shellRoot').hidden=false;
       document.getElementById('drawer').innerHTML='<button data-nav="home">首页</button><button data-nav="devices">设备</button>';
       document.getElementById('acctMenu').innerHTML='<button role="menuitem">我的</button>';
       S.route={name:'home'};`);
  return w.document;
}
const esc = (w) => w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

/* ---------- 抽屉 D01–D07 / E13 ---------- */

test('QA drawer: open/close syncs aria, inert, scrim, body scroll-lock and burger label', (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run('setDrawer(true)');
  assert.equal(run('drawerOpen'), true);
  assert.equal(d.getElementById('drawer').classList.contains('open'), true);
  assert.equal(d.getElementById('drawer').getAttribute('aria-hidden'), 'false');
  assert.equal(d.getElementById('drawerScrim').classList.contains('on'), true);
  assert.equal(d.body.classList.contains('drawer-open'), true);
  assert.equal(d.getElementById('burgerBtn').getAttribute('aria-expanded'), 'true');
  assert.equal(d.activeElement.dataset.nav, 'home'); // D05 焦点交接进抽屉
  run('setDrawer(false)');
  assert.equal(run('drawerOpen'), false);
  assert.equal(d.getElementById('drawer').getAttribute('aria-hidden'), 'true');
  assert.equal(d.body.classList.contains('drawer-open'), false);
  assert.equal(d.getElementById('burgerBtn').getAttribute('aria-expanded'), 'false');
  assert.equal(d.activeElement.id, 'burgerBtn'); // 关闭恢复触发器焦点
});

test('QA drawer: desktop breakpoint refuses to open (D03)', (t) => {
  const { w, run } = loadApp(t, { matchMedia: (q) => ({ matches: q.includes('761'), addEventListener() {}, addListener() {} }) });
  shell(run, w); run('setDrawer(true)');
  assert.equal(run('drawerOpen'), false);
});

test('QA drawer: menu item click keeps drawer open, outside click closes (historical spec)', (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run('setDrawer(true)');
  d.querySelector('#drawer [data-nav="devices"]').click();
  assert.equal(run('drawerOpen'), true); // 点项不自动收起
  d.getElementById('view').click();
  assert.equal(run('drawerOpen'), false); // 点正文外侧收起
});

test('QA drawer: resetNavOverlays closes drawer and account menu (D02)', (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`setDrawer(true);document.getElementById('acctMenu').classList.add('open');
       document.getElementById('acctChip').setAttribute('aria-expanded','true');resetNavOverlays();`);
  assert.equal(run('drawerOpen'), false);
  assert.equal(d.getElementById('acctMenu').classList.contains('open'), false);
  assert.equal(d.getElementById('acctChip').getAttribute('aria-expanded'), 'false');
});

/* ---------- 浮层 M01–M03 / WR02 / E13 ---------- */

test('QA modal: dialog semantics, focus enters, close restores trigger', (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  d.getElementById('burgerBtn').focus();
  run(`showModal('标题','<p>正文</p>',[{label:'知道了',primary:true}])`);
  const box = d.querySelector('#modalRoot .modal');
  assert.equal(box.getAttribute('role'), 'dialog');
  assert.equal(box.getAttribute('aria-modal'), 'true');
  assert.equal(box.getAttribute('aria-labelledby'), box.querySelector('h3').id);
  assert.equal(d.querySelector('#modalRoot').contains(d.activeElement), true);
  run('closeModal()');
  assert.equal(d.querySelectorAll('#modalRoot .mask').length, 0);
  assert.equal(d.activeElement.id, 'burgerBtn');
});

test('QA modal: nested layers close one at a time, Escape only closes top (M03)', (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`setDrawer(true);
       document.getElementById('acctMenu').classList.add('open');
       showModal('一层','<p>a</p>',[{label:'关'}]);
       showModal('二层','<p>b</p>',[{label:'关'}]);`);
  assert.equal(run('_modalStack.length'), 2);
  esc(w); assert.equal(run('_modalStack.length'), 1);
  assert.equal(d.getElementById('acctMenu').classList.contains('open'), true);
  esc(w); assert.equal(run('_modalStack.length'), 0);
  esc(w); assert.equal(d.getElementById('acctMenu').classList.contains('open'), false);
  assert.equal(run('drawerOpen'), true);
  esc(w); assert.equal(run('drawerOpen'), false);
});

test('QA modal: async callback returning false or throwing keeps layer for retry (M02)', async (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`window.n=0;showModal('确认','<p>x</p>',[{label:'执行',primary:true,onClick:async()=>{window.n++;return window.n<2?false:true;}}]);`);
  d.querySelector('#modalRoot .mops .btn').click(); await tick(); await tick();
  assert.equal(run('_modalStack.length'), 1); // 返回 false 保留
  d.querySelector('#modalRoot .mops .btn').click(); await tick(); await tick();
  assert.equal(run('_modalStack.length'), 0);
  run(`showModal('确认','<p>x</p>',[{label:'执行',primary:true,onClick:async()=>{throw Error('boom');}}]);`);
  d.querySelector('#modalRoot .mops .btn').click(); await tick(); await tick();
  assert.equal(run('_modalStack.length'), 1); // 抛错保留
});

test('QA modal: callback synchronously opening next layer is not cleared by own close (M02)', async (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`showModal('一层','<p>a</p>',[{label:'下一步',primary:true,onClick:()=>{showModal('二层','<p>b</p>',[{label:'关'}]);}}]);`);
  d.querySelector('#modalRoot .mops .btn').click(); await tick(); await tick();
  assert.equal(run('_modalStack.length'), 1);
  assert.match(d.querySelector('#modalRoot .modal h3').textContent, /二层/);
});

test('QA modal: Tab trap wraps inside top layer (M01)', (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`showModal('表单','<input id="qaIn">',[{label:'取消'},{label:'确定',primary:true}]);`);
  const btns = d.querySelectorAll('#modalRoot .mops .btn');
  btns[1].focus();
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  // jsdom offsetParent 恒 null 时焦点陷阱以 activeElement 兜底；至少焦点不得逃到背景
  assert.equal(d.querySelector('#modalRoot').contains(d.activeElement), true);
});

test('QA WR02: QR zoom click closes only its own layer, not the first mask', { todo: 'WR02 未修：openQrZoom 取 root.querySelector(.mask) 首层' }, async (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`showModal('购买','<p>原层</p>',[{label:'关'}]);
       openQrZoom({method:'wechat',amt:'9.9',url:'data:,',planName:'月卡'});`);
  assert.equal(run('_modalStack.length'), 2);
  const masks = d.querySelectorAll('#modalRoot .mask');
  masks[1].click(); await tick();
  assert.equal(run('_modalStack.length'), 1);
  assert.match(d.querySelector('#modalRoot .modal h3').textContent, /购买/);
});

test('QA WR01: points sub-area retry fires while on points route', { todo: 'WR01 未修：S.route 为对象却与字符串比较' }, async (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  // 复现 B04 重试接线：S.route={name:'points'} 时点击重试应重跑 Views.points
  run(`S.route={name:'points'};window.retried=0;Views.points=async()=>{window.retried++;};
       document.getElementById('view').innerHTML='<div id="ptsBox"><button data-pts-retry>重新加载</button></div>';
       const box=document.getElementById('ptsBox'), view=document.getElementById('view');
       box.querySelectorAll('[data-pts-retry]').forEach(b=>{b.onclick=()=>{if(S.route==='points')Views.points(view);};});`);
  d.querySelector('[data-pts-retry]').click(); await tick();
  assert.equal(w.retried, 1);
});

/* ---------- 远控桩 RC01/RC02/RC07/RC08 / QA03 ---------- */

function sessStub(run, w) {
  w.__timers = [];
  run(`Sess.active=true;Sess.state='connecting';Sess.stage='webapp-ready';Sess.webappReady=false;
       Sess.gen=1;Sess.name='dev';Sess.nodeid='n1';Sess.timers=[];Sess.guardN=0;
       Sess.frame={contentWindow:{location:{href:'https://app.qfremote.top/engine?qfm=frame&node=n1'}},contentDocument:null};
       window.__stages=[];setStage=(v,s)=>{window.__stages.push(s);Sess.stage=s;};
       injectFrameGuard=()=>{};refreshStageClock=()=>{};driveConnect=()=>false;
       probeFrame=()=>'binding';setConnected=()=>{};showSessionMask=()=>{};`);
}

test('QA remote stub: ready message from wrong source/origin/type is ignored', (t) => {
  const { w, run } = loadApp(t); shell(run, w); sessStub(run, w);
  run(`onWebappReadyMessage({data:{type:'other'},source:Sess.frame.contentWindow,origin:location.origin});
       onWebappReadyMessage({data:{type:'qf-remote-webapp-ready'},source:{},origin:location.origin});
       onWebappReadyMessage({data:{type:'qf-remote-webapp-ready'},source:Sess.frame.contentWindow,origin:'https://evil.example'});`);
  assert.equal(run('Sess.webappReady'), false);
  assert.deepEqual([...w.__stages], []);
});

test('QA RC01: valid ready message advances stage to peer-connecting', { todo: 'RC01 未修：onWebappReadyMessage 引用未定义 myGen' }, (t) => {
  const { w, run } = loadApp(t); shell(run, w); sessStub(run, w);
  run(`onWebappReadyMessage({data:{type:'qf-remote-webapp-ready'},source:Sess.frame.contentWindow,origin:location.origin});`);
  assert.equal(run('Sess.webappReady'), true);
  assert.deepEqual([...w.__stages], ['peer-connecting']);
});

test('QA RC02: restarting sentinel leaves at most one live poller', { todo: 'RC02 未修：startSentinel 代次未接入 tick' }, (t) => {
  const timers = [];
  const { w, run } = loadApp(t, { setTimeout: (fn) => { timers.push(fn); return timers.length; } });
  shell(run, w); sessStub(run, w);
  const view = w.document.getElementById('view');
  run('startSentinel(document.getElementById("view"))');
  const firstTick = timers[timers.length - 1];
  run('startSentinel(document.getElementById("view"))'); // 重试重建
  const before = timers.length;
  firstTick(); // 旧轮询回调：应自停、不再排下一轮
  assert.equal(timers.length, before);
  void view;
});

test('QA RC07: cancelling morph rebuild restores previous kind and selection', { todo: 'RC07 未修：setMorph 先改状态、取消不回滚' }, async (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w); sessStub(run, w);
  run(`Sess.state='connected';Sess.kind='desktop';Sess.vm=11;Sess.linkedVm=11;Sess.morphTries=1;
       Sess.root=document.createElement('div');
       Sess.root.innerHTML='<button class="sv-seg__btn" data-morph="desktop" aria-selected="true"></button><button class="sv-seg__btn" data-morph="terminal" aria-selected="false"></button>';
       Sess.frame.contentWindow={location:{href:'https://app.qfremote.top/engine?qfm=frame'}}; // 无 go()，切换失败
       applyMorphChrome=()=>{};syncSessionFrameGeometry=()=>{};
       setMorph(document.getElementById('view'),'terminal');`);
  // 第二次失败弹重建确认，点取消
  const cancel = [...d.querySelectorAll('#modalRoot .mops .btn')].find((b) => b.textContent === '取消');
  assert.ok(cancel, '应弹出重建确认');
  cancel.click(); await tick(); await tick();
  assert.equal(run('Sess.kind'), 'desktop');
  assert.equal(run('Sess.vm'), 11);
  assert.equal(run(`Sess.root.querySelector('[data-morph="desktop"]').getAttribute('aria-selected')`), 'true');
});

test('QA RC08: repeated morph failure shows at most one rebuild confirm', { todo: 'RC08 未修：retryPendingMorph 不清 pendingVm/无等待确认态' }, async (t) => {
  const { w, run } = loadApp(t); shell(run, w); sessStub(run, w);
  run(`Sess.state='connected';Sess.kind='terminal';Sess.vm=12;Sess.linkedVm=11;
       Sess.pendingVm=12;Sess.pendingGen=Sess.gen;Sess.morphTries=1;Sess.morphRetryAt=0;
       Sess.frame.contentWindow={location:{href:'https://app.qfremote.top/engine?qfm=frame'}};
       for(let i=0;i<5;i++){Sess.morphRetryAt=0;retryPendingMorph(document.getElementById('view'));}`);
  await tick();
  assert.equal(run('_modalStack.length'), 1);
});
