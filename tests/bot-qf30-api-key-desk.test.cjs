'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApiKeyDesk } = require('../server/product-session/api-key-desk.cjs');

test('a user can generate, download, and revoke a key without the secret leaking into the manual', () => {
  let n = 0;
  const desk = createApiKeyDesk({ random: () => 'secret-' + (n += 1) + '-0123456789abcdef' });
  assert.equal(desk.generate('alice').code, 'BAD_DEVICE');
  const made = desk.generate('alice', 'device-a1');
  assert.equal(made.ok, true);
  assert.equal(made.shownOnce, true);
  assert.equal(made.account, 'alice');
  assert.equal(made.deviceId, 'device-a1');
  assert.equal(made.containsSecret, false);
  assert.equal(made.manual.includes(made.secret), false);
  assert.match(made.manual, /账号：alice/);
  assert.match(made.manual, /设备：device-a1/);
  const manual = desk.downloadManual('alice', made.id);
  assert.equal(manual.ok, true);
  assert.equal(manual.manual.includes(made.secret), false);
  assert.match(manual.manual, /POST \/license\/api\/self-api-key\/generate/);
  assert.match(manual.manual, /GET \/license\/api\/self-api-key\/manual\?id=/);
  assert.match(manual.manual, /POST \/license\/api\/self-api-key\/revoke/);
  assert.match(manual.manual, /路由已挂在扩展服务/);
  assert.equal(manual.manual.includes('尚未挂路由'), false);
  assert.equal(desk.downloadManual('bob', made.id).code, 'NOT_FOUND');
  assert.equal(desk.revoke('alice', made.id).ok, true);
  assert.equal(desk.downloadManual('alice', made.id).code, 'NOT_FOUND');
});

test('the desk persists hashes only and reloads the same account and device', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-api-desk-'));
  let n = 0;
  const desk = createApiKeyDesk({
    dataDir: dir,
    random: () => 'persist-' + (n += 1) + '-0123456789abcdef',
  });
  const made = desk.generate('Alice', 'node-device1');
  assert.equal(made.ok, true);
  const raw = fs.readFileSync(path.join(dir, 'self-api-keys.json'), 'utf8');
  assert.equal(raw.includes(made.secret), false);
  const again = createApiKeyDesk({ dataDir: dir, random: () => 'unused-0123456789abcdef' });
  const manual = again.downloadManual('alice', made.id);
  assert.equal(manual.ok, true);
  assert.match(manual.manual, /账号：alice/);
  assert.match(manual.manual, /设备：node-device1/);
  assert.equal(manual.manual.includes(made.secret), false);
});

test('the three routes are mounted on the ext server and do not log the secret', () => {
  const server = fs.readFileSync(path.join(__dirname, '../server/ext/server.js'), 'utf8');
  assert.equal(server.includes('api-key-desk'), true);
  assert.equal(server.includes('/license/api/self-api-key/generate'), true);
  assert.equal(server.includes('/license/api/self-api-key/manual'), true);
  assert.equal(server.includes('/license/api/self-api-key/revoke'), true);
  const at = server.indexOf('/license/api/self-api-key/');
  const block = server.slice(at, at + 1600);
  assert.equal(block.includes('console.log'), false);
  assert.equal(block.includes('log({'), false);
});
