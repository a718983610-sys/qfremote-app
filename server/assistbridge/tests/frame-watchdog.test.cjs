'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFrameWatchdog, snapshotFrameFresh, SNAPSHOT_FRESH_MS } = require('../src/frame-watchdog');

test('stream staleness escalates keyframe request then FRAME_STALE abort, never silently hanging', () => {
    let now = 0;
    const events = [];
    const requests = [];
    const wd = createFrameWatchdog({
        clock: () => now,
        staleMs: 2000,
        abortMs: 5000,
        keyframeRetryMs: 1000,
        requestKeyframe: (request) => requests.push(request),
        onEvent: (event) => events.push(event),
    });
    wd.noteFrame({ frameSeq: 1 });
    now = 1999;
    wd.tick();
    assert.equal(events.length, 0);
    now = 2000;
    wd.tick();
    assert.equal(events.at(-1).kind, 'stalled');
    assert.equal(events.at(-1).code, 'FRAME_STALE');
    assert.equal(requests.at(-1).reason, 'stalled');
    now = 3500;
    wd.tick();
    assert.equal(requests.length >= 2, true);
    now = 5000;
    wd.tick();
    assert.equal(events.at(-1).kind, 'aborted');
    assert.equal(events.at(-1).code, 'FRAME_STALE');
    assert.equal(wd.state().aborted, true);
});

test('a newer frame clears stall and blocks abort; duplicates do not fake freshness', () => {
    let now = 0;
    const events = [];
    const wd = createFrameWatchdog({
        clock: () => now,
        staleMs: 100,
        abortMs: 300,
        keyframeRetryMs: 50,
        onEvent: (event) => events.push(event),
    });
    wd.noteFrame({ frameSeq: 4 });
    now = 120;
    wd.tick();
    assert.equal(wd.state().stalled, true);
    assert.equal(wd.noteFrame({ frameSeq: 4 }), false);
    assert.equal(wd.state().stalled, true);
    now = 130;
    assert.equal(wd.noteFrame({ frameSeq: 5 }), true);
    assert.equal(wd.state().stalled, false);
    assert.equal(events.at(-1).kind, 'recovered');
    now = 1000;
    wd.tick();
    assert.equal(wd.state().aborted, false);
});

test('snapshot freshness keeps the existing 30 s window and rejects impossible clocks', () => {
    assert.equal(SNAPSHOT_FRESH_MS, 30000);
    assert.equal(snapshotFrameFresh(1000, 1000, 30000), true);
    assert.equal(snapshotFrameFresh(1000, 31000, 30000), true);
    assert.equal(snapshotFrameFresh(1000, 31001, 30000), false);
    assert.equal(snapshotFrameFresh(2000, 1000, 30000), false);
    assert.equal(snapshotFrameFresh(null, 1000, 30000), false);
});

test('invalid watchdog thresholds are rejected instead of silently clamped', () => {
    assert.throws(() => createFrameWatchdog({ staleMs: 5000, abortMs: 5000 }), /abortMs/);
    assert.throws(() => createFrameWatchdog({ staleMs: 5000, abortMs: 100 }), /abortMs/);
});
