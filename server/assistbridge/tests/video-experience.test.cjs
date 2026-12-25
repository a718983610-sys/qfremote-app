'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createVideoService, EXPERIENCE_PROFILES, resolveConfig } = require('../src/video-service');
const { createVideoHttpAdapter } = require('../src/video-http');
const { createReconnectPolicy, evaluateResume, RETRYABLE_CODES } = require('../src/video-reconnect');
const { signReceipt, signAck } = require('../src/host-receipt');
const { solidJpeg, realCodec } = require('./helpers.cjs');

const KEY = Buffer.alloc(32, 11);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keyframeTile = (seq = 0, w = 32, h = 32) => ({ x: 0, y: 0, w, h, seq, jpeg: solidJpeg(w, h, [120, 120, 120]) });
const deltaTile = (seq, w = 32, h = 32) => ({ x: 4, y: 4, w, h, seq, jpeg: solidJpeg(8, 8, [30, 60, 220]) });

function makeService(options = {}) {
    const { config = {}, realClock = false, autoHost = true } = options;
    let fakeNow = 1000;
    const clock = realClock ? Date.now : () => fakeNow;
    const counters = { encodes: 0 };
    const calls = { keyframes: [], releases: [], hostOps: [] };
    const tokens = {
        'tok-pro': { tier: 'pro', entitlementCurrent: true, deviceId: 'device-1' },
        'tok-ord': { tier: 'ordinary', entitlementCurrent: true, deviceId: 'device-1' },
        'tok-exp': { tier: 'pro', entitlementCurrent: false, code: 'ENTITLEMENT_EXPIRED', deviceId: 'device-1' },
    };
    const codec = options.codec === undefined ? {
        decode: realCodec.decode,
        encode: (frame, quality) => { counters.encodes += 1; return realCodec.encode(frame, quality); },
    } : options.codec;
    let service;
    const sendHostOp = async (session, request) => {
        calls.hostOps.push(request);
        if (!autoHost) return;
        const at = clock();
        const ack = { opId: request.opId, sessionId: session.sessionId, generation: session.generation, nonce: request.nonce, ackedAtMs: at };
        await service.onHostAck(session.sessionId, { ...ack, hmac: signAck(KEY, ack) });
        const receipt = {
            opId: request.opId, sessionId: session.sessionId, generation: session.generation,
            nonce: request.nonce, executed: true, executedAtMs: at, resultCode: 'OK',
        };
        await service.onHostReceipt(session.sessionId, { ...receipt, hmac: signReceipt(KEY, receipt) });
    };
    service = createVideoService({
        clock,
        authorize: ({ token, deviceId }) => {
            const entry = tokens[token];
            if (!entry) return { ok: false, code: 'TOKEN_UNBOUND' };
            if (entry.deviceId !== deviceId) return { ok: false, code: 'TOKEN_MISMATCH' };
            return { ok: true, ...entry };
        },
        codec,
        sendHostOp,
        requestKeyframe: (request) => calls.keyframes.push(request),
        releaseInput: (payload) => calls.releases.push(payload),
        receiptKey: options.receiptKey === undefined ? () => KEY : options.receiptKey,
        config: { enabled: true, frameAfterWaitMs: 0, receiptTtlMs: 1000, revalidateMs: 0, ...config },
        onEvent: options.onEvent,
    });
    return {
        service, calls, counters, tokens,
        advance: (ms) => { fakeNow += ms; },
        now: () => clock(),
        openPro: (sessionId = 's1', generation = 1) => service.open({ sessionId, deviceId: 'device-1', generation, token: 'tok-pro', mode: 'stream' }),
    };
}

function fakeRes(firstWriteReturnsFalse = false) {
    const res = new EventEmitter();
    res.writableEnded = false;
    res.status = null;
    res.headers = null;
    res.writes = [];
    res.body = '';
    res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
    res.write = (chunk) => {
        res.writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        if (firstWriteReturnsFalse && res.writes.length === 1) return false;
        return true;
    };
    res.end = (chunk) => { if (chunk) res.body += chunk.toString(); res.writableEnded = true; };
    return res;
}

function fakeReq(method, url, token = 'tok-pro') {
    return Object.assign(new EventEmitter(), {
        method,
        url,
        headers: token ? { authorization: `Bearer ${token}` } : {},
    });
}

test('experience profiles resolve explicitly; legacy stays the default synchronous profile', () => {
    assert.equal(resolveConfig({}).framePacingMs, 0);
    assert.equal(resolveConfig({ experience: 'responsive' }).framePacingMs, 8);
    assert.equal(resolveConfig({ experience: 'balanced' }).framePacingMs, 16);
    assert.equal(resolveConfig({ experience: 'eco' }).framePacingMs, 33);
    assert.equal(resolveConfig({ experience: 'balanced' }).requestKeyframeOnOpen, true);
    assert.equal(resolveConfig({ experience: 'balanced', framePacingMs: 5 }).framePacingMs, 5);
    assert.equal(resolveConfig({ experience: 'balanced' }).enabled, false);
    assert.throws(() => resolveConfig({ experience: 'turbo' }), /unknown experience profile/);
    const h = makeService({ config: { experience: 'responsive' } });
    assert.equal(h.service.config.profile, 'responsive');
    assert.equal(h.service.status().experience.profile, 'responsive');
    assert.equal(Object.isFrozen(EXPERIENCE_PROFILES.balanced), true);
});

test('paced stream coalesces a burst of deltas into one complete encode and tick() flushes when due', () => {
    const h = makeService({ config: { framePacingMs: 200 } });
    assert.equal(h.openPro().ok, true);
    const first = h.service.onTile('s1', keyframeTile(0));
    assert.equal(first.accepted, true);
    assert.equal(h.counters.encodes, 1);
    let queued = 0;
    for (let seq = 1; seq <= 20; seq += 1) {
        const result = h.service.onTile('s1', deltaTile(seq));
        assert.equal(result.accepted, true);
        if (result.queued) queued += 1;
    }
    assert.equal(queued, 20);
    assert.equal(h.counters.encodes, 1, 'no full-frame encode per delta');
    const pending = h.service.health('s1');
    assert.equal(pending.pendingDeltas, 1);
    assert.equal(pending.flushScheduled, true);
    assert.equal(pending.encodeCount, 1);
    h.advance(200);
    h.service.tick();
    const health = h.service.health('s1');
    assert.equal(health.pendingDeltas, 0);
    assert.equal(health.encodeCount, 2);
    assert.equal(health.publishedFrames, 2);
    assert.equal(health.coalescedTiles, 19, '19 of 20 deltas shared one complete frame encode');
    assert.equal(health.frameSeq, 21);
    assert.equal(h.service.hub.latest('s1', 0).frameSeq, 21);
    const last = h.service.hub.latest('s1', 0);
    assert.equal(last.width, 32);
    assert.equal(last.height, 32);
    assert.equal(last.codec, 'jpeg');
});

test('flush() drains buffered deltas deterministically and then becomes a no-op', () => {
    const h = makeService({ config: { framePacingMs: 100000 } });
    assert.equal(h.openPro().ok, true);
    assert.equal(h.service.onTile('s1', keyframeTile(0)).accepted, true);
    assert.equal(h.counters.encodes, 1);
    for (let seq = 1; seq <= 9; seq += 1) assert.equal(h.service.onTile('s1', deltaTile(seq)).queued, true);
    assert.equal(h.counters.encodes, 1);
    const forced = h.service.flush('s1');
    assert.equal(forced.accepted, true);
    assert.equal(forced.frameSeq, 10);
    assert.equal(h.counters.encodes, 2);
    assert.equal(h.service.health('s1').coalescedTiles, 8, '8 of 9 deltas shared one complete frame encode');
    assert.equal(h.service.health('s1').flushScheduled, false);
    assert.equal(h.service.flush('s1'), null);
    assert.equal(h.counters.encodes, 2);
});

test('experience profiles request a keyframe on stream open and after a rejected tile, rate limited', () => {
    const h = makeService({ config: { experience: 'balanced' } });
    assert.equal(h.openPro().ok, true);
    assert.equal(h.calls.keyframes.length, 1);
    assert.equal(h.calls.keyframes[0].reason, 'session-open');
    const narrow = { x: 0, y: 0, w: 32, h: 32, seq: 0, jpeg: solidJpeg(8, 32, [1, 2, 3]) };
    const rejected = h.service.onTile('s1', narrow);
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.reason, 'no-baseline');
    assert.equal(h.calls.keyframes.length, 1, 'throttled within the gap window');
    h.advance(600);
    assert.equal(h.service.onTile('s1', { ...narrow, seq: 1 }).accepted, false);
    assert.equal(h.calls.keyframes.length, 2);
    assert.equal(h.calls.keyframes[1].reason, 'tile-rejected:no-baseline');
    const ordinary = h.service.open({ sessionId: 's2', deviceId: 'device-1', generation: 1, token: 'tok-ord', mode: 'stream' });
    assert.equal(ordinary.mode, 'snapshot');
    assert.equal(h.calls.keyframes.length, 2);
    const legacy = makeService({});
    legacy.openPro();
    assert.equal(legacy.calls.keyframes.length, 0);
});

test('reconnect policy backs off exponentially with jitter, caps attempts and stops on terminal codes', () => {
    const p = createReconnectPolicy({ baseDelayMs: 250, maxDelayMs: 2000, factor: 2, jitter: 0.2, maxAttempts: 4, random: () => 0 });
    const delays = [];
    for (let i = 0; i < 4; i += 1) {
        const decision = p.decide({ code: 'TRANSPORT_DOWN' });
        assert.equal(decision.action, 'retry');
        delays.push(decision.delayMs);
    }
    assert.deepEqual(delays, [200, 400, 800, 1600]);
    const exhausted = p.decide({ code: 'TRANSPORT_DOWN' });
    assert.equal(exhausted.action, 'stop');
    assert.equal(exhausted.reason, 'attempts-exhausted');
    p.onConnected();
    assert.equal(p.decide({ code: 'NETWORK_LOST' }).delayMs, 200);

    const mid = createReconnectPolicy({ baseDelayMs: 250, maxDelayMs: 2000, factor: 2, jitter: 0.2, maxAttempts: 6, random: () => 0.5 });
    assert.deepEqual([1, 2, 3, 4, 5].map(() => mid.decide({ code: 'FRAME_STALE' }).delayMs), [250, 500, 1000, 2000, 2000]);

    for (const code of ['ENTITLEMENT_EXPIRED', 'ENTITLEMENT_REVOKED', 'TOKEN_MISMATCH', 'SESSION_REPLACED', 'PAUSED_BY_USER', 'WEIRD']) {
        const q = createReconnectPolicy({ random: () => 0.5 });
        const decision = q.decide({ code });
        assert.equal(decision.action, 'stop', code);
        assert.equal(q.decide({ code: 'TRANSPORT_DOWN' }).action, 'stop', 'stop is sticky until onConnected');
    }
    const explicit = createReconnectPolicy();
    assert.equal(explicit.decide({ code: 'TRANSPORT_DOWN', explicit: true }).reason, 'explicit-stop');
    assert.equal(RETRYABLE_CODES.includes('FRAME_STALE'), true);
});

test('resume requires the same binding, owner consent, a valid ticket and current unexpired entitlement', () => {
    const facts = {
        accountMatch: true, deviceMatch: true, ownerConsent: true, ticketValid: true,
        entitlementCurrent: true, expiresAtMs: 2000,
    };
    assert.deepEqual(evaluateResume(facts, 1000), { ok: true, needsKeyframe: true });
    assert.equal(evaluateResume(null).ok, false);
    assert.equal(evaluateResume({ ...facts, explicit: true }).code, 'EXPLICIT_STOP');
    assert.equal(evaluateResume({ ...facts, revoked: true }).code, 'REVOKED');
    assert.equal(evaluateResume({ ...facts, deviceMatch: false }).code, 'BINDING_CHANGED');
    assert.equal(evaluateResume({ ...facts, accountMatch: false }).code, 'BINDING_CHANGED');
    assert.equal(evaluateResume({ ...facts, ownerConsent: false }).code, 'CONSENT_MISSING');
    assert.equal(evaluateResume({ ...facts, ticketValid: false }).code, 'TOKEN_INVALID');
    assert.equal(evaluateResume({ ...facts, pausedByUser: true }).code, 'PAUSED_BY_USER');
    assert.equal(evaluateResume({ ...facts, entitlementCurrent: false }).code, 'ENTITLEMENT_REQUIRED');
    assert.equal(evaluateResume({ ...facts, expiresAtMs: 1000 }, 1000).code, 'ENTITLEMENT_EXPIRED');
    assert.equal(evaluateResume({ ...facts, expiresAtMs: undefined }).code, 'ENTITLEMENT_EXPIRED');
});

test('service.reconnect starts a new generation epoch: waiters close, old pixels/watermark are gone, seq restarts', async () => {
    const h = makeService({});
    assert.equal(h.openPro().ok, true);
    assert.equal(h.service.onTile('s1', keyframeTile(0)).accepted, true);
    assert.equal(h.service.onTile('s1', deltaTile(1)).accepted, true);
    assert.equal(h.service.hub.latest('s1', 0).frameSeq, 2);
    const pending = h.service.hub.waitFrame('s1', 2, 1000);
    const resumed = h.service.reconnect({ sessionId: 's1', deviceId: 'device-1', generation: 2, token: 'tok-pro', mode: 'stream' });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.generation, 2);
    assert.equal(resumed.mode, 'stream');
    assert.equal(resumed.reconnect, true);
    assert.equal(resumed.needsKeyframe, true);
    assert.equal((await pending).closed, true);
    assert.equal((await pending).code, 'SESSION_REPLACED');
    assert.equal(h.service.hub.latest('s1', 0), null);
    assert.equal(h.calls.keyframes.at(-1).reason, 'reconnect');
    const accepted = h.service.onTile('s1', keyframeTile(0));
    assert.equal(accepted.accepted, true, 'seq restarted in the new generation');
    assert.equal(h.service.hub.latest('s1', 0).frameSeq, 1);
    assert.equal(h.service.health('s1').generation, 2);
    const mismatch = h.service.reconnect({ sessionId: 's1', deviceId: 'device-2', generation: 3, token: 'tok-pro', mode: 'stream' });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, 'DEVICE_MISMATCH');
});

test('health() reports frame age, coalescing, encode cost, queues and slow-consumer drops', () => {
    const h = makeService({});
    assert.deepEqual(h.service.health('missing'), { ok: false, code: 'SESSION_NOT_FOUND' });
    assert.equal(h.openPro().ok, true);
    assert.equal(h.service.health('s1').frameSeq, null);
    h.service.onTile('s1', keyframeTile(0));
    let health = h.service.health('s1');
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'stream');
    assert.equal(health.frameSeq, 1);
    assert.equal(health.frameAgeMs, 0);
    assert.equal(health.encodeCount, 1);
    assert.equal(health.publishedFrames, 1);
    assert.equal(health.profile, 'legacy');
    assert.equal(health.framePacingMs, 0);
    h.advance(120);
    assert.equal(h.service.health('s1').frameAgeMs, 120);
    h.service.hub.noteConsumerDrop('s1', 3);
    health = h.service.health('s1');
    assert.equal(health.droppedFrames, 3);
    assert.equal(h.service.hub.stats().droppedFrames, 3);
    h.service.close('s1', 'user-close');
    assert.deepEqual(h.service.health('s1'), { ok: false, code: 'SESSION_NOT_FOUND' });
});

test('dispose releases sessions, clears pending flush timers and refuses further work', () => {
    const h = makeService({ config: { framePacingMs: 100000 } });
    assert.equal(h.openPro().ok, true);
    h.service.onTile('s1', keyframeTile(0));
    h.service.onTile('s1', deltaTile(1));
    assert.equal(h.service.health('s1').flushScheduled, true);
    h.service.dispose();
    assert.equal(h.service.hub.get('s1'), null);
    assert.equal(h.service.status().disposed, true);
    assert.equal(h.calls.releases.length, 1);
    assert.equal(h.service.health('s1').ok, false);
    assert.equal(h.service.onTile('s1', keyframeTile(0)).code, 'NO_CODEC');
    h.service.tick();
    assert.equal(h.service.open({ sessionId: 's1', deviceId: 'device-1', generation: 1, token: 'tok-pro', mode: 'stream' }).code, 'SERVICE_DISPOSED');
    h.service.dispose();
});

test('HTTP stream honours backpressure: stale queued frames are dropped, newest delivered, drops visible in health', async () => {
    const h = makeService({});
    assert.equal(h.openPro().ok, true);
    h.service.onTile('s1', keyframeTile(0));
    const adapter = createVideoHttpAdapter({ service: h.service, ticker: false, heartbeatMs: 60000, clock: () => h.now() });
    const res = fakeRes(true);
    const req = fakeReq('GET', '/session/s1/stream?format=ndjson');
    await adapter.handle(req, res);
    assert.equal(res.status, 200);
    assert.equal(res.writes.length, 1, 'initial frame written, socket reports backpressure');
    assert.equal(adapter.stats().activeStreams, 1);
    h.service.onTile('s1', deltaTile(1));
    h.service.onTile('s1', deltaTile(2));
    assert.equal(adapter.stats().droppedFrames, 1);
    assert.equal(h.service.health('s1').droppedFrames, 1);
    assert.equal(res.writes.length, 1, 'no write while backpressured');
    res.emit('drain');
    assert.equal(res.writes.length, 2);
    const text = res.writes.map((chunk) => chunk.toString('utf8')).join('');
    const lines = text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].frameSeq, 1);
    assert.equal(lines[1].frameSeq, 3, 'newest frame delivered after drain, not the dropped middle one');
    const healthRes = fakeRes();
    await adapter.handle(fakeReq('GET', '/session/s1/health'), healthRes);
    assert.equal(healthRes.status, 200);
    const healthBody = JSON.parse(healthRes.body);
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.droppedFrames, 1);
    assert.equal(healthBody.frameSeq, 3);
    req.emit('close');
    assert.equal(adapter.stats().activeStreams, 0);
    adapter.close();
});
