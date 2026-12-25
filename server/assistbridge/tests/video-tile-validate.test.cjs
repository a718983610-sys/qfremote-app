'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const jpeg = require('jpeg-js');
const { validateSequence } = require('../../../tools/qfr-cohort/video-tile-validate.cjs');

function gradient(width, height) {
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            data[i] = Math.round((x / width) * 255);
            data[i + 1] = Math.round((y / height) * 255);
            data[i + 2] = (x * 3 + y * 5) % 255;
            data[i + 3] = 255;
        }
    }
    return { width, height, data };
}

function crop(image, x, y, w, h) {
    const data = Buffer.alloc(w * h * 4);
    for (let row = 0; row < h; row += 1) {
        image.data.copy(data, row * w * 4, ((y + row) * image.width + x) * 4, ((y + row) * image.width + x + w) * 4);
    }
    return { width: w, height: h, data };
}

function encode(image, quality = 92) {
    return Buffer.from(jpeg.encode(image, quality).data);
}

test('a real-tile sequence composes to the reference within lossy tolerances', () => {
    const screen = gradient(64, 48);
    const reference = encode(screen, 95);
    const tiles = [
        { file: 'key.jpg', x: 0, y: 0, seq: 0 },
        { file: 'd1.jpg', x: 16, y: 16, seq: 1 },
        { file: 'd2.jpg', x: 40, y: 32, seq: 2 },
    ];
    const files = {
        'key.jpg': reference,
        'd1.jpg': encode(crop(screen, 16, 16, 8, 8)),
        'd2.jpg': encode(crop(screen, 40, 32, 8, 8)),
        'ref.jpg': reference,
    };
    const result = validateSequence({ screen: { width: 64, height: 48 }, reference: 'ref.jpg', tiles }, {
        loadFile: (file) => files[file],
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.keyframes, 1);
    assert.equal(result.rejected, 0);
    assert.equal(result.narrowOnly, false);
    assert.ok(result.metrics.meanAbs <= 12);
});

test('a misplaced delta produces a pixel mismatch that the tool reports', () => {
    const screen = gradient(64, 48);
    const reference = encode(screen, 95);
    const wrong = { width: 24, height: 24, data: Buffer.alloc(24 * 24 * 4, 0) };
    for (let i = 0; i < 24 * 24; i += 1) { wrong.data[i * 4] = 255; wrong.data[i * 4 + 3] = 255; }
    const tiles = [
        { file: 'key.jpg', x: 0, y: 0, seq: 0 },
        { file: 'wrong.jpg', x: 32, y: 20, seq: 1 },
    ];
    const files = { 'key.jpg': reference, 'wrong.jpg': encode(wrong), 'ref.jpg': reference };
    const result = validateSequence({ screen: { width: 64, height: 48 }, reference: 'ref.jpg', tiles }, { loadFile: (f) => files[f] });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'pixel-mismatch');
    assert.ok(result.metrics.p95Abs > 24);
});

test('a narrow-only sequence is refused instead of being reported as a complete frame', () => {
    const screen = gradient(64, 48);
    const reference = encode(screen, 95);
    const tiles = [{ file: 'strip.jpg', x: 0, y: 0, seq: 0 }];
    const result = validateSequence({ screen: { width: 64, height: 48 }, reference: 'ref.jpg', tiles }, {
        loadFile: (file) => file === 'strip.jpg' ? encode(crop(screen, 0, 0, 8, 48)) : reference,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no-complete-frame');
    assert.equal(result.narrowOnly, true);
});

test('non-monotonic tile order is refused before composition', () => {
    const screen = gradient(32, 32);
    const reference = encode(screen);
    const tiles = [
        { file: 'a.jpg', x: 0, y: 0, seq: 4 },
        { file: 'b.jpg', x: 0, y: 0, seq: 3 },
    ];
    const result = validateSequence({ screen: { width: 32, height: 32 }, reference: 'ref.jpg', tiles }, {
        loadFile: () => reference,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'non-monotonic-sequence');
});
