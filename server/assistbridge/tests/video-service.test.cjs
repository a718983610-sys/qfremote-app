'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createVideoService } = require('../src/video-service');
const { signReceipt, signAck } = require('../src/host-receipt');
const { solidJpeg, realCodec, rgba } = require('./helpers.cjs');

const KEY = Buffer.alloc(32, 3);

function tiles(width = 64, height = 64) {
    return {
        keyframe: { x: 0, y: 0, w: width, h: height, seq: 0, jpeg: solidJpeg(width, height, [200, 20, 20]) },
        delta: (seq = 1) => ({ x: 8, y: 8, w: width, h: height, seq, jpeg: solidJpeg(8, 8, [20, 20, 220]) }),
    };
}

function setup(overrides = {}) {
    let now = 1000;
    const calls = { hostOps: [], keyframes: [], releases: [], opened: [] };
    const tokens = {
        'tok-pro': { tier: 'pro', entitlementCurrent: true },
        'tok-ord': { tier: 'ordinary', entitlementCurrent: true },
    };
    let service;
    const sendHostOp = async (session, request) => {
        calls.hostOps.push(request);
        if (overrides.autoHost === false) return;
        const ack = { opId: request.opId, sessionId: session.sessionId, generation: session.generation, nonce: request.nonce, ackedAtMs: now };
        await service.onHostAck(session.sessionId, { ...ack, hmac: signAck(KEY, ack) });
        const receipt = {
            opId: request.opId,
            sessionId: session.sessionId,
            generation: session.generation,
            nonce: request.nonce,
            executed: true,
            executedAtMs: now,
            resultCode: 'OK',
        };
        await service.onHostReceipt(session.sessionId, { ...receipt, hmac: signReceipt(KEY, receipt) });
    };
    service = createVideoService({
        clock: () => now,
        authorize: ({ token }) => {
            const entry = tokens[token];
            return entry ? { ok: true, ...entry } : { ok: false, code: 'TOKEN_UNBOUND' };
        },
        codec: overrides.codec === undefined ? realCodec : overrides.codec,
        nativeEncoder: overrides.nativeEncoder,
        sendHostOp,
        requestKeyframe: (request) => calls.keyframes.push(request),
        releaseInput: (payload) => calls.releases.push(payload),
        receiptKey: overrides.receiptKey === undefined ? () => KEY : overrides.receiptKey,
        config: { enabled: true, staleMs: 2000, abortMs: 5000, receiptTtlMs: 500, ...overrides.config },
        onEvent: (event) => calls.opened.push(event),
    });
    return {
        service,
        calls,
        tokens,
        now: () => now,
        advance: (ms) => { now += ms; },
        openPro: (mode = 'stream') => service.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 'tok-pro', mode }),
    };
}

test('the gate is off by default: no stream, no token use, snapshot path untouched', () => {
    const service = createVideoService({
        authorize: () => ({ ok: true, tier: 'pro', entitlementCurrent: true }),
        codec: realCodec,
    });
    assert.deepEqual(service.open({ sessionId: 's1', deviceId: 'd1', generation: 1, token: 't', mode: 'stream' }), { ok: false, code: 'VIDEO_STREAM_DISABLED' });
    assert.equal(service.onTile('s1', tiles().keyframe).code, 'VIDEO_STREAM_DISABLED');
    assert.equal(service.config.enabled, false);
});

test('pro stream accepts real keyframe and delta tiles, publishes only complete frames', async () => {
    const h = setup();
    const opened = h.openPro();
    assert.equal(opened.ok, true);
    assert.equal(opened.mode, 'stream');
    const t = tiles();
    const first = h.service.onTile('s1', t.keyframe);
    assert.equal(first.accepted, true);
    const frame = h.service.hub.latest('s1', 0);
    assert.equal(frame.width, 64);
    assert.equal(frame.codec, 'jpeg');
    assert.equal(frame.frameSeq, 1);
    assert.equal(h.service.onTile('s1', t.delta(1)).accepted, true);
    assert.equal(h.service.hub.latest('s1', 0).frameSeq, 2);
    const waited = await h.service.hub.waitFrame('s1', 1, 100);
    assert.equal(waited.frameSeq, 2);
});

test('ordinary fast stream is served as snapshot and cannot run a fast batch', async () => {
    const h = setup();
    const opened = h.service.open({ sessionId: 's2', deviceId: 'd2', generation: 1, token: 'tok-ord', mode: 'fast' });
    assert.equal(opened.ok, true);
    assert.equal(opened.mode, 'snapshot');
    assert.equal(opened.reason, 'ordinary-snapshot');
    const batch = await h.service.runBatch('s2', {
        batchId: 'b1', generation: 1, mode: 'fast', tier: 'ordinary', entitlementCurrent: true,
        actions: [{ opId: 'a1', kind: 'click' }],
    });
    assert.equal(batch.code, 'ENTITLEMENT_REQUIRED');
});

test('no codec means snapshot-only, and a missing receipt channel never confirms a batch', async () => {
    const h = setup({ codec: null });
    const opened = h.openPro();
    assert.equal(opened.mode, 'snapshot');
    assert.equal(opened.reason, 'codec-unavailable');
    assert.equal(h.service.onTile('s1', tiles().keyframe).code, 'NO_CODEC');

    const h2 = setup({ receiptKey: null });
    h2.openPro();
    h2.service.onTile('s1', tiles().keyframe);
    const result = await h2.service.runBatch('s1', {
        batchId: 'b1', generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true,
        actions: [{ opId: 'a1', kind: 'click' }],
    });
    assert.equal(result.outcome, 'unconfirmed');
    assert.equal(result.ok, false);
});

test('a verified receipt and independent ACK confirm a batch; pressed keys are visible', async () => {
    const h = setup();
    h.openPro();
    h.service.onTile('s1', tiles().keyframe);
    const result = await h.service.runBatch('s1', {
        batchId: 'b1', generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true,
        actions: [{ opId: 'a1', kind: 'key', payload: { key: 'A', action: 'down' } }],
    });
    assert.equal(result.outcome, 'confirmed');
    assert.equal(result.actions[0].status, 'EXECUTED');
    assert.deepEqual(h.service.status().batch[0].pressed, ['key:A']);
});

test('without a host sender, batch commands stay unconfirmed even when transmitted', async () => {
    const h = setup({ autoHost: false });
    h.openPro();
    h.service.onTile('s1', tiles().keyframe);
    const result = await h.service.runBatch('s1', {
        batchId: 'b1', generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true,
        actions: [{ opId: 'a1', kind: 'click' }],
    });
    assert.equal(result.outcome, 'unconfirmed');
    assert.equal(result.actions[0].status, 'SENT_UNCONFIRMED');
});

test('revoke stops the stream, releases pressed state and keeps physical verification false', async () => {
    const h = setup();
    h.openPro();
    h.service.onTile('s1', tiles().keyframe);
    const pressed = await h.service.runBatch('s1', {
        batchId: 'b1', generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true,
        actions: [{ opId: 'a1', kind: 'key', payload: { key: 'CTRL', action: 'down' } }],
    });
    assert.equal(pressed.outcome, 'confirmed');
    h.service.revoke('s1', 'ENTITLEMENT_REVOKED');
    assert.equal(h.calls.releases.length, 1);
    assert.equal(h.calls.releases[0].physicalReleaseVerified, false);
    assert.deepEqual(h.calls.releases[0].pressed, ['key:CTRL']);
    assert.equal(h.service.hub.get('s1'), null);
});

test('a stalled stream requests a keyframe and abort ends with FRAME_STALE, not a silent hang', () => {
    const h = setup({ config: { staleMs: 100, abortMs: 250 } });
    h.openPro();
    h.service.onTile('s1', tiles().keyframe);
    h.advance(150);
    h.service.tick();
    assert.equal(h.calls.keyframes.at(-1).reason, 'stalled');
    h.advance(200);
    h.service.tick();
    assert.equal(h.service.hub.get('s1'), null);
    assert.equal(h.calls.releases.length, 1);
    assert.equal(h.calls.releases[0].reason, 'no-new-frame');
});

test('native encoder output flows through with provenance while the kernel stays unclaimed', () => {
    const native = {
        provenance: 'qfcore-build-2026.12-native-h264',
        encode: () => ({ ok: true, codec: 'h264', data: Buffer.from([0, 0, 0, 1, 7]) }),
    };
    const h = setup({ nativeEncoder: native });
    h.openPro();
    const result = h.service.onTile('s1', tiles().keyframe);
    assert.equal(result.accepted, true);
    const frame = h.service.hub.latest('s1', 0);
    assert.equal(frame.codec, 'h264');
    assert.equal(frame.encodingSource, 'qfcore-native');
    assert.equal(h.service.status().kernelConnected, false);
    assert.equal(h.service.status().nativeProbe.available, true);
});

test('an unprovenanced native encoder degrades to JPEG tiles with a reason', () => {
    const native = { encode: () => ({ ok: true, codec: 'h264', data: Buffer.from([1]) }) };
    const h = setup({ nativeEncoder: native });
    h.openPro();
    h.service.onTile('s1', tiles().keyframe);
    const frame = h.service.hub.latest('s1', 0);
    assert.equal(frame.codec, 'jpeg');
    assert.equal(h.service.status().nativeProbe.reason, 'native-provenance-unverified');
});

test('revalidation loss closes an active stream before more frames are served', () => {
    const h = setup({ config: { revalidateMs: 100 } });
    h.openPro();
    h.service.onTile('s1', tiles().keyframe);
    h.tokens['tok-pro'] = { tier: 'pro', entitlementCurrent: false, code: 'ENTITLEMENT_EXPIRED' };
    h.advance(200);
    h.service.tick();
    assert.equal(h.service.hub.get('s1'), null);
    assert.equal(h.calls.releases.length, 1);
});
