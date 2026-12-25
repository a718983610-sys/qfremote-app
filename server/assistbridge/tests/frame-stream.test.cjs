'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFrameStreamHub } = require('../src/frame-stream');
const { solidJpeg } = require('./helpers.cjs');

function frame(seq, { width = 32, height = 32, capturedAt = 100, dirtyRects = [] } = {}) {
    return { jpeg: solidJpeg(width, height, [10, 20, 30]), width, height, frameSeq: seq, capturedAt, complete: true, dirtyRects };
}

function setup(overrides = {}) {
    let now = 1000;
    const calls = { released: [], keyframes: [] };
    const tiers = {
        'tok-pro': { tier: 'pro', entitlementCurrent: true },
        'tok-ord': { tier: 'ordinary', entitlementCurrent: true },
        'tok-exp': { tier: 'pro', entitlementCurrent: false, code: 'ENTITLEMENT_EXPIRED' },
    };
    const hub = createFrameStreamHub({
        clock: () => now,
        authorize: ({ token }) => {
            const entry = tiers[token];
            return entry ? { ok: true, ...entry } : { ok: false, code: 'TOKEN_UNBOUND' };
        },
        release: (payload) => calls.released.push(payload),
        stallMs: 2000,
        revalidateMs: 0,
        ...overrides,
    });
    return { hub, calls, setNow: (v) => { now = v; }, tiers };
}

test('pro opens stream; ordinary fast is downgraded to snapshot; expired and unknown tokens fail closed', () => {
    const { hub } = setup();
    const pro = hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    assert.equal(pro.ok, true);
    assert.equal(pro.mode, 'stream');
    assert.equal(pro.downgraded, false);
    const ord = hub.open({ sessionId: 's2', deviceId: 'd2', generation: 1, token: 'tok-ord', mode: 'fast' });
    assert.equal(ord.ok, true);
    assert.equal(ord.mode, 'snapshot');
    assert.equal(ord.downgraded, true);
    assert.equal(ord.reason, 'ordinary-snapshot');
    assert.equal(hub.open({ sessionId: 's3', deviceId: 'd3', generation: 1, token: 'tok-exp', mode: 'stream' }).code, 'ENTITLEMENT_EXPIRED');
    assert.equal(hub.open({ sessionId: 's4', deviceId: 'd4', generation: 1, token: 'nope', mode: 'stream' }).code, 'TOKEN_UNBOUND');
    assert.equal(hub.open({ sessionId: 's5', deviceId: 'd5', generation: 1, token: 'tok-pro', mode: 'stream' }).ok, true);
});

test('authorization exceptions never open a session', () => {
    const hub = createFrameStreamHub({
        clock: () => 1,
        authorize: () => { throw new Error('db down'); },
        stallMs: 1000,
    });
    const result = hub.open({ sessionId: 's', deviceId: 'd', generation: 1, token: 't', mode: 'stream' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'AUTH_UNAVAILABLE');
    assert.equal(hub.stats().sessions, 0);
});

test('a complete matching JPEG publishes and wakes a sequence waiter, duplicates never advance', async () => {
    const { hub } = setup();
    hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    const waiting = hub.waitFrame('s1', 0, 1000);
    const accepted = hub.publish('s1', frame(1));
    assert.equal(accepted.accepted, true);
    const delivered = await waiting;
    assert.equal(delivered.frameSeq, 1);
    assert.equal(hub.publish('s1', frame(1)).reason, 'stale-frame');
    assert.equal(hub.publish('s1', frame(2)).accepted, true);
    assert.equal(hub.latest('s1', 1).frameSeq, 2);
    assert.equal(hub.latest('s1', 2), null);
});

test('a narrow strip or mismatched JPEG is refused as incomplete even if labelled complete', () => {
    const { hub } = setup();
    hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    const narrow = frame(1);
    narrow.jpeg = solidJpeg(8, 32, [1, 2, 3]);
    assert.equal(hub.publish('s1', narrow).reason, 'incomplete-frame');
    const noFlag = frame(2);
    delete noFlag.complete;
    assert.equal(hub.publish('s1', noFlag).reason, 'incomplete-frame');
});

test('waitFrame times out honestly and resolves closed sessions without hanging', async () => {
    const { hub } = setup();
    hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    const timeout = await hub.waitFrame('s1', 0, 120);
    assert.equal(timeout.timeout, true);
    assert.equal(timeout.code, 'FRAME_WAIT_TIMEOUT');
    const pending = hub.waitFrame('s1', 0, 1000);
    hub.close('s1', 'user-close');
    const closed = await pending;
    assert.equal(closed.closed, true);
    assert.equal(closed.code, 'SESSION_CLOSED');
});

test('stall is raised once from the frame clock and cleared by a newer frame', () => {
    const { hub, setNow } = setup();
    const events = [];
    hub.on('stalled', (e) => events.push(e));
    hub.on('recovered', (e) => events.push(e));
    hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    hub.publish('s1', frame(1));
    setNow(3000);
    hub.tick();
    hub.tick();
    assert.equal(events.filter((e) => e.code === 'FRAME_STALE').length, 1);
    hub.publish('s1', frame(2));
    assert.equal(events.at(-1).frameSeq, 2);
    assert.equal(events.at(-1).sessionId, 's1');
});

test('entitlement loss on recheck stops the stream, releases pressed state and wakes waiters', async () => {
    const { hub, calls, tiers, setNow } = setup({ revalidateMs: 500 });
    hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    hub.publish('s1', frame(1));
    hub.notePressed('s1', ['key:A', 'mouse:left']);
    const waiting = hub.waitFrame('s1', 1, 1000);
    tiers['tok-pro'] = { tier: 'pro', entitlementCurrent: false, code: 'ENTITLEMENT_EXPIRED' };
    setNow(2000);
    hub.tick();
    const outcome = await waiting;
    assert.equal(outcome.closed, true);
    assert.equal(outcome.code, 'ENTITLEMENT_EXPIRED');
    assert.equal(calls.released.length, 1);
    assert.deepEqual(calls.released[0].pressed, ['key:A', 'mouse:left']);
    assert.equal(hub.get('s1'), null);
});

test('a new generation replaces the old session, closes its waiters and never reuses its frames', async () => {
    const { hub, calls } = setup();
    hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    hub.publish('s1', frame(1));
    const pending = hub.waitFrame('s1', 1, 1000);
    const replacement = hub.open({ sessionId: 's1', deviceId: 'd1', generation: 2, token: 'tok-pro', mode: 'stream' });
    assert.equal(replacement.ok, true);
    assert.equal((await pending).closed, true);
    assert.equal(calls.released.at(-1).reason, 'generation-changed');
    assert.equal(hub.latest('s1', 0), null);
});

test('session views never expose the token', () => {
    const { hub } = setup();
    hub.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode: 'stream' });
    const text = JSON.stringify({ view: hub.get('s1'), all: hub.describe() });
    assert.equal(text.includes('tok-pro'), false);
});
