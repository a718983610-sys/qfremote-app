import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const app = fs.readFileSync(path.join(dir, assets['app.js']), 'utf8');
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');
const runtime = fs.readFileSync(path.join(dir, assets['qf-runtime.js']), 'utf8');
const schema = fs.readFileSync(path.join(dir, assets['qf-schema.js']), 'utf8');
const appCss = fs.readFileSync(path.join(dir, assets['app.css']), 'utf8');
const sessionCss = fs.readFileSync(path.join(dir, assets['session.css']), 'utf8');

test('d7432ba UX-KA toast merge count + reduced motion helper', () => {
  assert.match(ui, /function uxReducedMotion\(\)/);
  assert.match(ui, /function uxScrollBehavior\(\)/);
  assert.match(ui, /dataset\.count/);
  assert.match(ui, /（×/);
});
test('d7432ba UX-KA modal focus fallback + classified netFail/apiErrText', () => {
  assert.match(ui, /#sidebar \[data-nav\]\.on/);
  assert.match(ui, /function netFail\(container, retryFn, r\)/);
  assert.match(runtime, /function errKind\(r\)/);
  assert.match(runtime, /ERR_RECOVERY/);
  assert.match(app, /ERR_RECOVERY\[errKind\(r\)\]/);
  assert.match(ui, /bindRetry\(container, retryFn\)/);
  assert.match(ui, /function bindRetry\(container, fn\).*\$\('\[data-retry\]', container\)/);
  assert.match(app, /netFail\(box, \(\) => Views\.orders\(view\), r\)/);
});
test('d7432ba UX-KA route registry, parent highlight, title, back-state', () => {
  assert.match(schema, /const QF_ROUTES = \{/);
  assert.match(schema, /function routeNavName\(name\)/);
  assert.match(ui, /const a = routeNavName\(S\.route\.name\)/);
  assert.match(app, /const _navStack = \[\]/);
  assert.match(app, /function _restoreRouteState\(key\)/);
  assert.match(app, /applyRouteTitle\(S\.route\.name\)/);
  assert.match(app, /opts && opts\.force/);
});
test('d7432ba UX-28~31 stage steps, confirm semantics, exit to list, fs pressed', () => {
  assert.match(schema, /const STAGE_ORDER = \[/);
  assert.match(schema, /'iframe-load': '正在加载控制台页面…'/);
  assert.match(app, /第 ' \+ \(si \+ 1\)/);
  assert.match(app, /仍在等待，点左上角返回可取消连接/);
  assert.match(app, /const syncConfirmText = \(\) =>/);
  assert.match(app, /id="qfCfCancel">继续会话（不返回）/);
  assert.match(app, /function exitSession\(toList\)/);
  assert.match(app, /exitSession\(true\)/);
  assert.match(app, /function syncFsBtn\(view\)/);
  assert.match(app, /aria-pressed/);
  assert.match(app, /画面确认中/);
  assert.match(app, /连接质量未知/);
});
test('refresh the current signed directory once, preserving the original device when resuming', () => {
  const view=app.slice(app.indexOf('function renderProductDirectory'),app.indexOf('function applyLockDevices'));
  assert.match(view, /refresh\.id = 'qfProductRefresh'/);
  assert.match(view, /refresh\.addEventListener\('click',[\s\S]{0,90}active\?\.kind === 'directory'\)return/);
  assert.match(view, /start\('directory', heldResume\.after, refresh, true\)/);
  assert.match(view, /start\('directory', null, refresh\)/);
  assert.match(view, /devices\.get\(id\)\?\.online!==true/);
  // C 线通道询问：用户点连接先经 QFChannelAsk 决策（Pro 询问/普通快照直连），
  // 再以选定通道 startView；模块缺失时快照直连不阻断。
  assert.match(view, /ask\.connect\(d\.name,go\)/);
  assert.match(view, /startView\(d\.id,null,check,channel\)/);
  assert.match(view, /startView\(d\.id,null,check,'snapshot'\)/);
});
test('d7432ba file task beforeunload + progress pct + terminal note + unknown sent status', () => {
  assert.match(app, /function fileTaskBegin\(\)/);
  assert.match(app, /beforeunload/);
  assert.match(app, /发送中…（请勿关闭页面）/);
  assert.match(app, /下载中… ' \+ pc \+ '%'/);
  assert.match(app, /终态文案保留/);
  assert.match(app, /stText\[f\.status\] \|\| '状态未知'/);
});
test('d7432ba UX-46/47 chat draft on leave/stop/fail (3.0 IndexedDB chSaveDraft)', () => {
  assert.match(app, /UX-46 离开会话即存草稿/);
  assert.match(app, /UX-47 切路由离开即存草稿/);
  assert.match(app, /内容已保留在输入框，可直接重发/);
});
test('d7432ba UX-49/50/51 forum scroll, post scroll, drafts', () => {
  assert.match(app, /const forumScrollByBoard = \{\}/);
  assert.match(app, /qf-forum-draft/);
  assert.match(app, /qf-post-scroll:/);
  assert.match(app, /qf-forum-draft-v2:' \+ encodeURIComponent\(owner\)/);
  assert.match(app, /forumDraftKey\(owner, 'reply:' \+ id\)/);
});
test('d7432ba UX-52/53 support fail retry, picks restore, draft', () => {
  assert.match(app, /let lastPicks = null/);
  assert.match(app, /className = 'sup-fail'/);
  assert.match(app, /qf-support-draft/);
  assert.match(app, /let supBusy = false/);
});
test('d7432ba UX-54/55 order status text, expired note, countdown expiry', () => {
  assert.match(app, /function orderStatusText\(o\)/);
  assert.match(app, /状态确认中/);
  assert.match(app, /订单已过期，请勿再扫码付款/);
  assert.match(app, /data-ord-cd/);
  assert.match(app, /显示的支付时间已到，请刷新确认订单状态/);
  assert.match(app, /if \(continueBtn\) continueBtn\.disabled = true/);
});
test('d7432ba UX-56/57 points unknown is dash, not zero', () => {
  assert.match(app, /UX-56：字段缺失＝未知/);
  assert.match(app, /offerCost\(o\) == null \? '兑换所需积分暂时无法确认/);
});
test('d7432ba UX-58/59 profile busy, confirm clear/delete, enter save, avatar format', () => {
  assert.match(app, /const pfBusy = \(btns, on, label\) =>/);
  assert.match(app, /confirmModal\('清除昵称'/);
  assert.match(app, /confirmModal\('删除头像'/);
  assert.match(app, /UX-59 回车保存/);
  assert.match(app, /avatarFormatOk\(f\.type\)/);
  assert.match(ui, /id="pfNickOut" aria-live="polite"/);
});
test('d7432ba UX-KA top search suggestions + bell announcements + acct focus', () => {
  assert.match(app, /function initTopSearch\(\)/);
  assert.match(app, /topSearchList/);
  assert.match(app, /forumBoard = 'announcements'; navigate\('forum', null, \{ force: true \}\)/);
  assert.match(app, /浮层打开焦点进首项/);
});
test('d7432ba UX-60~64 css touch44/focus/reduced-motion/320', () => {
  assert.match(appCss, /\.btn\.sm\{min-height:44px\}/);
  assert.match(appCss, /input:focus-visible,select:focus-visible/);
  assert.match(appCss, /\.skel\{animation:none\}/);
  assert.match(appCss, /@media\(max-width:400px\)/);
  assert.match(sessionCss, /--iconbtn-sm:44px/);
  assert.match(sessionCss, /@media \(max-width:360px\)/);
});
