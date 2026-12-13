import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const root = path.resolve(dir, '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');
const css = fs.readFileSync(path.join(dir, assets['app.css']), 'utf8');
const siteJs = fs.readFileSync(path.join(root, 'website/official/assets/site.js'), 'utf8');
const siteCss = fs.readFileSync(path.join(root, 'website/official/assets/site.css'), 'utf8');
const pad = fs.readFileSync(path.join(root, 'AppleApp/Sources/PadProfessionalWorkspace.swift'), 'utf8');

test('webapp toast: four levels, semantic colour, role, graded duration', () => {
  assert.match(ui, /\['ok', 'info', 'warn', 'err'\]\.includes\(type\) \? type : 'info'/);
  assert.match(ui, /kind === 'err' \? 8000 : kind === 'warn' \? 6000 : 4000/);
  assert.match(ui, /role', kind === 'err' \? 'alert' : 'status'/);
  // 级别文案进 aria-label，不只靠颜色区分
  assert.match(ui, /ok: '成功', info: '提示', warn: '警告', err: '错误'/);
  for (const k of ['ok', 'info', 'warn', 'err']) assert.match(css, new RegExp(`\\.toast\\.${k}\\{border-left-color:`));
});

test('official site notify: four levels with graded duration', () => {
  assert.match(siteJs, /NOTIFY_MS=\{ok:3300,info:3300,warn:5000,err:8000\}/);
  assert.match(siteJs, /ok\?'ok':'err'/);
  for (const k of ['ok', 'info', 'warn', 'err']) assert.match(siteCss, new RegExp(`\\.toast--${k}\\{border-left-color:`));
});

test('apple pad: feedback levels + keyboard focus + accessibility size', () => {
  assert.match(pad, /enum FeedbackLevel/);
  for (const c of ['success', 'info', 'warning', 'error']) assert.ok(pad.includes(c), c);
  assert.match(pad, /@FocusState private var keyboardFocus/);
  assert.match(pad, /\.focusable\(verifiedPro\)/);
  assert.match(pad, /keyboardShortcut\("1", modifiers: \.command\)/);
  assert.match(pad, /keyboardShortcut\("2", modifiers: \.command\)/);
  assert.match(pad, /dynamicTypeSize\.isAccessibilitySize/);
  assert.match(pad, /pickerStyle\(\.menu\)/);
});
