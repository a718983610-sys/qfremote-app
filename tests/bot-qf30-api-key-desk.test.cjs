'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApiKeyDesk } = require('../server/product-session/api-key-desk.cjs');

test('a user can generate, download, and revoke a key without the secret leaking into the manual', () => {
  let n = 0;
  const desk = createApiKeyDesk({ random: () => 'secret-' + (n += 1) + '-0123456789abcdef' });
  const made = desk.generate('alice');
  assert.equal(made.ok, true);
  assert.equal(made.shownOnce, true);
  const manual = desk.downloadManual('alice', made.id);
  assert.equal(manual.ok, true);
  assert.equal(manual.manual.includes(made.secret), false);
  assert.match(manual.manual, /POST \/license\/api\/self-api-key\/generate/);
  assert.match(manual.manual, /GET \/license\/api\/self-api-key\/manual/);
  assert.match(manual.manual, /POST \/license\/api\/self-api-key\/revoke/);
  assert.match(manual.manual, /尚未挂路由/);
  assert.equal(desk.revoke('alice', made.id).ok, true);
  assert.equal(desk.downloadManual('alice', made.id).code, 'NOT_FOUND');
});

test('the desk is not mounted on the production ext server', () => {
  const server = fs.readFileSync(path.join(__dirname, '../server/ext/server.js'), 'utf8');
  assert.equal(server.includes('api-key-desk'), false);
  assert.equal(server.includes('/license/api/self-api-key/'), false);
});
