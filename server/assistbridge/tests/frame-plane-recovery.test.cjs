'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFramePlane, unionCovers } = require('../src/frame-plane');
const { solidJpeg } = require('./helpers.cjs');

test('recovery from fresh strips requires complete union, not area or a pre-gap tile', () => {
    let now = 0;
    const plane = createFramePlane({ screenW: 32, screenH: 32, maxAgeMs: 200, now: () => now });
    const top = solidJpeg(32, 16, [10, 20, 30]);
    const bottom = solidJpeg(32, 16, [90, 100, 110]);
    const full = solidJpeg(32, 32, [40, 50, 60]);
    assert.ok(plane.ingest({ jpeg: full, sourceSeq: 0 }).ok);
    plane.requestKeyframe();
    assert.equal(plane.ingest({ jpeg: top, sourceSeq: 1 }).ok, false);
    assert.equal(plane.ingest({ jpeg: bottom, sourceSeq: 2, y: 15 }).ok, false);
    assert.equal(plane.latest().ok, false, 'one row is uncovered despite enough total area');
    assert.equal(plane.ingest({ jpeg: bottom, sourceSeq: 4, y: 16 }).code, 'FRAME_GAP');
    assert.equal(plane.latest().ok, false);
    const recovered = plane.ingest({ jpeg: top, sourceSeq: 5 });
    assert.equal(recovered.frame.kind, 'composite');
    assert.equal(recovered.frame.jpeg, null);
    assert.deepEqual(recovered.frame.rects.map(r => r.y), [16, 0]);
    assert.deepEqual(recovered.frame.rects.map(r => Buffer.from(r.jpegBase64, 'base64')), [bottom, top]);
    assert.equal(plane.bySeq(1).frame.current, false);

    now += 201;
    assert.equal(plane.latest().frame.diagnostic, 'FRAME_STALLED');
    assert.equal(plane.latest().frame.complete, true);
    assert.equal(plane.ingest({ jpeg: top, sourceSeq: 6 }).ok, true);
    assert.ok(plane.ingest({ jpeg: bottom, sourceSeq: 7, y: 16 }).ok);
    plane.setScreen(32, 48);
    assert.equal(plane.ingest({ jpeg: top, sourceSeq: 8, y: 32 }).ok, false);
    assert.equal(plane.ingest({ jpeg: full, sourceSeq: 9 }).frame.height, 48);
});

test('deferred Base64 owns its input and history remains a stable, ordered recipe', () => {
    const plane = createFramePlane({ screenW: 32, screenH: 32 });
    const full = solidJpeg(32, 32, [25, 65, 130]);
    const patch = solidJpeg(8, 8, [235, 170, 52]);
    const expected = patch.toString('base64');
    const base = plane.ingest({ jpeg: full, sourceSeq: 0 }).frame;
    const first = plane.ingest({ jpeg: patch, x: 2, y: 2, sourceSeq: 1 }).frame;
    patch.fill(0);
    const second = plane.ingest({ jpeg: solidJpeg(16, 16, [7, 8, 9]), sourceSeq: 2 }).frame;
    assert.equal(base.rects[0], first.rects[0]);
    assert.equal(base.rects[0], second.rects[0]);
    assert.equal(second.rects.length, 2);
    assert.equal(plane.bySeq(first.seq).frame.rects[1].jpegBase64, expected);
    const serialized = JSON.parse(JSON.stringify(first));
    assert.deepEqual(Object.keys(serialized.rects[1]), ['x', 'y', 'w', 'h', 'sha256', 'strip', 'jpegBase64']);
    assert.equal(serialized.rects[1].jpegBase64, expected);
    assert.throws(() => { first.rects[0].w = 1; }, TypeError);
});

test('retained 1080p recipes stay complete through overlapping tiles, then respect the rectangle budget', () => {
    const plane = createFramePlane({ screenW: 1920, screenH: 1080 });
    const full = solidJpeg(1920, 1080, [35, 125, 170]);
    const patch = solidJpeg(32, 32, [11, 12, 13]);
    plane.ingest({ jpeg: full, sourceSeq: 0 });
    for (let i = 0; i < 511; i++) {
        const result = plane.ingest({ jpeg: patch, x: i * 3, y: i % 32, sourceSeq: i + 1 });
        assert.equal(result.ok, true);
        if (i % 128 === 0) assert.ok(unionCovers(1920, 1080, result.frame.rects));
    }
    assert.equal(plane.latest().frame.rects.length, 512);
    assert.equal(plane.ingest({ jpeg: patch, x: 100, y: 100, sourceSeq: 512 }).code, 'FRAME_BUDGET');
    assert.equal(plane.latest().ok, false);
    assert.equal(plane.ingest({ jpeg: full, sourceSeq: 513 }).frame.rects.length, 1);
});

test('a late subscriber seeds once from a matching KVM keyframe without resetting its age or sequence', () => {
    let now = 100;
    const plane = createFramePlane({ screenW: 32, screenH: 32, now: () => now, wallNow: () => 1234, maxAgeMs: 50 });
    const jpeg = solidJpeg(32, 32, [15, 16, 17]);
    const patch = solidJpeg(16, 32, [10, 11, 12]);
    const seed = { jpeg, sourceSeq: 4, ageMs: 40, arrivedAt: 1194 };
    for (const rejected of [{ jpeg: patch }, { ageMs: -1 }, { arrivedAt: NaN }, { sourceSeq: -1 }]) {
        assert.equal(plane.seedFullFrame({ ...seed, ...rejected }).ok, false);
    }
    assert.equal(plane.latest().ok, false);
    assert.equal(plane.seedFullFrame(seed).frame.at, 1194);
    assert.equal(plane.ingest({ jpeg, sourceSeq: 4 }).code, 'STALE_SEQ');
    assert.equal(plane.seedFullFrame({ ...seed, sourceSeq: 5 }).ok, false);
    now += 10;
    assert.equal(plane.latest().frame.diagnostic, 'FRAME_STALLED');
    assert.equal(plane.seedFullFrame({ ...seed, sourceSeq: 6 }).ok, false);
    assert.equal(plane.ingest({ ...seed, sourceSeq: 7 }, seed).frame.at, 1234);
    now += 10;
    assert.ok(plane.latest().ok);
});
