'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createVideoService } = require('../src/video-service');
const { createFrameWatchdog } = require('../src/frame-watchdog');
const { createHostSender } = require('../src/host-sender');
const { createReceiptChannel, signReceipt, signAck } = require('../src/host-receipt');
const { solidJpeg, realCodec } = require('./helpers.cjs');

const KEY = Buffer.alloc(32, 4);

function serviceWith(overrides = {}) {
    let now = 1000;
    let service;
    const tokens = {
        'tok-pro': { tier: 'pro', entitlementCurrent: true, deviceId: 'device-1' },
        'tok-ord': { tier: 'ordinary', entitlementCurrent: true, deviceId: 'device-1' },
        'tok-exp': { tier: 'pro', entitlementCurrent: false, code: 'ENTITLEMENT_EXPIRED', deviceId: 'device-1' },
    };
    const calls = { releases: [], hostOps: [] };
    const sendHostOp = async (session, request) => {
        calls.hostOps.push(request);
        if (overrides.gate && !overrides.gateOpened) { await overrides.gate; }
        const ack = { opId: request.opId, sessionId: session.sessionId, generation: session.generation, nonce: request.nonce, ackedAtMs: now };
        await service.onHostAck(session.sessionId, { ...ack, hmac: signAck(KEY, ack) });
        const receipt = { opId: request.opId, sessionId: session.sessionId, generation: session.generation, nonce: request.nonce, executed: true, executedAtMs: now, resultCode: 'OK' };
        await service.onHostReceipt(session.sessionId, { ...receipt, hmac: signReceipt(KEY, receipt) });
    };
    service = createVideoService({
        clock: () => now,
        authorize: ({ token, deviceId }) => {
            const entry = tokens[token];
            if (!entry) return { ok: false, code: 'TOKEN_UNBOUND' };
            if (entry.deviceId !== deviceId) return { ok: false, code: 'TOKEN_MISMATCH' };
            return { ok: true, ...entry };
        },
        codec: overrides.codec === undefined ? realCodec : overrides.codec,
        sendHostOp,
        receiptKey: overrides.receiptKey === undefined ? () => KEY : overrides.receiptKey,
        releaseInput: (payload) => calls.releases.push(payload),
        config: { enabled: true, stallMs: 100, abortMs: 250, revalidateMs: 0, receiptTtlMs: 500, ...overrides.config },
    });
    return {
        service,
        calls,
        tokens,
        advance: (ms) => { now += ms; },
        now: () => now,
        openPro: (deviceId = 'device-1') => service.open({ sessionId: 's1', deviceId, generation: 1, token: 'tok-pro', mode: 'stream' }),
    };
}

test('negative: a narrow strip is never accepted as a complete frame by the stream hub', () => {
    const h = serviceWith();
    h.openPro();
    const rejected = h.service.onTile('s1', { x: 0, y: 0, w: 64, h: 64, seq: 0, jpeg: solidJpeg(8, 64, [1, 2, 3]) });
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.code, 'COMPOSITE_REJECTED');
    assert.equal(h.service.hub.latest('s1', 0), null);
});

test('negative: older frames never advance a session and stop/recover requires a newer frame', () => {
    const h = serviceWith();
    h.openPro();
    h.service.onTile('s1', { x: 0, y: 0, w: 32, h: 32, seq: 5, jpeg: solidJpeg(32, 32, [10, 10, 10]) });
    assert.equal(h.service.onTile('s1', { x: 0, y: 0, w: 32, h: 32, seq: 4, jpeg: solidJpeg(32, 32, [20, 20, 20]) }).accepted, false);
    assert.equal(h.service.hub.latest('s1', 0).frameSeq, 6);
});

test('negative: wrong device token cannot open, and expired entitlement cannot open a stream', () => {
    const h = serviceWith();
    const wrong = h.service.open({ sessionId: 's9', deviceId: 'device-2', generation: 1, token: 'tok-pro', mode: 'stream' });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.code, 'TOKEN_MISMATCH');
    const expired = h.service.open({ sessionId: 's8', deviceId: 'device-1', generation: 1, token: 'tok-exp', mode: 'stream' });
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'ENTITLEMENT_EXPIRED');
});

test('negative: two batches never interleave on one session', async () => {
    let releaseGate;
    const gate = new Promise((resolve) => { releaseGate = resolve; });
    const h = serviceWith({ gate });
    h.openPro();
    h.service.onTile('s1', { x: 0, y: 0, w: 32, h: 32, seq: 0, jpeg: solidJpeg(32, 32, [9, 9, 9]) });
    const base = { generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true, timeoutMs: 2000, actions: [{ opId: 'a1', kind: 'click' }] };
    const first = h.service.runBatch('s1', { ...base, batchId: 'batch-a' });
    await new Promise((resolve) => setImmediate(resolve));
    const second = await h.service.runBatch('s1', { ...base, batchId: 'batch-b', actions: [{ opId: 'b1', kind: 'click' }] });
    assert.equal(second.code, 'BATCH_ALREADY_ACTIVE');
    releaseGate();
    const confirmed = await first;
    assert.equal(confirmed.outcome, 'confirmed');
    const third = await h.service.runBatch('s1', { ...base, batchId: 'batch-c', actions: [{ opId: 'c1', kind: 'click' }] });
    assert.equal(third.outcome, 'confirmed');
});

test('negative: a duplicate host operation is executed once and replayed from receipt cache', async () => {
    let now = 1000;
    const transport = {
        handlers: new Map(),
        sent: [],
        on(type, handler) { this.handlers.set(type, handler); return () => this.handlers.delete(type); },
        async send(type, payload) { this.sent.push({ type, payload }); },
    };
    const channel = createReceiptChannel({ clock: () => now, key: KEY, sessionId: 's', generation: 1, ttlMs: 500 });
    let injected = 0;
    const sender = createHostSender({
        clock: () => now,
        transport,
        sharedSecret: KEY,
        sessionId: 's',
        generation: 1,
        injectInput: async () => { injected += 1; return { executed: true, executedAtMs: now, resultCode: 'OK' }; },
    });
    sender.install();
    const issued = channel.issue({ opId: 'op-dup', kind: 'click' });
    await transport.handlers.get('qfHostOp')(issued.request);
    await transport.handlers.get('qfHostOp')(issued.request);
    assert.equal(injected, 1);
    assert.equal(transport.sent.filter((m) => m.type === 'qfHostReceipt').length, 2);
});

test('negative: a stop is followed by recovery only on a newer frame, not on a duplicate', () => {
    let now = 0;
    const wd = createFrameWatchdog({ clock: () => now, staleMs: 100, abortMs: 300, keyframeRetryMs: 50, onEvent: () => {} });
    wd.noteFrame({ frameSeq: 1 });
    now = 150;
    wd.tick();
    assert.equal(wd.state().stalled, true);
    assert.equal(wd.noteFrame({ frameSeq: 1 }), false);
    now = 160;
    assert.equal(wd.noteFrame({ frameSeq: 2 }), true);
    assert.equal(wd.state().stalled, false);
    now = 1000;
    wd.tick();
    assert.equal(wd.state().aborted, false);
});

test('negative: revoke and expiry stop the session and request release without claiming physical keys', async () => {
    const h = serviceWith({ config: { revalidateMs: 100 } });
    h.openPro();
    h.service.onTile('s1', { x: 0, y: 0, w: 32, h: 32, seq: 0, jpeg: solidJpeg(32, 32, [7, 7, 7]) });
    await h.service.runBatch('s1', {
        batchId: 'b1', generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true,
        actions: [{ opId: 'a1', kind: 'key', payload: { key: 'SHIFT', action: 'down' } }],
    });
    h.tokens['tok-pro'] = { tier: 'pro', entitlementCurrent: false, code: 'ENTITLEMENT_EXPIRED', deviceId: 'device-1' };
    h.advance(16000);
    h.service.tick();
    assert.equal(h.service.hub.get('s1'), null);
    assert.equal(h.calls.releases.length, 1);
    assert.equal(h.calls.releases[0].physicalReleaseVerified, false);
    assert.deepEqual(h.calls.releases[0].pressed, ['key:SHIFT']);
});

test('negative: ordinary snapshot cannot be upgraded to a fast batch through request fields', async () => {
    const h = serviceWith();
    const opened = h.service.open({ sessionId: 's2', deviceId: 'device-1', generation: 1, token: 'tok-ord', mode: 'snapshot' });
    assert.equal(opened.mode, 'snapshot');
    const result = await h.service.runBatch('s2', {
        batchId: 'b1', generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true,
        actions: [{ opId: 'a1', kind: 'click' }],
    });
    assert.equal(result.code, 'ENTITLEMENT_REQUIRED');
    assert.equal(h.calls.hostOps.length, 0);
});
