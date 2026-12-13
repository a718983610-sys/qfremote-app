import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const root = path.resolve(dir, '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const css = fs.readFileSync(path.join(dir, assets['app.css']), 'utf8');
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');

test('PORT244-FILL2 drawer opening closes account menu', () => {
  assert.match(ui, /if \(open && !was\) \{\s*closeAcctMenu\(\); \/\/ PORT244-FILL2/);
});
test('PORT244-FILL2 focus, safe-area menu, modal anti-clip', () => {
  assert.match(css, /\.sideid:focus-visible,\.side \.nav:focus-visible/);
  assert.match(css, /\.acctmenu\{max-height:calc\(100vh - 96px[^}]*max-height:calc\(100dvh - 96px - var\(--safe-t\) - var\(--safe-b\)\)\}/);
  assert.match(css, /#modalRoot \.mbody>\*\{max-width:100%\}/);
  assert.match(css, /#modalRoot \.mbody\{padding:3px\}/);
  assert.match(css, /#modalRoot \.modal h3\{min-height:24px\}/);
});
test('PORT244-FILL2 card/device long-name guards', () => {
  assert.match(css, /\.card\{min-width:0\}/);
  assert.match(css, /\.card h3,\.card h4\{overflow-wrap:anywhere\}/);
  assert.match(css, /\.devic\{flex:none\}/);
  assert.match(css, /\.dev>span:not\(\.devic\):not\(\.ops\):not\(\.pill\):not\(\.tag\)/);
  assert.match(css, /\.tabs button,\.drawerops \.btn\{max-width:100%;white-space:normal;overflow-wrap:anywhere\}/);
  assert.match(css, /@media\(max-width:400px\)\{\s*\.row \.ops\{flex:1 1 100%;justify-content:flex-start\}/);
});
test('PORT244-FILL2 Android dialogs scrollable, Windows offline card bounded', () => {
  const main = fs.readFileSync(path.join(root, 'android-app/lib/main.dart'), 'utf8');
  assert.equal((main.match(/scrollable: true, \/\/ PORT244-FILL2/g) || []).length, 12);
  const lock = fs.readFileSync(path.join(root, 'android-app/lib/ui/lock.dart'), 'utf8');
  assert.match(lock, /scrollable: true, \/\/ PORT244-FILL2/);
  const off = fs.readFileSync(path.join(root, 'windows/offline.html'), 'utf8');
  assert.match(off, /max-width:calc\(100vw - 32px\); max-height:calc\(100vh - 32px\); overflow-y:auto/);
});
