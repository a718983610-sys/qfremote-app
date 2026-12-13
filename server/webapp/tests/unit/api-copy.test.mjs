// 站长令：API 密钥页文案「给 Muse」改「给可操作 AI」，不绑单一产品名。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEBAPP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const assets = JSON.parse(fs.readFileSync(path.join(WEBAPP, 'ASSETS.json'), 'utf8'));
const appJs = fs.readFileSync(path.join(WEBAPP, assets.files['app.js']), 'utf8');

test('API 密钥页文案不再写 Muse', () => {
  assert.ok(!appJs.includes('Muse'), 'app.js 仍含 Muse');
});

test('API 密钥页文案已改可操作 AI 口径', () => {
  assert.ok(appJs.includes('API 密钥是可操作 AI 操作本机设备的凭证'));
  assert.ok(appJs.includes('生成后把密钥复制给可操作 AI'));
});
