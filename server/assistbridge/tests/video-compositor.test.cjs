'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createVideoCompositor, jpegDimensions } = require('../src/video-compositor');
const { solidJpeg, realCodec, pixel, near } = require('./helpers.cjs');

function make(options = {}) {
    return createVideoCompositor({ codec: realCodec, ...options });
}

const full = (seq, w = 64, h = 64, color = [220, 30, 30]) => ({ x: 0, y: 0, w, h, jpeg: solidJpeg(w, h, color), seq });

test('dimension parser reads real JPEG SOF and rejects garbage', () => {
    assert.deepEqual(jpegDimensions(solidJpeg(37, 19, [1, 2, 3])), { width: 37, height: 19 });
    assert.equal(jpegDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), null);
    assert.equal(jpegDimensions(Buffer.alloc(0)), null);
});

test('a narrow strip at the origin is never a complete frame and cannot establish a baseline', () => {
    const c = make();
    const strip = { x: 0, y: 0, w: 64, h: 64, jpeg: solidJpeg(8, 64, [0, 200, 0]), seq: 1 };
    const result = c.receive(strip);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no-baseline');
    assert.equal(c.image(), null);
});

test('keyframe plus ordered delta composes full pixels, overlap wins, untouched pixels survive', () => {
    const c = make();
    assert.equal(c.receive(full(10)).kind, 'keyframe');
    const delta = { x: 16, y: 16, w: 64, h: 64, jpeg: solidJpeg(16, 16, [20, 30, 240]), seq: 11 };
    assert.equal(c.receive(delta).kind, 'delta');
    const overlap = { x: 20, y: 20, w: 64, h: 64, jpeg: solidJpeg(8, 8, [240, 220, 20]), seq: 12 };
    assert.equal(c.receive(overlap).kind, 'delta');
    const frame = c.image();
    assert.equal(frame.width, 64);
    assert.equal(frame.height, 64);
    assert.equal(frame.frameSeq, 13);
    assert.equal(frame.encodingSource, 'bridge-composite');
    assert.ok(near(pixel(frame, 2, 2), [220, 30, 30]));
    assert.ok(near(pixel(frame, 18, 18), [20, 30, 240]));
    assert.ok(near(pixel(frame, 22, 22), [240, 220, 20]));
    assert.ok(near(pixel(frame, 40, 40), [220, 30, 30]));
});

test('out-of-bounds delta loses the baseline and an old keyframe cannot revive it', () => {
    const c = make();
    c.receive(full(5));
    const bad = { x: 60, y: 60, w: 64, h: 64, jpeg: solidJpeg(8, 8, [0, 0, 255]), seq: 6 };
    const refused = c.receive(bad);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'out-of-bounds-tile');
    assert.equal(c.image(), null);
    // The watermark survives and the failed tile consumed sequence 6: the old
    // frame is refused, the same sequence cannot be replayed, and a newer
    // keyframe restores delivery.
    assert.equal(c.receive(full(5)).reason, 'stale-seq');
    assert.equal(c.receive(full(6)).reason, 'stale-seq');
    assert.equal(c.receive(full(7)).kind, 'keyframe');
    assert.ok(c.image());
});

test('corrupt JPEG is refused without destroying the last good frame; resize rebuilds', () => {
    const c = make();
    c.receive(full(1));
    const truncated = solidJpeg(16, 16, [0, 0, 0]).subarray(0, 40);
    assert.equal(c.receive({ x: 4, y: 4, w: 64, h: 64, jpeg: truncated, seq: 2 }).ok, false);
    assert.ok(c.image(), 'existing complete frame remains valid after a rejected corrupt delta');
    assert.equal(c.receive(full(2)).reason, 'stale-seq', 'a corrupt tile consumes its sequence');
    // A genuine newer full frame is accepted.
    assert.equal(c.receive(full(3)).kind, 'keyframe');
    // New geometry requires a keyframe at that geometry.
    assert.equal(c.receive(full(4, 32, 32, [0, 120, 0])).kind, 'keyframe');
    const small = solidJpeg(8, 8, [120, 0, 0]);
    // An origin narrow tile after a new keyframe is a delta, not a new screen.
    assert.equal(c.receive({ x: 0, y: 0, w: 32, h: 32, jpeg: small, seq: 5 }).kind, 'delta');
    assert.ok(near(pixel(c.image(), 2, 2), [120, 0, 0]));
    // A screen-size change followed by an old-size delta must not apply.
    assert.equal(c.receive(full(6, 64, 64)).kind, 'keyframe');
    assert.equal(c.receive({ x: 0, y: 0, w: 32, h: 32, jpeg: small, seq: 7 }).reason, 'geometry-mismatch');
});

test('sequence replay and duplicate delivery never advance the composed frame twice', () => {
    const c = make();
    c.receive(full(9));
    assert.equal(c.receive(full(9)).reason, 'stale-seq');
    assert.equal(c.receive(full(8)).reason, 'stale-seq');
    assert.equal(c.image().frameSeq, 10);
});

test('encode happens once per accepted frame and dirty reports are consumed', () => {
    let encodes = 0;
    const counting = { decode: realCodec.decode, encode: (frame, q) => { encodes += 1; return realCodec.encode(frame, q); } };
    const c = createVideoCompositor({ codec: counting });
    c.receive(full(1));
    const first = c.image();
    assert.equal(encodes, 1);
    assert.deepEqual(first.dirtyRects, [{ x: 0, y: 0, w: 64, h: 64 }]);
    const second = c.image();
    assert.equal(encodes, 1);
    assert.deepEqual(second.dirtyRects, []);
    c.receive({ x: 0, y: 0, w: 64, h: 64, jpeg: solidJpeg(8, 8, [0, 0, 0]), seq: 2 });
    const third = c.image();
    assert.equal(encodes, 2);
    assert.deepEqual(third.dirtyRects, [{ x: 0, y: 0, w: 8, h: 8 }]);
});

test('without an injected codec the compositor stays inert and says why', () => {
    const c = createVideoCompositor({});
    assert.equal(c.available, false);
    assert.equal(c.receive(full(1)).reason, 'codec-unavailable');
    assert.equal(c.image(), null);
});

test('raw raster is available for a native exit while the composed JPEG stays intact', () => {
    const c = make();
    c.receive(full(1, 16, 16, [11, 22, 33]));
    const raw = c.raw();
    assert.equal(raw.width, 16);
    assert.equal(raw.height, 16);
    assert.equal(raw.data.length, 16 * 16 * 4);
    assert.equal(raw.frameSeq, 2);
    assert.ok(near([...raw.data.subarray(0, 3)], [11, 22, 33]));
    const composed = c.image();
    assert.equal(composed.frameSeq, 2);
});

test('explicit reset starts a new epoch; invalidate keeps the watermark', () => {
    const c = make();
    c.receive(full(5));
    c.invalidate();
    assert.equal(c.receive(full(5)).reason, 'stale-seq');
    c.reset();
    assert.equal(c.receive(full(5)).kind, 'keyframe');
    assert.equal(c.state().resets, 1);
});
