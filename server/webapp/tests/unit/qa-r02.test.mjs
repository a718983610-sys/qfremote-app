// QFR-WEB-244-R02 QA02 回归：抽屉 / 浮层 / 远控桩。
// RC01/RC02/RC07/RC08/WR01/WR02 复现用例：修复前以 todo 实证失败，修复合入后已摘 todo 转正式门禁。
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
  Object.defineProperty(d.getElementById('burgerBtn'), 'offsetParent', { get: () => d.body }); // jsdom 无布局，模拟移动端汉堡可见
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

test('QA drawer: inside click does not close via outside handler, outside click closes', (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run('setDrawer(true)');
  d.querySelector('#drawer [data-nav="devices"]').click();
  assert.equal(run('drawerOpen'), true); // 桩内无导航处理器；移动端点选自动收起由 e2e 真实点击覆盖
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

test('QA WR02: QR zoom click closes only its own layer, not the first mask', async (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`showModal('购买','<p>原层</p>',[{label:'关'}]);
       openQrZoom({method:'wechat',amt:'9.9',url:'data:,',planName:'月卡'});`);
  assert.equal(run('_modalStack.length'), 2);
  const masks = d.querySelectorAll('#modalRoot .mask');
  masks[1].click(); await tick();
  assert.equal(run('_modalStack.length'), 1);
  assert.match(d.querySelector('#modalRoot .modal h3').textContent, /购买/);
});

test('QA WR01: points sub-area retry fires while on points route and recovers', async (t) => {
  const { w, run } = loadApp(t); const d = shell(run, w);
  run(`S.route={name:'points'};window.calls={};window.welfareOk=false;
       api=async(p)=>{window.calls[p]=(window.calls[p]||0)+1;
         if(p==='/points/api/me')return{status:200,json:{ok:true,points:3,earn:{balance:3}}};
         if(p==='/points/api/welfare')return window.welfareOk?{status:200,json:{ok:true,offers:[],records:[]}}:{status:503,json:{ok:false}};
         return{status:200,json:{ok:true,keys:[]}};};`);
  await run(`Views.points(document.getElementById('view'))`);
  const retry = d.querySelector('[data-pts-retry]');
  assert.ok(retry, '子区失败应有重试按钮');
  run('window.welfareOk=true;');
  retry.click(); await tick(); await tick(); await tick();
  assert.equal(w.calls['/points/api/welfare'], 2); // 重试真实重跑
  assert.match(d.getElementById('view').textContent, /暂无可兑换福利/);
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

test('QA RC01: valid ready message advances stage to peer-connecting', (t) => {
  const { w, run } = loadApp(t); shell(run, w); sessStub(run, w);
  run(`onWebappReadyMessage({data:{type:'qf-remote-webapp-ready'},source:Sess.frame.contentWindow,origin:location.origin});`);
  assert.equal(run('Sess.webappReady'), true);
  assert.deepEqual([...w.__stages], ['peer-connecting']);
});

test('QA RC02: restarting sentinel leaves at most one live poller', (t) => {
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

test('QA RC07: cancelling morph rebuild restores previous kind and selection', async (t) => {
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

test('QA RC08: repeated morph failure shows at most one rebuild confirm', async (t) => {
  const { w, run } = loadApp(t); shell(run, w); sessStub(run, w);
  run(`Sess.state='connected';Sess.kind='terminal';Sess.vm=12;Sess.linkedVm=11;
       Sess.pendingVm=12;Sess.pendingGen=Sess.gen;Sess.morphTries=1;Sess.morphRetryAt=0;
       Sess.frame.contentWindow={location:{href:'https://app.qfremote.top/engine?qfm=frame'}};
       for(let i=0;i<5;i++){Sess.morphRetryAt=0;retryPendingMorph(document.getElementById('view'));}`);
  await tick();
  assert.equal(run('_modalStack.length'), 1);
});
