'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const download = fs.readFileSync(path.join(root, 'website/official/download/index.html'), 'utf8');
const help = fs.readFileSync(path.join(root, 'website/official/help/index.html'), 'utf8');
const viewerAssets = JSON.parse(fs.readFileSync(path.join(root, 'server/webapp/ASSETS.json'), 'utf8'));
const viewer = fs.readFileSync(path.join(root, 'server/webapp', viewerAssets.files['app.js']), 'utf8');

function sliceAround(html, id) {
  const at = html.indexOf('id="' + id + '"');
  assert.ok(at > 0, id);
  return html.slice(at, at + 1800);
}

test('Windows and Android download copy is one package, not a coming-soon stand-in', () => {
  for (const id of ['windows', 'android']) {
    const card = sliceAround(download, id);
    assert.match(card, /2\.4\.4/);
    assert.match(card, /一个安装包/);
    assert.match(card, /登录后自动绑定本机/);
    assert.match(card, /点一次连接/);
    assert.equal(card.includes('敬请期待'), false);
    assert.equal(card.includes('设备码'), false);
    assert.equal(card.includes('助手'), false);
    assert.equal(card.includes('人工放行'), false);
    assert.equal(card.includes('3.0 安装包已经发布'), false);
  }
  assert.equal(download.includes('3.0 安装包尚未发布'), true);
});

test('Apple download copy says coming soon and points at the web console', () => {
  const card = sliceAround(download, 'apple');
  assert.match(card, /敬请期待/);
  assert.match(card, /3\.0\.1/);
  assert.match(card, /href="https:\/\/app\.qfremote\.top\/"/);
  assert.match(card, /网页版/);
  assert.equal(card.includes('href="https://app.qfremote.top/dl/'), false);
});

test('help center has the ten required questions and does not publish a real mailbox', () => {
  const titles = [
    '登录失败怎么办？',
    '设备绑不上怎么办？',
    '能看到画面但不能操作怎么办？',
    '触控的五个动作分别是什么？',
    '断网后会接回原来的设备吗？',
    '反馈提交后去哪里看？',
    '注销后多久删净，同一邮箱能再注册吗？',
    'API 密钥怎么用？',
    'Pro 到期后多出来的绑定会删除吗？',
    '旧版升级会丢掉账号或设备吗？',
  ];
  for (const title of titles) assert.equal(help.includes(title), true, title);
  assert.match(help, /冷静期常量仍是 7 天/);
  assert.match(help, /目前还没有生效/);
  assert.match(help, /尚未通过真机验收/);
  assert.match(help, /单击打开键盘/);
  assert.match(help, /长按等于右键/);
  assert.match(help, /单指滑动是滚动/);
  assert.equal(help.includes('双指长按'), false);
  assert.equal(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(help), false);
});

test('the web viewer no longer expires a hidden view at 90 seconds', () => {
  assert.equal(viewer.includes('current.at>=90000'), false);
  assert.equal(viewer.includes('function dropResume'), true);
  assert.equal(viewer.includes('不会改连其他设备'), true);
  assert.equal(viewer.includes('也不会自动重新连接'), true);
});
