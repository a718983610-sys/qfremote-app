'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');

test('Windows injection manifest stays pending parent SHA and is not approved', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tools/win-package-check/b2-companions-sha256.json'), 'utf8'));
  assert.equal(manifest.status, 'PENDING_PARENT_B2');
  assert.notEqual(manifest.status, 'APPROVED_PARENT_B2');
  const entries = Object.values(manifest.companions);
  assert.equal(entries.length, 12);
  for (const entry of entries) assert.equal(entry.sha256, 'TBD_PARENT_B2_SHA256');
});

test('hashed web assets match ASSETS.json and a mismatched name would fail', () => {
  const assets = JSON.parse(fs.readFileSync(path.join(root, 'server/webapp/ASSETS.json'), 'utf8'));
  for (const [logical, hashed] of Object.entries(assets.files)) {
    const body = fs.readFileSync(path.join(root, 'server/webapp', hashed));
    const prefix = createHash('sha256').update(body).digest('hex').slice(0, 8);
    assert.equal(hashed.includes('-' + prefix), true, logical);
    assert.equal(hashed.includes('-deadbeef'), false);
  }
});
