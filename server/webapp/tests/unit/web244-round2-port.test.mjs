// WEB244 round2 (5cdb7ec) RC/WR 移植回归：行为项走 loadApp 沙箱，其余静态标记。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApp } from './load-app.mjs';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const app = fs.readFileSync(path.join(dir, assets['app.js']), 'utf8');
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');
const css = fs.readFileSync(path.join(dir, assets['app.css']), 'utf8');
const index = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');

test('RC13: lock and mute cannot trust frame globals or stored client preferences', () => {
  const ctx = loadApp();
  ctx.run(`Sess.frame={ contentWindow:{ get QFCap(){throw Error('untrusted')} } };`);
  assert.doesNotMatch(app, /\bQFCap\b|\bqfSessCaps\b/);
  const markup = ctx.run("sessionMarkup('fixture', 'desktop')");
  for (const key of ['lock', 'mute', 'bell', 'lang', 'reg', 'apps', 'events']) {
    assert.ok(markup.includes('data-cap="' + key + '" disabled'));
    assert.ok(markup.includes('id="qfCap-' + key + '" class="sv-opt__s" role="status">当前客户端未接入'));
  }
});

test('RC01 ready message bound to connecting attempt', () => {
  const ctx = loadApp();
  ctx.document.querySelector = () => ({});
  ctx.run(`Sess.active=true; Sess.state='connecting'; Sess.stage='iframe-load'; Sess.webappReady=false;
    Sess.frame={contentWindow:{}}; window.__stages=[]; setStage=(v,s)=>{window.__stages.push(s); Sess.stage=s;};`);
  ctx.run(`onWebappReadyMessage({data:{type:'qf-remote-webapp-ready'},source:{},origin:location.origin})`);
  assert.equal(ctx.run('Sess.webappReady'), false);
  ctx.run(`onWebappReadyMessage({data:{type:'qf-remote-webapp-ready'},source:Sess.frame.contentWindow,origin:location.origin})`);
  assert.equal(ctx.run('Sess.webappReady'), true);
  assert.deepEqual([...ctx.__stages], ['peer-connecting']);
});

test('RC02/RC04 sentinel restart leaves one poller, single handle', async () => {
  const ctx = loadApp();
  ctx.document.querySelector = () => ({});
  ctx.run(`Sess.active=true; Sess.state='connecting'; Sess.stage='iframe-load'; Sess.gen=1; Sess.t0=performance.now();
    Sess.frame={contentWindow:{location:{href:'https://example.test/?qfm=frame&node=n1'}},contentDocument:null};
    Sess.name='dev'; Sess.nodeid='n1'; probeFrame=()=>'binding'; refreshStageClock=()=>{}; injectFrameGuard=()=>{};
    startSentinel({}); window.__h1=Sess.sentinelTimer; startSentinel({});`);
  assert.notEqual(ctx.run('Sess.sentinelTimer'), ctx.run('window.__h1'));
  assert.equal(ctx.run('Sess.timers.length'), 0);
  ctx.run('stopSentinel()');
  assert.equal(ctx.run('Sess.sentinelTimer'), null);
});

test('RC03/RC05 sessDelay drops stale attempt and terminal failures stop polling', async () => {
  const ctx = loadApp();
  ctx.run(`Sess.active=true; Sess.gen=1; Sess.attemptGen=1; Sess.timers=[]; window.__ran=0;
    sessDelay(()=>{window.__ran++;}, 1); Sess.attemptGen++;`);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctx.run('window.__ran'), 0);
  assert.match(app, /sessAttempt\('failed'\); stopSentinel\(\)/);
});

test('retired mask retry shows only the retired-session notice on its current view', () => {
  const ctx = loadApp();
  ctx.run(`window.__maskNotices=[];
    Views.session = view => window.__maskNotices.push(view.id);
    S.route={name:'devices'};
    retryFromMask({id:'unrelated',isConnected:true});
    S.route={name:'session'};
    retryFromMask({id:'detached',isConnected:false});
    retryFromMask({id:'visible-session',isConnected:true});
  `);
  assert.deepEqual([...ctx.__maskNotices], ['visible-session']);
  assert.doesNotMatch(app, /function (resolveDeviceId|checkPresence|driveConnect)\(/);
});

test('RC07/RC08 morph confirm unique + cancel restore wiring', () => {
  assert.match(app, /if \(Sess\.morphAwaitConfirm\) return; \/\/ RC08/);
  assert.match(app, /function morphRestorePrev\(view\)/);
  assert.match(app, /morphRestorePrev\(view\); \}\); \/\/ RC07/);
  assert.match(ui, /function confirmModal\(title, text, okLabel, onOk, onCancel\)/);
});

test('RC06/RC09/RC10/RC11/RC12/RC14/RC15 markers', () => {
  assert.match(app, /Sess\.clickT0 \|\| Sess\.t0/);
  assert.match(app, /now - \(Sess\.lastProgressAt \|\| Sess\.t0\) > 8000/);
  assert.match(app, /画面确认中/);
  assert.match(app, /fsImmersive/);
  assert.match(app, /applyMorphChrome\(view, focusOnce\)/);
  assert.match(app, /field\._qfComposing/);
  assert.match(app, /mySendGen !== Sess\.sendGen/);
  assert.match(app, /已提交发送，等待手机打开远程桌面/);
  assert.match(app, /RC15：全局 modal/);
  assert.match(app, /Sess\.sheetTrigger/);
});

test('WR02/WR03/WR05/WR06/WR07/WR08/WR09 markers', () => {
  assert.match(ui, /WR02 本次实例引用/);
  assert.match(app, /inst\.mask\.addEventListener\('click', \(\) => inst\.close\(\)\)/);
  assert.match(ui, /WR03 关闭前保存焦点归属/);
  assert.match(ui, /failures >= 2/);
  assert.match(ui, /t\('service.scope'\)/);
  assert.doesNotMatch(index, /fetch\('\/health'/);
  assert.match(app, /forumBoard = 'announcements'/);
  assert.match(app, /data-devheadstate/);
  // The visible directory is now rendered by QFCore, not the old device panel.
  assert.match(app, /refresh\.id = 'qfProductRefresh';/);
  assert.match(app, /start\('directory', null, refresh\)/);
  assert.doesNotMatch(app, /id="devRefresh"/);
  assert.match(app, /状态未知，请刷新后重试/);
  assert.match(app, /WR08 旧选择失效/);
  assert.match(app, /暂无可用板块/);
  assert.match(app, /data-reply-to/);
  assert.match(app, /parentId = replyTarget\?\.id/);
  assert.match(app, /const submitted = parentId \? \{ body, parentId \} : \{ body \}/);
  assert.match(app, /data-del-post/);
  assert.match(css, /\.acctmenu\{display:none;position:absolute;max-height:calc\(100dvh - 84px\)/);
});
