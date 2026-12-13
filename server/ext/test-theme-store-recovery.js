'use strict';
// No network, real accounts or production paths. Root fixtures live in tmp.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createThemeCore, CORE_MARK_SHA256 } = require('./theme-core');

const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-theme-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'theme.json'), core: createThemeCore({ dataDir: dir }) };
}
const assertUnavailable = result => {
  assert.equal(result.status, 503);
  assert.equal(result.json.code, 'THEME_STORE_UNAVAILABLE');
};
for (const invalid of ['{broken', '{}', '{"users":null}', '{"users":[]}', '{"users":4}']) {
  test('damaged store is read-only: ' + invalid, t => {
    const { dir, file, core } = fixture(t);
    fs.writeFileSync(file, invalid);
    assert.equal(core.viewOf('alice', false).selected, 'classic');
    assert.equal(core.viewOf('alice', false).storageUnavailable, true);
    assertUnavailable(core.select('alice', 'paper', false));
    assertUnavailable(core.uploadCustom('alice', image, true));
    assertUnavailable(core.applyAiTheme('alice', {coreMarkHash: CORE_MARK_SHA256}, true));
    assert.equal(core.readCustomIcon('alice'), null);
    assert.equal(fs.readFileSync(file, 'utf8'), invalid);
    assert.deepEqual(fs.readdirSync(dir), ['theme.json']);
  });
}
test('non-ENOENT I/O error cannot initialize the store', t => {
  const {file,core} = fixture(t);
  fs.mkdirSync(file); // EISDIR
  assertUnavailable(core.select('alice','paper',false));
  assert.equal(fs.statSync(file).isDirectory(), true);
});
test('first use, independent account, recovery and restart', t => {
  const {file,core,dir} = fixture(t);
  assert.equal(core.select('Alice','paper',false).status,200);
  assert.equal(core.select('Bob','graphite',false).status,200);
  const saved = fs.readFileSync(file);
  fs.writeFileSync(file,'{broken');
  assertUnavailable(core.select('Bob','classic',false));
  fs.writeFileSync(file,saved);
  const restarted = createThemeCore({ dataDir: dir });
  assert.equal(restarted.viewOf('alice',false).selected,'paper');
  assert.equal(restarted.viewOf('bob',false).selected,'graphite');
  assert.equal(restarted.select('bob','classic',false).status,200);
  assert.equal(restarted.viewOf('alice',false).selected,'paper');
});
test('theme job receipts never echo the uploaded image', async t => {
  const { dir, core } = fixture(t);
  const { createThemeAiCore, createMockAdapter } = require('./theme-ai-core');
  const ai = createThemeAiCore({ proFor: () => true, dataDir: dir, themeCore: core, adapter: createMockAdapter() });
  const submitted = ai.submit('alice', { dataUrl: image, prompt: '暖色' }, true);
  assert.equal(submitted.status, 202);
  const id = submitted.json.job.id;
  for (const view of [submitted.json.job, ai.getJob('alice', id).json.job, ai.status('alice', true).latestJob]) {
    assert.equal(Object.hasOwn(view, '_image'), false);
    assert.equal(JSON.stringify(view).includes(image.split(',')[1]), false);
  }
  const terminal = await ai.whenDone(id);
  assert.equal(terminal.state, 'succeeded');
  assert.equal(Object.hasOwn(terminal, '_image'), false);
});
