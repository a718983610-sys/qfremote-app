import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const appName = JSON.parse(fs.readFileSync(path.join(root, 'server/webapp/ASSETS.json'), 'utf8')).files['app.js'];
const app = fs.readFileSync(path.join(root, 'server/webapp', appName), 'utf8');
const manual = fs.readFileSync(path.join(root, 'docs/使用说明书.md'), 'utf8');
test('OPS-06 WinRE 不可用在设备详情明示', () => {
  assert.match(app, /Windows 恢复环境（WinRE）期间，远程桌面、文件管理与远程终端均不可用/);
  assert.match(app, /退出恢复环境并正常启动后将自动恢复连接/);
});
test('OPS-04 UAC 原生确认边界明示', () => {
  assert.match(app, /须由设备前人员确认；本软件不会代替用户确认，也不会绕过系统安全桌面/);
});
test('使用说明书/连接操作说明齐备且官方口吻', () => {
  for (const k of ['使用说明书','连接操作说明','手动生成','可操作的 AI','吊销后密钥立即失效','WinRE','试用期间仅可使用 Windows 与 Android']) assert.ok(manual.includes(k), k);
  assert.ok(!manual.includes('Muse'), '说明书不写死单一 AI 名称');
});
