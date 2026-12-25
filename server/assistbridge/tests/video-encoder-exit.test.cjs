'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createEncoderExit } = require('../src/video-encoder-exit');
const { jpegDimensions } = require('../src/video-compositor');
const { solidJpeg, rgba } = require('./helpers.cjs');

test('without a native exit the complete composed JPEG is passed through as tile fallback', () => {
    const jpeg = solidJpeg(32, 24, [9, 9, 9]);
    const exit = createEncoderExit({ codec: { encode: () => { throw new Error('must not re-encode'); } } });
    const result = exit.encode({ width: 32, height: 24, jpeg, frameSeq: 4, capturedAt: 10 });
    assert.equal(result.ok, true);
    assert.equal(result.kind, 'tile-fallback');
    assert.equal(result.codec, 'jpeg');
    assert.equal(result.nativeEncoder, false);
    assert.equal(result.kernelConnected, false);
    assert.equal(result.fallbackReason, 'no-native-exit');
    assert.equal(Buffer.compare(result.data, jpeg), 0);
});

test('the tile path can encode a bare raster when no JPEG was produced', () => {
    const exit = createEncoderExit({ codec: { encode: (frame) => ({ data: solidJpeg(frame.width, frame.height, [1, 2, 3]) }) } });
    const result = exit.encode({ width: 16, height: 16, data: rgba(16, 16, [1, 2, 3]) });
    assert.equal(result.kind, 'tile-fallback');
    assert.deepEqual(jpegDimensions(result.data), { width: 16, height: 16 });
});

test('native output is only used with explicit host provenance, and never reports kernelConnected', () => {
    const raster = rgba(16, 16, [4, 5, 6]);
    const attempts = [];
    const native = {
        provenance: 'qfcore-build-2026.12-native-h264',
        encode: (frame) => { attempts.push(frame); return { ok: true, codec: 'h264', data: Buffer.from([0, 0, 0, 1, 9, 9]) }; },
    };
    const exit = createEncoderExit({ native });
    const result = exit.encode({ width: 16, height: 16, data: raster, frameSeq: 7 });
    assert.equal(result.kind, 'native');
    assert.equal(result.codec, 'h264');
    assert.equal(result.nativeEncoder, true);
    assert.equal(result.kernelConnected, false);
    assert.equal(result.provenance, 'qfcore-build-2026.12-native-h264');
    assert.equal(attempts.length, 1);
});

test('an unprovenanced or failing native exit degrades to tiles with an explicit reason', () => {
    const raster = rgba(8, 8, [1, 1, 1]);
    const unprovenanced = createEncoderExit({
        codec: { encode: () => ({ data: solidJpeg(8, 8, [2, 2, 2]) }) },
        native: { encode: () => ({ ok: true, codec: 'h264', data: Buffer.from([1]) }) },
    });
    const noProvenance = unprovenanced.encode({ width: 8, height: 8, data: raster });
    assert.equal(noProvenance.kind, 'tile-fallback');
    assert.equal(noProvenance.fallbackReason, 'native-provenance-unverified');

    const throwing = createEncoderExit({
        codec: { encode: () => ({ data: solidJpeg(8, 8, [2, 2, 2]) }) },
        native: { provenance: 'qfcore-build-test-native', encode: () => { throw new Error('codec busy'); } },
    });
    const failed = throwing.encode({ width: 8, height: 8, data: raster });
    assert.equal(failed.kind, 'tile-fallback');
    assert.equal(failed.fallbackReason, 'native-encode-failed');
});

test('native needs a raster: a JPEG-only frame cannot be handed to a native encoder', () => {
    const exit = createEncoderExit({
        native: { provenance: 'qfcore-build-test-native', encode: () => ({ ok: true, codec: 'h264', data: Buffer.from([1]) }) },
    });
    const result = exit.encode({ width: 8, height: 8, jpeg: solidJpeg(8, 8, [3, 3, 3]) });
    assert.equal(result.kind, 'tile-fallback');
    assert.equal(result.fallbackReason, 'native-needs-raster');
});

test('forced fallback, missing codec and invalid frames are reported, not guessed', () => {
    const exit = createEncoderExit({
        codec: { encode: () => ({ data: solidJpeg(8, 8, [0, 0, 0]) }) },
        native: { provenance: 'qfcore-build-test-native', encode: () => ({ ok: true, codec: 'h264', data: Buffer.from([1]) }) },
    });
    exit.forceFallback('operator-disabled-native');
    assert.equal(exit.encode({ width: 8, height: 8, data: rgba(8, 8, [0, 0, 0]) }).fallbackReason, 'operator-disabled-native');
    assert.equal(createEncoderExit({}).encode({ width: 8, height: 8, data: rgba(8, 8, [0, 0, 0]) }).kind, 'unavailable');
    assert.equal(createEncoderExit({}).encode({ width: 0, height: 8, data: new Uint8Array(0) }).reason, 'invalid-frame');
});
