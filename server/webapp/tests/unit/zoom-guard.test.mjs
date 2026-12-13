// 缩放专项守卫（2026-12-13 站长令「3.0不要出现点页面自动缩小」）：
// ① viewport 必须 device-width + initial-scale=1；
// ② 一切文本输入控件字号 ≥16px（iOS Safari 对 <16px 聚焦自动放大跳版）；
// ③ html,body 横向溢出兜底 overflow-x:clip（防内容撑宽致 Safari 收缩缩放整页）；
// ④ 禁止页面级 transform scale / zoom（按钮按压、弹窗动画等局部 scale 除外，白名单逐项）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const tree = new URL('../../../..', import.meta.url).pathname;
const assets = JSON.parse(fs.readFileSync(tree + '/server/webapp/ASSETS.json', 'utf8')).files;
const css = fs.readFileSync(tree + '/server/webapp/' + assets['app.css'], 'utf8');
const sessionCss = fs.readFileSync(tree + '/server/webapp/' + assets['session.css'], 'utf8');
const index = fs.readFileSync(tree + '/server/webapp/index.html', 'utf8');

test('viewport device-width initial-scale=1', () => {
  assert.match(index, /<meta name="viewport" content="width=device-width,initial-scale=1/);
});
test('html,body overflow-x clip guard', () => {
  assert.match(css, /html,body\{overflow-x:clip\}/);
});
test('text inputs font-size >= 16px (iOS focus auto-zoom)', () => {
  const bad = [];
  for (const [name, text] of [['app.css', css], ['session.css', sessionCss]]) {
    for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = m[1].trim(), body = m[2];
      if (!/(input|textarea|select)/.test(sel)) continue;
      if (/checkbox|radio|filepick|::placeholder|:focus/.test(sel)) continue;
      const fs16 = /font-size:\s*(var\(--fs-16\)|16px|1[7-9]px|[2-9]\dpx)/.test(body);
      const fsSmall = /font-size:\s*(var\(--fs-1[0-5]\)|1[0-5]px|[0-9]px)/.test(body);
      if (fsSmall && !fs16) bad.push(name + ' ' + sel.slice(0, 60));
    }
  }
  assert.deepEqual(bad, []);
});
test('no page-level scale/zoom', () => {
  assert.doesNotMatch(css + sessionCss, /(^|[},])\s*(html|body|#view|\.app|\.main)\s*\{[^}]*transform:[^;}]*scale/);
  assert.doesNotMatch(css + sessionCss, /[;{]\s*zoom\s*:/);
});
