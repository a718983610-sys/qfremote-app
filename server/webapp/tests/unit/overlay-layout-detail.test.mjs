// Static regression guard for overlay design; browser smoke is still required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { assetFile } from '../resolve-assets.mjs';
const dir = fileURLToPath(new URL('../../', import.meta.url));
const file = assetFile(dir, 'app.css');
const css = readFileSync(join(dir, file), 'utf8');
test('overlay stylesheet content hash and balanced block structure', () => {
  const hash = createHash('sha256').update(css).digest('hex').slice(0, 8);
  assert.equal(file, 'app-' + hash + '.css');
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  let depth = 0;
  for (const ch of clean) {
    if (ch === '{') depth++;
    if (ch === '}') depth--;
    assert.ok(depth >= 0, 'unexpected closing brace');
  }
  assert.equal(depth, 0);
  assert.ok(readFileSync(join(dir, 'index.html'), 'utf8').includes('href="' + file + '"'));
});
test('drawer has independent close control and no top-bar overlay override', () => {
  assert.doesNotMatch(css, /body\.drawer-open\s+\.top\s*\{[^}]*z-index:calc\(var\(--z-drawer\)/);
  assert.match(css, /\.drawer \.drawer-close\{[^}]*min-height:44px/);
  assert.match(css, /\.drawer \.sidenav\{[^}]*min-width:0/);
});
test('modal body scrolls independently, actions wrap and short screens fall back', () => {
  assert.match(css, /#modalRoot \.mbody\{[^}]*overflow:auto/);
  assert.match(css, /#modalRoot \.mops\{[^}]*flex-wrap:wrap/);
  assert.match(css, /@media\(max-height:420px\)\{\s*#modalRoot \.modal\{display:block;overflow-y:auto/);
  assert.match(css, /\.card\{border-radius:var\(--r\)\}/);
  assert.match(css, /#toasts \.toast\{[^}]*overflow-wrap:anywhere/);
});

test('compact action groups and account popup do not inherit a tiny chip width', () => {
  assert.match(css, /\.acctmenu\{[^}]*width:max-content;[^}]*min-width:min\(196px,calc\(100vw/);
  assert.match(css, /\.row \.ops\{margin-left:0;min-width:0;max-width:100%\}/);
});

test('overlay lifecycle: cancel both toast timers and close only the owning modal', () => {
  const ui = readFileSync(join(dir, assetFile(dir, 'qf-ui.js')), 'utf8');
  assert.match(ui, /clearTimeout\(el\._toastTimer\);\s*clearTimeout\(el\._toastRemoveTimer\)/);
  assert.match(ui, /close: \(\) => closeModal\(id\)/);
  assert.match(ui, /e\.defaultPrevented \|\| e\.key !== 'Tab' \|\| !drawerOpen \|\| _modalStack\.length/);
  assert.match(css, /@media\(max-width:760px\) and \(max-height:480px\)\{\s*\.drawer\{overflow-y:auto/);
});

test('recovery surface long messages and actions wrap', () => {
  assert.match(css, /\.statebox\{min-width:0;overflow-wrap:anywhere\}/);
  assert.match(css, /\.statebox \.btn\{max-width:100%;white-space:normal;overflow-wrap:anywhere\}/);
});
