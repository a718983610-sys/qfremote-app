import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Read the exact asset selected by the manifest and verify the entry page loads it.
// Directory order is not a version selector when stale bundles coexist.
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8'));
const app = manifest.files?.['app.js'];
assert.match(app, /^app-[0-9a-f]+\.js$/, 'missing or invalid app.js manifest entry');
const src = fs.readFileSync(path.join(dir, app), 'utf8');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
test('站长需求测试使用入口页面实际加载的 app.js', () => {
  const loaded = [...html.matchAll(/<script\b[^>]*\bsrc="(app-[0-9a-f]+\.js)"[^>]*>/g)].map(m => m[1]);
  assert.deepEqual(loaded, [app], 'index.html and ASSETS.json must agree on one app bundle');
});
test('API说明书: helper+download', () => {
  assert.match(src, /function downloadApiManual/);
  assert.match(src, /QFRemote-API说明书\.md/);
});
test('API说明书: API页与登录页入口+购买后弹问', () => {
  assert.ok((src.match(/API_MANUAL_LINK/g) || []).length >= 3);
  assert.match(src, /confirmModal\('是否下载API说明书？'/);
  assert.doesNotMatch(src, /是否下载 API 说明书？/);
});
test('抽屉点功能后自动收起', () => {
  assert.match(src, /function navigate\(name, param, opts\) \{\s*\n\s*if \(typeof drawerOpen[^\n]*setDrawer\(false\)/);
});
