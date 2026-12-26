'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTouchpadRecognizer } = require('../server/product-session/touchpad-gestures.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fixture(extra = {}) {
    const actions = [];
    const r = createTouchpadRecognizer({ onAction: (a) => actions.push(a), tapMs: 20, longMs: 35, twoFingerTapMs: 30, moveThreshold: 3, ...extra });
    return { r, actions };
}

test('single finger movement emits relative move as soon as the threshold is crossed (not on up)', () => {
    const { r, actions } = fixture();
    r.down(1, 100, 100, 0);
    r.move(1, 101, 100, 1);
    assert.deepEqual(actions, []);
    r.move(1, 105, 100, 2);
    assert.deepEqual(actions, [{ action: 'move', dx: 5, dy: 0 }]);
    r.up(1, 105, 100, 3);
    r.cancel();
});

test('single tap is emitted after the double-tap window; double tap emits double without a preceding tap', async () => {
    const { r, actions } = fixture();
    r.down(1, 10, 10, 0); r.up(1, 10, 10, 1);
    await sleep(40);
    assert.deepEqual(actions, [{ action: 'click' }]);
    actions.length = 0;
    r.down(1, 10, 10, 0); r.up(1, 10, 10, 1);
    r.down(1, 11, 11, 5); r.up(1, 11, 11, 6);
    await sleep(40);
    assert.deepEqual(actions, [{ action: 'dclick' }]);
});

test('long press emits right click and two-finger movement emits horizontal/vertical scroll', () => {
    const { r, actions } = fixture();
    r.down(1, 20, 20, 0);
    return sleep(45).then(() => {
        assert.deepEqual(actions, [{ action: 'rclick' }]);
        r.up(1, 20, 20, 46);
        actions.length = 0;
        r.down(1, 100, 100, 0); r.down(2, 120, 100, 0);
        r.move(1, 110, 90, 1); r.move(2, 130, 90, 1);
        assert.ok(actions.some((a) => a.action === 'wheel'));
        const sc = actions.find((a) => a.action === 'wheel');
        assert.equal(sc.delta > 0, true); assert.equal(sc.dx < 0, true);
        r.cancel();
    });
});

test('two-finger tap emits right click and a one-finger drag never becomes a tap', async () => {
    const { r, actions } = fixture();
    r.down(1, 50, 50, 0); r.down(2, 70, 50, 1);
    r.up(1, 50, 50, 5); r.up(2, 70, 50, 6);
    assert.deepEqual(actions, [{ action: 'rclick' }]);
    actions.length = 0;
    r.down(1, 0, 0, 0); r.move(1, 10, 0, 1); r.up(1, 10, 0, 2);
    await sleep(30);
    assert.deepEqual(actions.map((a) => a.action), ['move']);
});
