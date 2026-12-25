'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTouchpadSettings, normalizeTouchpadSettings, applySensitivity } = require('../server/product-session/touchpad-settings.cjs');

test('touchpad mode defaults to touch, switches explicitly, and bumps generation for reset/cleanup', () => {
    const s = createTouchpadSettings();
    assert.equal(s.snapshot().mode, 'touch');
    assert.equal(s.snapshot().sensitivity, 1);
    assert.equal(s.setMode('bogus').ok, false);
    const on = s.setMode('touchpad');
    assert.equal(on.ok, true); assert.equal(on.changed, true); assert.equal(on.mode, 'touchpad');
    assert.equal(on.generation, 1);
    assert.equal(s.setMode('touchpad').changed, false);
    assert.equal(s.setMode('touch').changed, true);
    assert.equal(s.snapshot().generation, 2);
});

test('sensitivity is clamped and rounded, and applied relative deltas multiply in both axes', () => {
    assert.deepEqual(normalizeTouchpadSettings({ mode: 'touchpad', sensitivity: 99 }), { mode: 'touchpad', sensitivity: 3 });
    assert.equal(normalizeTouchpadSettings({ sensitivity: 0.01 }).sensitivity, 0.25);
    assert.equal(normalizeTouchpadSettings({ sensitivity: 'bad' }).sensitivity, 1);
    assert.equal(createTouchpadSettings().setSensitivity(9).changed, true);
    assert.deepEqual(applySensitivity(10, -20, 1.5), { dx: 15, dy: -30 });
    assert.deepEqual(applySensitivity(1, -1, 0.25), { dx: 0, dy: 0 });
});
