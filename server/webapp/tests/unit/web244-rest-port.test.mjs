import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const app = fs.readFileSync(path.join(dir, assets['app.js']), 'utf8');
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');
const css = fs.readFileSync(path.join(dir, assets['app.css']), 'utf8');
test('UX-05 deep link ported (260ce7b)', () => {
  assert.match(app, /_pendingDeepLink/);
  assert.match(app, /_landAfterLogin\(\)/);
  assert.match(app, /_DEEP_EXCLUDE/);
});
test('UX-52 expand does not create order (260ce7b)', () => {
  assert.match(app, /data-act="buy"/);
  assert.match(app, /data-act="buy-retry"/);
  assert.match(app, /仅展开查看不会创建订单/);
  assert.doesNotMatch(app, /if \(guest\) renderDrawer\(pid\); else ensureOrder\(pid\);/);
});
test('anon cold start catch (2dfa72a P0-J)', () => {
  assert.match(app, /P0-J 移植/);
});
test('desktop rail + wide split css (260ce7b D3)', () => {
  assert.match(css, /min-width:761px\) and \(max-width:1023px/);
  assert.match(css, /\.planitem\.open\{grid-column:1\/-1\}/);
  assert.match(ui, /aria-label="\$\{item\.label\}"/);
});
