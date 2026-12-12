// Pro 不限显示（终审改判 2026-12-13）：显式 null=不限，字段缺失回退 2。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const assets = JSON.parse(fs.readFileSync(path.join(dir, '../../ASSETS.json'), 'utf8'));
const src = fs.readFileSync(path.join(dir, '../..', assets.files['app.js']), 'utf8');
const m = src.match(/function slotMaxText\(slots, key\) \{[\s\S]*?\n\}/);
assert.ok(m, 'slotMaxText exists in app bundle');
const slotMaxText = eval(`(${m[0]})`);

test('explicit null is unlimited', () => {
  assert.equal(slotMaxText({ pcMax: null }, 'pcMax'), '不限');
  assert.equal(slotMaxText({ mobileMax: null }, 'mobileMax'), '不限');
});
test('missing field falls back to 2', () => {
  assert.equal(slotMaxText({}, 'pcMax'), 2);
  assert.equal(slotMaxText(null, 'pcMax'), 2);
  assert.equal(slotMaxText(undefined, 'mobileMax'), 2);
});
test('numeric values pass through', () => {
  assert.equal(slotMaxText({ pcMax: 2 }, 'pcMax'), 2);
  assert.equal(slotMaxText({ pcMax: 3.9 }, 'pcMax'), 3);
});
test('no null-to-2 fallback remains in slot display', () => {
  assert.ok(!/slots\.pcMax \? lic\.slots\.pcMax : 2/.test(src));
  assert.ok(!/licPcMax = \(lic\.slots && lic\.slots\.pcMax\) \|\| 2/.test(src));
});
