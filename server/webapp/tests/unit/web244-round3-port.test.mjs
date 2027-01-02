import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const app = fs.readFileSync(path.join(dir, assets['app.js']), 'utf8');
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');
const session = fs.readFileSync(path.join(dir, assets['session.css']), 'utf8');
test('7246e0d P2-1 foreground recheck throttled 30s', () => {
  assert.match(app, /_lastSessionOkAt = Date\.now\(\)/);
  assert.match(app, /visibilitychange/);
  assert.match(app, /Date\.now\(\) - _lastSessionOkAt < 30000/);
});
test('7246e0d P3-4 nav state save/restore', () => {
  assert.match(ui, /function _saveNavState\(\)/);
  assert.match(ui, /_restoreNavState\(_keepNav\)/);
});
test('7246e0d P3-3 drawer inert fallback', () => {
  assert.match(ui, /'inert' in d/);
  assert.match(ui, /dataset\.qfTab/);
});
test('7246e0d P3-2 unknown hash normalized', () => {
  assert.match(app, /if \(!Views\[S\.route\.name\]\)/);
});
test('7246e0d P0-1 login/register entrances restored', () => {
  assert.match(app, /el\.style\.pointerEvents = pending \? 'none' : ''/);
  assert.match(app, /else el\.removeAttribute\('aria-disabled'\)/);
  assert.match(app, /await doLogin\([\s\S]{0,210}finally \{ setPending\(false\)/);
  assert.match(app, /登录未完成，请稍后再试/);
  assert.match(app, /agreeField\.disabled = pending/);
  assert.match(app, /await api\('\/api\/register'[\s\S]{0,290}finally \{ if \(live\(\)\) setPending\(false\)/);
  assert.doesNotMatch(app, /backLink\.style\.pointerEvents = 'none'/);
});
test('7246e0d P2-3 support failure refills input', () => {
  assert.match(app, /return false;.*P2-3/);
  assert.match(app, /if \(!draftCurrent\(\) \|\| draftRevision !== revision \|\| supIn\.value\) return;/);
  assert.match(app, /if \(!ok\) \{ supIn\.value = raw; rememberDraft\(\); supIn\.focus\(\); \}/);
});
test('7246e0d P2-4 boot cache catch lands on login', () => {
  assert.match(app, /waitingForColdIdentity = false; if \(!BanLock\.active\(\)\) \{ S\.auth = 'out'; showAuth\('login'\); \}/);
});
test('7246e0d P3-1 morph canvas not hidden by base rule', () => {
  assert.doesNotMatch(session, /data-morph="terminal"\] \.sv-canvas,\n\.viewer\[data-morph="files"\] \.sv-canvas\{ display: none; \}/);
  assert.match(session, /data-morph="files"\] \.sv-canvas\{ display:block; \}/);
});
