'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const repo=path.resolve(root,'../..');
const read=(base,rel)=>fs.readFileSync(path.join(base,rel),'utf8');

test('pricing rail: current tab ●+当前+粗下划线, others ○',()=>{
  const html=read(root,'pricing/index.html');
  assert.match(html,/rail-current" href="#pricing-keys">● 当前 · 试用与普通/);
  assert.equal((html.match(/>○ /g)||[]).length,3);
  assert.match(read(root,'assets/site.css'),/rail-current[^}]*text-decoration-thickness:3px/);
});
test('pricing unavailable card: ⊘+虚线+文字, no arrow; plain badges present',()=>{
  const html=read(root,'pricing/index.html');
  assert.match(html,/plan plan-unavailable/);
  assert.match(html,/⊘ 不能新购（不可用）/);
  assert.equal((html.match(/class="plan-badge">普通</g)||[]).length,3);
  assert.match(html,/普通权益试用/);
});
test('home has no empty recording placeholder, has text steps + badges',()=>{
  const html=read(root,'index.html');
  assert.doesNotMatch(html,/同版本实录尚未放入|首页录像/);
  assert.match(html,/连接步骤（无图说明）/);
  assert.match(html,/plan-badge[^>]*>普通</);
  assert.match(html,/>PRO</);
});
test('windows first screen exact not-connected copy',()=>{
  const html=read(repo,'windows/product-desktop.html');
  assert.match(html,/设备服务状态｜尚未接入/);
  assert.match(html,/欢迎安装QFRemote。此版本尚未接入账号与设备服务，安装后不会显示你的设备。/);
  assert.match(html,/⊘ 刷新本页（不可用）/);
  for(const rel of ['windows/installer.nsi','windows/installer-outer.nsi']){
    const nsi=read(repo,rel);
    assert.match(nsi,/欢迎安装QFRemote。此版本尚未接入账号与设备服务，安装后不会显示你的设备。/);
    assert.match(nsi,/MUI_BGCOLOR "FFFFFF"/);
    assert.match(nsi,/MUI_INSTFILESPAGE_COLORS "111111 FFFFFF"/);
  }
});
test('placeholder three-state and danger markers, no bare — value cells',()=>{
  for(const rel of ['windows/about.html','windows/license-gate.html']){
    assert.doesNotMatch(read(repo,rel),/>—<\/span>/,rel);
  }
  assert.match(read(repo,'windows/about.html'),/读取中…/);
  assert.match(read(repo,'windows/license-gate.html'),/⚠ 退出账号（将退出）/);
  assert.doesNotMatch(read(repo,'server/ext/home-page.js'),/>—<\/b>/);
});
test('android device rows are cards with ○/⊘ and 查看 ›, danger logout',()=>{
  const dart=read(repo,'android-app/lib/ui/product_native_page.dart');
  assert.match(dart,/child: Card\(/);
  assert.match(dart,/查看 ›/);
  assert.match(dart,/⚠ 退出并返回登录（将退出）/);
  assert.match(dart,/长按复制 ›/);
});
