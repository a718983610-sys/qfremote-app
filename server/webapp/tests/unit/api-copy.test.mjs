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
  assert.ok(appJs.includes('给可操作AI：API 密钥代表你授予外部 AI 智能助手的权限'));
  assert.ok(appJs.includes('可操作 AI 再用它调用会被拒绝'));
});
