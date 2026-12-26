'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTouchPayload } = require('../server/product-session/touch5-session.cjs');

test('scroll payload accepts optional horizontal dx and keeps old vertical payloads identical', () => {
    assert.deepEqual(normalizeTouchPayload('scroll', { x: .5, y: .5, delta: 24 }), { x: .5, y: .5, delta: 24 });
    assert.deepEqual(normalizeTouchPayload('scroll', { x: .5, y: .5, delta: 0, dx: 24 }), { x: .5, y: .5, delta: 0, dx: 24 });
    assert.deepEqual(normalizeTouchPayload('scroll', { x: .5, y: .5, delta: -24, dx: -12 }), { x: .5, y: .5, delta: -24, dx: -12 });
    for (const bad of [
        { x: .5, y: .5, delta: 0 },
        { x: .5, y: .5, delta: 0, dx: 0 },
        { x: .5, y: .5, delta: 0, dx: 1201 },
        { x: .5, y: .5, delta: 1201 },
        { x: .5, y: .5, delta: 10, dx: .5 },
        { x: .5, y: .5, delta: 10, foo: 1 },
        { x: 2, y: .5, delta: 10 },
        { x: .5, y: .5, delta: 10, dx: '24' },
    ]) assert.equal(normalizeTouchPayload('scroll', bad), null);
});

test('web viewer has a live pointermove scroll pump, horizontal dx and inertial tail', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const assets = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server/webapp/ASSETS.json'), 'utf8'));
    const text = fs.readFileSync(path.join(__dirname, '..', 'server/webapp', assets.files['app.js']), 'utf8');
    assert.ok(text.includes("canvas.addEventListener('pointermove'"));
    assert.ok(text.includes('void pumpScroll()'));
    assert.ok(text.includes('startInertia()'));
    assert.ok(text.includes('const dy=Math.round(-py),dx=Math.round(-px)'));
    assert.ok(text.includes('await touch.perform(\'scroll\',payload)'));
    assert.ok(text.includes('Math.hypot(px,py)<3'));
    assert.equal(text.includes('if(touch.available(\'tap\'))canvas.style.touchAction=\'none\''), false);
    assert.ok(text.includes("['move','input']"));
    assert.ok(text.includes("['down','input']"));
    assert.ok(text.includes("['up','input']"));
    assert.ok(text.includes("['click','input']"));
    assert.ok(text.includes("['dclick','input']"));
    assert.ok(text.includes("['rclick','input']"));
    assert.ok(text.includes("['wheel','input']"));
    assert.ok(text.includes('padToggle=make('));
    assert.ok(text.includes('padPointerDown'));
    assert.ok(text.includes('padPointerMove'));
    assert.ok(text.includes('padPointerUp'));
    assert.ok(text.includes('padTapTimer=setTimeout'));
    assert.ok(text.includes('padLongTimer=setTimeout'));
    assert.ok(text.includes("padTwo=true"));
    assert.ok(text.includes('qfTouchpadPrefs.v1'));
    assert.ok(text.includes('padDragArmed'));
    assert.ok(text.includes('padSensitivity'));
    assert.ok(text.includes("padQueue.push({action:'rclick'"));
    assert.ok(text.includes("padQueue.push({action:'dclick'"));
    assert.ok(text.includes("padQueue.push({action:'click'"));
    assert.ok(text.includes("padQueue.push({action:'wheel'"));
    assert.ok(text.includes("padQueue.push({action:'down'"));
    assert.ok(text.includes("padQueue.push({action:'up'"));
});

test('touchpad protocol accepts relative move and left-button down/up only with valid payloads', () => {
    const { normalizeTouchPayload } = require('../server/product-session/touch5-session.cjs');
    assert.deepEqual(normalizeTouchPayload('move', { dx: 12, dy: -7 }), { dx: 12, dy: -7 });
    assert.deepEqual(normalizeTouchPayload('down', {}), {});
    assert.deepEqual(normalizeTouchPayload('up', {}), {});
    assert.deepEqual(normalizeTouchPayload('click', {}), {});
    assert.deepEqual(normalizeTouchPayload('dclick', {}), {});
    assert.deepEqual(normalizeTouchPayload('rclick', {}), {});
    assert.deepEqual(normalizeTouchPayload('wheel', { delta: -24, dx: 12 }), { delta: -24, dx: 12 });
    for (const bad of [
        { dx: 0, dy: 0 }, { dx: 1.5, dy: 0 }, { dx: 2001, dy: 0 }, { dx: 1 }, { dx: 1, dy: 0, x: 1 }, null,
    ]) assert.equal(normalizeTouchPayload('move', bad), null);
    assert.equal(normalizeTouchPayload('down', { button: 'left' }), null);
    assert.equal(normalizeTouchPayload('up', { button: 'left' }), null);
    assert.equal(normalizeTouchPayload('wheel', { delta: 0, dx: 0 }), null);
    assert.equal(normalizeTouchPayload('wheel', { delta: 1 }), null);
    assert.equal(normalizeTouchPayload('wheel', { delta: 1, dx: 0, x: .5 }), null);
    assert.equal(normalizeTouchPayload('click', { x: .5, y: .5 }), null);
});
