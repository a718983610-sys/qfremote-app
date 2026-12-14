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
const css = fs.readFileSync(path.join(dir, assets['app.css']), 'utf8');
const zh = JSON.parse(fs.readFileSync(path.join(dir, 'locales/zh-CN.json'), 'utf8'));
const index = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');

test('e5d D01-D06 drawer: sidenav scroll, reset, desktop ban, click close, focus', () => {
  assert.match(ui, /class="sidenav"/);
  assert.match(css, /\.sidenav\{[^}]*overflow-y:auto/);
  assert.match(ui, /function resetNavOverlays\(\)/);
  assert.match(app, /resetNavOverlays\(\);.*D02 进壳/);
  assert.match(app, /resetNavOverlays\(\);.*D02 壳隐藏/);
  assert.match(ui, /matchMedia\('\(min-width:761px\)'\)\.matches\) open = false/);
  assert.match(css, /body\.drawer-open\{overflow:hidden\}/);
  assert.match(css, /@media\(min-width:761px\)\{\.drawer,\.dscrim\{display:none!important\}\}/);
  assert.match(ui, /document\.addEventListener\('click', \(e\) => \{\n  if \(drawerOpen/);
  assert.doesNotMatch(ui, /addEventListener\('pointerdown'/);
  assert.match(ui, /_drawerScrollY/);
  assert.match(ui, /aria-expanded', open \? 'true' : 'false'/);
  assert.match(ui, /querySelector\('\.sidenav'\) \|\| dr\)\.scrollTop/);
});

test('e5d V01-V07 display: search, svc state, acct menu, toast, bell', () => {
  assert.match(app, /请输入要搜索的功能/);
  assert.match(app, /function initTopSearch\(\)/); // d74 UX-KA 搜索建议取代 V01 单跳（精确/前缀在建议池排序内）
  assert.match(ui, /function initServiceProbe\(\)/);
  assert.match(ui, /fetch\('\/health',/);
  assert.ok(ui.includes("unknown: ['service.unknown'"));
  assert.equal(zh['service.unknown'], '服务状态未知');
  assert.doesNotMatch(runtime, /QFHooks\.noteSvcResult/);
  assert.match(app, /initServiceProbe\(\);/);
  assert.match(index, /online unknown" id="svcState" role="status"/);
<<<<<<< HEAD
  assert.match(index, /网络已断开/);
  // Attribute order is not part of the menu contract; items are arrow-focusable,
  // without entering the document's sequential Tab order.
  assert.match(ui, /<button\b(?=[^>]*\brole="menuitem")(?=[^>]*\bdata-nav=)(?=[^>]*\btabindex="-1")[^>]*>/);
=======
  assert.equal(zh['service.offline'], '网络已断开');
  assert.match(ui, /role="menuitem" data-nav=/);
>>>>>>> c8a6e31 (Batch 22: show truthful service checks and accessible platform controls)
  assert.match(css, /\.acctmenu a,\.acctmenu button\{/);
  assert.match(css, /\.uchip b\{[^}]*text-overflow:ellipsis/);
  assert.match(ui, /el\.dataset\.kind === kind/);
  assert.match(ui, /kind === 'err' \? 8000 : 4000/);
  assert.match(css, /#toasts\{[^}]*pointer-events:none/);
  assert.match(app, /公告（论坛官方公告）/);
  assert.doesNotMatch(app, /暂无新的通知/);
});

test('e5d safe-area + index aria', () => {
  assert.match(css, /--safe-l:env\(safe-area-inset-left,0px\);--safe-r:env\(safe-area-inset-right,0px\)/);
  assert.match(css, /\.auth\{margin:auto\}/);
  assert.match(index, /aria-controls="drawer"/);
  assert.match(index, /aria-haspopup="menu"/);
  assert.match(index, /id="drawer"[^>]*inert/);
  assert.match(index, /aria-atomic="false"/);
});

test('e5d M01-M03 modal stack, async keep, escape topmost', () => {
  assert.match(ui, /const _modalStack = \[\]/);
  assert.match(ui, /aria-labelledby="modalTitle-\$\{id\}"/);
  assert.match(ui, /if \(r === false\) keep = true/);
  assert.ok(ui.includes("toast(t('modal.failure'), 'err')"));
  assert.equal(zh['modal.failure'], '操作未完成，请核对后重试。');
  assert.match(ui, /function closeAllModals\(\)/);
  assert.match(runtime, /QFHooks\.closeAllModals\(\)/);
  assert.match(app, /M03：一次 Escape 只关最上层/);
  assert.match(app, /Sess\._anySheetOpen\(\)\) return/);
});

test('e5d R01-R05 async guards', () => {
  assert.match(app, /chatGen !== S\.sessGen\) return/);
  assert.match(app, /if \(seq === renderSeq\) \{/); // d74 返回恢复取代 R02 裸回顶，seq 守卫保留
  assert.match(app, /let forumPaintSeq = 0/);
  assert.match(app, /帖子加载失败/);
  assert.match(app, /权益状态确认中/);
  assert.match(app, /设备状态确认中/);
  assert.match(app, /const admGen = S\.sessGen/);
  assert.match(app, /numOrUnknown\(okOf\(od\), pendReview\)/);
  assert.match(app, /申诉队列加载失败/);
});

test('e5d B02-B04 business; B01 slot default not ported (3.0 contract wins)', () => {
  assert.match(app, /let selectionGen = 0/);
  assert.match(app, /myGen !== selectionGen/);
  assert.match(app, /if \(!Number\.isFinite\(deadlineMs\)\) return/);
  assert.match(app, /if \(tick\(\)\) timer = setInterval\(tick, 1000\)/);
  assert.match(app, /subFail\('福利列表'\)/);
  assert.match(app, /data-pts-retry/);
  assert.match(app, /slotMaxText\(lic\.slots,'mobileMax'\)/);
});
