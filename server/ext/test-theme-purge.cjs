'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createThemePurge } = require('./theme-purge.cjs');

function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-purge-'));
  fs.mkdirSync(path.join(dataDir, 'theme-custom'));
  fs.writeFileSync(path.join(dataDir, 'theme.json'), JSON.stringify({ users: {
    alice: { themeId: 'ai-custom', customIcon: 'png', aiTheme: { name: 'x' } },
    bob: { themeId: 'classic' },
  } }));
  fs.writeFileSync(path.join(dataDir, 'theme-custom', 'alice.png'), Buffer.from([1, 2, 3]));
  fs.writeFileSync(path.join(dataDir, 'theme-custom', 'bob.jpg'), Buffer.from([4]));
  fs.writeFileSync(path.join(dataDir, 'theme-ai-jobs.json'), JSON.stringify({ jobs: {
    j1: { id: 'j1', user: 'alice', state: 'running', _image: { mime: 'image/png', base64: 'AAAA' } },
    j2: { id: 'j2', user: 'alice', state: 'succeeded', theme: {} },
    j3: { id: 'j3', user: 'bob', state: 'queued', _image: { mime: 'image/png', base64: 'BBBB' } },
  } }));
  return { dataDir, purge: createThemePurge({ dataDir }) };
}

test('purge removes record, icon, jobs and _image; peer untouched; idempotent', () => {
  const { dataDir, purge } = fixture();
  const r = purge.purgeTheme({ username: 'Alice', subject: 'reg-A', operationId: 'op-1' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed, { themeRecord: 1, iconFiles: 1, jobs: 2, images: 1 });
  const theme = JSON.parse(fs.readFileSync(path.join(dataDir, 'theme.json'), 'utf8'));
  assert.equal(theme.users.alice, undefined);
  assert.deepEqual(theme.users.bob, { themeId: 'classic' });
  const jobs = JSON.parse(fs.readFileSync(path.join(dataDir, 'theme-ai-jobs.json'), 'utf8'));
  assert.deepEqual(Object.keys(jobs.jobs), ['j3']);
  assert.equal(fs.existsSync(path.join(dataDir, 'theme-custom', 'alice.png')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'theme-custom', 'bob.jpg')), true);
  assert.equal(purge.isFenced('alice'), true);
  assert.equal(purge.isFenced('bob'), false);
  const again = purge.purgeTheme({ username: 'alice', subject: 'reg-A', operationId: 'op-1' });
  assert.equal(again.ok, true);
  assert.deepEqual(again.removed, { themeRecord: 0, iconFiles: 0, jobs: 0, images: 0 });
});

test('subject mismatch and bad username refused', () => {
  const { purge } = fixture();
  purge.purgeTheme({ username: 'alice', subject: 'reg-A', operationId: 'op-1' });
  assert.equal(purge.purgeTheme({ username: 'alice', subject: 'reg-B', operationId: 'op-2' }).code, 'SUBJECT_MISMATCH');
  assert.equal(purge.purgeTheme({ username: '../etc', subject: 's', operationId: 'o' }).code, 'BAD_USERNAME');
  assert.equal(purge.purgeTheme({ username: 'alice' }).code, 'SUBJECT_AND_OPERATION_REQUIRED');
});

test('damaged jobs store fails closed without overwriting', () => {
  const { dataDir, purge } = fixture();
  fs.writeFileSync(path.join(dataDir, 'theme-ai-jobs.json'), '{broken');
  const r = purge.purgeTheme({ username: 'alice', subject: 'reg-A', operationId: 'op-1' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'JOBS_STORE_UNAVAILABLE');
  assert.equal(fs.readFileSync(path.join(dataDir, 'theme-ai-jobs.json'), 'utf8'), '{broken');
});
