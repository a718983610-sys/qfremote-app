// Static layout guards: runtime layout still requires the browser suite.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../../'+name,import.meta.url),'utf8');
const css=read('app.css'),js=read('app.js'),html=read('index.html');
test('2.4.4 drawer owns its close control and short view scroll',()=>{
  assert.match(js,/class="drawer-close" aria-label="关闭主菜单"/);
  assert.match(js,/closest\('#drawer \.drawer-close'\)\) \{ setDrawer\(false\)/);
  assert.match(css,/\.drawer-close\{[^}]*width:44px;height:44px/);
  assert.match(css,/@media\(max-height:480px\)\{\s*\.drawer\{overflow-y:auto/);
});
test('2.4.4 modal actions wrap and body scrolls',()=>{
  assert.match(css,/#modalRoot \.mbody\{[^}]*overflow:auto/);
  assert.match(css,/#modalRoot \.mops\{[^}]*flex-wrap:wrap/);
  assert.match(css,/#modalRoot \.modal\{display:block;overflow-y:auto/);
});
test('2.4.4 asset markers match and toast cancels both timers',()=>{
  assert.equal((html.match(/244-layout-20261213/g)||[]).length,3);
  assert.match(js,/clearTimeout\(el\._toastTimer\);\s*clearTimeout\(el\._toastRemoveTimer\)/);
  assert.match(js,/el\._toastRemoveTimer = setTimeout/);
});
