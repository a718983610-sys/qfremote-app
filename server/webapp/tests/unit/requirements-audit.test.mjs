import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const app = fs.readdirSync(dir).find(f => /^app-[0-9a-f]+\.js$/.test(f));
const src = fs.readFileSync(path.join(dir, app), 'utf8');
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
