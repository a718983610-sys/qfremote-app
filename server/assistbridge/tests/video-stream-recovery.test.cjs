'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createVideoService } = require('../src/video-service');
const { createVideoHttpAdapter } = require('../src/video-http');
const { createVideoCompositor } = require('../src/video-compositor');
const { solidJpeg, realCodec, near, pixel } = require('./helpers.cjs');

const key = solidJpeg(32, 32, [211, 30, 45]);
const patch = solidJpeg(8, 8, [19, 53, 210]);
const full = seq => ({ w: 32, h: 32, x: 0, y: 0, jpeg: key, seq });
const delta = seq => ({ w: 32, h: 32, x: 8, y: 8, jpeg: patch, seq });

function setup(t, { config, ...options } = {}) {
    let now = 1000;
    const clock = () => now;
    const requests = [];
    const service = createVideoService({
        clock,
        authorize: () => ({ ok: true, entitlementCurrent: true, tier: 'pro' }),
        codec: realCodec,
        requestKeyframe: request => requests.push(request),
        config: { enabled: true, staleMs: 100, abortMs: 300, ...config },
        ...options,
    });
    const adapter = createVideoHttpAdapter({ service, clock, ticker: false });
    t.after(() => { adapter.close(); service.dispose(); });
    const open = () => service.open({ sessionId: 's', deviceId: 'd', generation: 1, token: 'test' });
    assert.equal(open().ok, true);
    return {
        adapter, service, requests, open,
        advance: ms => { now += ms; service.tick(); },
        tile: data => service.onTile('s', data),
    };
}

function httpPair(path, slow = false) {
    const req = Object.assign(new EventEmitter(), {
        method: 'GET', url: '/session/s/' + path, complete: true,
        headers: { authorization: 'Bearer test' },
    });
    const res = Object.assign(new EventEmitter(), {
        chunks: [], writableEnded: false,
        writeHead(status) { this.status = status; },
        flushHeaders() { this.flushed = true; },
        write(chunk) { this.chunks.push(chunk); return !(slow && this.chunks.length === 1); },
        end() { this.writableEnded = true; },
    });
    return { req, res };
}

test('HTTP sends headers immediately and keeps the same stream across a soft stall until the hard deadline', async t => {
    const h = setup(t);
    const { req, res } = httpPair('stream');
    await h.adapter.handle(req, res);
    req.emit('close'); // Node has finished receiving the HTTP request body.
    assert.equal(res.flushed, true);
    assert.equal(res.writableEnded, false);
    assert.ok(h.tile(full(0)).accepted);
    h.advance(110);
    assert.equal(h.requests.length, 1);
    assert.equal(res.writableEnded, false);
    const waiting = h.service.hub.waitFrame('s', 0);
    assert.equal(h.service.hub.stats().waiting, 1, 'stalled cached image is not a fresh frame');
    assert.ok(h.tile(full(1)).accepted);
    assert.equal((await waiting).frameSeq, 2);
    assert.deepEqual(res.chunks.map(chunk => JSON.parse(chunk).event), ['frame', 'stalled', 'recovered', 'frame']);
    h.advance(110);
    h.advance(210);
    assert.equal(JSON.parse(res.chunks.at(-1)).code, 'FRAME_STALE');
    assert.equal(res.writableEnded, true);
    assert.equal(h.adapter.stats().activeStreams, 0);
    assert.equal(res.listenerCount('drain'), 0);
});

test('MJPEG drain skips a stale pending frame and never inserts a JSON image', async t => {
    const h = setup(t);
    const { req, res } = httpPair('stream?format=mjpeg', true);
    await h.adapter.handle(req, res);
    h.tile(full(0));
    h.tile(delta(1));
    h.advance(110);
    res.emit('drain');
    assert.equal(res.chunks.length, 1);
    assert.equal(h.adapter.stats().droppedFrames, 1);
    h.tile(full(2));
    assert.equal(res.chunks.length, 2);
    assert.ok(res.chunks[1].includes('X-Frame-Seq: 3'));
    assert.ok(res.chunks.every(b => b.includes('Content-Type: image/jpeg')));
    res.emit('close');
    assert.equal(h.adapter.stats().activeStreams, 0);
});

test('a disconnected long poll removes its waiter immediately without touching the session', async t => {
    const h = setup(t);
    const { req, res } = httpPair('frame?afterSeq=100&waitMs=5000');
    const call = h.adapter.handle(req, res);
    assert.equal(h.service.hub.stats().waiting, 1);
    res.emit('close');
    await call;
    assert.equal(h.service.hub.stats().waiting, 0);
    assert.equal(res.status, undefined);
    assert.ok(h.service.health('s').ok);
});

test('a refused tile cannot advance the capture clock, and any sequence gap requires a new baseline', () => {
    const c = createVideoCompositor({ codec: realCodec });
    c.receive({ ...full(0), capturedAt: 100 });
    assert.equal(c.receive({ ...delta(1), jpeg: Buffer.alloc(20), capturedAt: 101 }).ok, false);
    const image = c.image();
    assert.equal(image.frameSeq, 1);
    assert.equal(image.capturedAt, 100);
    assert.equal(c.raw().frameSeq, 1);
    assert.equal(c.receive(delta(2)).reason, 'sequence-gap');
    assert.equal(c.image(), null);
    assert.equal(c.receive(full(3)).ok, true);
    assert.equal(c.receive(delta(5)).reason, 'sequence-gap');
});

test('queued frames retain their capture time and cannot reappear in an immediate same-ID reopen', t => {
    const h = setup(t, { config: { framePacingMs: 50 } });
    h.tile(full(0));
    assert.equal(h.tile(delta(1)).queued, true);
    h.advance(50);
    assert.equal(h.service.health('s').frameAgeMs, 50);
    assert.equal(h.tile(delta(2)).queued, true);
    h.service.close('s');
    assert.equal(h.service.status().batch.length, 0);
    assert.equal(h.open().ok, true);
    assert.equal(h.service.flush('s'), null);
    assert.equal(h.tile(delta(0)).reason, 'no-baseline');
    assert.equal(h.tile(full(0)).reason, 'stale-seq');
    assert.equal(h.tile(full(1)).accepted, true);
});

test('a native encode skips redundant JPEG work and failure falls back to an unmodified raster', t => {
    let encodes = 0;
    const h = setup(t, {
        codec: { decode: realCodec.decode, encode: (...args) => { encodes++; return realCodec.encode(...args); } },
        nativeEncoder: {
            provenance: 'fixture-native',
            encode(frame) {
                if (frame.frameSeq === 1) return { ok: true, codec: 'h264', data: Buffer.from([0, 0, 0, 1, 9]) };
                frame.data.fill(0);
                throw new Error('encoder offline');
            },
        },
    });
    assert.ok(h.tile(full(0)).accepted);
    assert.equal(encodes, 0);
    assert.equal(h.service.hub.latest('s').codec, 'h264');
    assert.ok(h.tile(delta(1)).accepted);
    assert.equal(encodes, 1);
    const jpeg = h.service.hub.latest('s');
    assert.equal(jpeg.codec, 'jpeg');
    assert.deepEqual(jpeg.dirtyRects, [{ x: 8, y: 8, w: 8, h: 8 }]);
    assert.ok(near(pixel(jpeg, 2, 2), [211, 30, 45]));
    assert.ok(near(pixel(jpeg, 10, 10), [19, 53, 210]));
});

test('a failed paced encode reports failure and requests a fresh keyframe', t => {
    const h = setup(t, {
        config: { framePacingMs: 10, keyframeOnReject: true },
        codec: { decode: realCodec.decode, encode: () => { throw Error('busy'); } },
    });
    assert.deepEqual(h.tile(full(0)), { accepted: false, code: 'ENCODE_REJECTED', reason: 'encode-failed' });
    assert.equal(h.requests[0].reason, 'encode-rejected');
    assert.equal(h.service.health('s').publishedFrames, 0);
    assert.equal(h.service.health('s').flushScheduled, false);
});
