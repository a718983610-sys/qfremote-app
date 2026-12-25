'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { decideWebTouch, MOVE_PX, LONG_PRESS_MS, DOUBLE_MS } = require('../server/product-session/web-touch-gestures.cjs');

const root = path.resolve(__dirname, '..');
const assets = JSON.parse(fs.readFileSync(path.join(root, 'server/webapp/ASSETS.json'), 'utf8'));
const viewer = fs.readFileSync(path.join(root, 'server/webapp', assets.files['app.js']), 'utf8');

test('the five web gestures match the viewer thresholds', () => {
  assert.equal(viewer.includes('function qfTouchGesture'), true);
  assert.equal(viewer.includes('Math.max(Math.abs(dx),Math.abs(dy))>=' + MOVE_PX), true);
  assert.equal(viewer.includes('end.t-start.t>=' + LONG_PRESS_MS), true);
  assert.equal(viewer.includes('end.t-last.t<=' + DOUBLE_MS), true);
  const start = { x: 0, y: 0, t: 0 };
  assert.equal(decideWebTouch(start, { x: 1, y: 1, t: 10 }, null).action, 'tap');
  assert.equal(decideWebTouch(start, { x: 1, y: 1, t: 10 }, null).opensKeyboard, false);
  assert.equal(decideWebTouch(start, { x: 30, y: 40, t: 20 }, null).action, 'scroll');
  assert.equal(decideWebTouch(start, { x: 30, y: 40, t: 20 }, null).axis, 'y');
  const horizontal = decideWebTouch(start, { x: 40, y: 5, t: 20 }, null);
  assert.equal(horizontal.action, 'scroll');
  assert.equal(horizontal.axis, 'x');
  assert.equal(horizontal.delta, -40);
  assert.equal(decideWebTouch(start, { x: 1, y: 1, t: LONG_PRESS_MS }, null).action, 'right');
  const first = { x: 0, y: 0, t: 0 };
  assert.equal(decideWebTouch(start, { x: 2, y: 2, t: 100 }, first).action, 'double');
  assert.equal(viewer.includes('navigator.clipboard.writeText'), true);
  assert.equal(viewer.includes('navigator.clipboard.readText'), true);
  assert.equal(viewer.includes('reply?.openKeyboard'), true);
  assert.equal(viewer.includes("else message('正在查看实时画面（只读"), true);
});
