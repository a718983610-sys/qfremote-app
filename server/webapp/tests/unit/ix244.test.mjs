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
