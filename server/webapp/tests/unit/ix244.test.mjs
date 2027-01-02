import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');
test('IX244 layer present with cap and session exclusion', () => {
  assert.match(ui, /WEB244-IX/);
  assert.match(ui, /CAP = 60/);
  assert.match(ui, /#session/);
  assert.match(ui, /aria-current/);
  assert.match(ui, /qfQuickJump/);
  assert.match(ui, /inert/);
  assert.doesNotMatch(ui, /localStorage\.setItem\('qf-ix/);
});
test('IX-03/09/10/11 ported per-view', () => {
  const app = fs.readFileSync(path.join(dir, assets['app.js']), 'utf8');
  assert.match(ui, /IX-03/); assert.match(ui, /window\.open\(location\.origin/);
  assert.match(ui, /IX-11/); assert.match(ui, /cleanUrl/); assert.match(ui, /copyRouteLink/);
  assert.doesNotMatch(ui, /location\.search/);
  assert.match(app, /pfEditorPanel/); assert.match(app, /aria-expanded/);
  assert.match(app, /setProfileEditorOpen\(pfEditorPanel\.hidden\)/);
  assert.match(app, /if \(saved && ni2\).*ni2\.value\.trim\(\) === val/);
  assert.match(app, /if \(nickIn\.value === prev\) nickIn\.value = ''/);
  assert.match(app, /ni\.dataset\.dirty !== '1'/);
  assert.match(app, /defaultValue = val/); assert.match(app, /return !!r\.json\.applied/);
});
