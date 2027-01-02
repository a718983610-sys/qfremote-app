'use strict';

// Local timing only (Node 24, jpeg-js 0.4.4). From the repository root:
//   node server/assistbridge/tests/bench-video-local.cjs
// Optional A/B with a trusted local archive of the original 3.0 tree:
//   base=$(mktemp -d)
//   git archive 6d2b2f65 server/assistbridge/src server/product-session | tar -x -C "$base"
//   node server/assistbridge/tests/bench-video-local.cjs "$base"
// Only loopback traffic. The fake MC uses a synthetic tile to measure protocol
// timing, not image decoding, remote input, host execution or WAN latency.
// The separate plane test uses real JPEGs. No wall-clock threshold is asserted.

const assert = require('node:assert/strict');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { startFakeMc } = require('./fake-mc-server');
const { solidJpeg } = require('./helpers.cjs');

function target(name, src, initialQuietMs, settleQuietMs) {
    return {
        name,
        KvmSession: require(path.join(src, 'kvm')).KvmSession,
        createFramePlane: require(path.join(src, 'frame-plane')).createFramePlane,
        // Mirror each revision's bridge.js open path, not KvmSession's defaults.
        opening: { initialQuietMs, settleQuietMs },
        samples: { pairing: [], pairingToVerifiedFrame: [], loginToVerifiedFrame: [], batch400AndSerialize: [] },
    };
}

async function measureOpen({ KvmSession, opening, samples }) {
    const mc = await startFakeMc();
    let session;
    try {
        assert.match(mc.base, /^https:\/\/127\.0\.0\.1:\d+$/);
        session = new KvmSession({ nodeid: mc.cfg.nodeid, base: mc.base, creds: { user: 'local', pass: 'local' } });
        const start = performance.now();
        await session.connect();
        const paired = performance.now();
        await session.settleInitialFrame(opening);
        const verified = performance.now();
        assert.equal(session.snapshot().frameFresh, true);
        samples.pairing.push(paired - start);
        samples.pairingToVerifiedFrame.push(verified - paired);
        samples.loginToVerifiedFrame.push(verified - start);
    } finally {
        try { await session?.close(); } finally { await mc.close(); }
    }
}

function measurePlane({ createFramePlane, samples }, full, delta, warmup) {
    const plane = createFramePlane({ screenW: 1920, screenH: 1080 });
    assert.ok(plane.ingest({ jpeg: full, sourceSeq: 0 }).ok);
    const start = performance.now();
    for (let i = 0; i < 400; i++) {
        const tile = { jpeg: delta, sourceSeq: i + 1, x: (i % 60) * 32, y: Math.floor(i / 60) * 32 };
        assert.ok(plane.ingest(tile).ok);
    }
    const json = JSON.stringify(plane.latest().frame.rects);
    if (!warmup) samples.batch400AndSerialize.push(performance.now() - start);
    assert.ok(json?.length > 2, 'missing frame rectangles');
    return json;
}

function summary(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length / 2;
    return { n: sorted.length, medianMs: +((sorted[mid - 1] + sorted[mid]) / 2).toFixed(3), maxMs: +sorted.at(-1).toFixed(3) };
}

async function main() {
    const targets = [target('current', path.resolve(__dirname, '../src'), 0, 50)];
    if (process.argv[2]) {
        targets.unshift(target('3.0@6d2b2f65', path.resolve(process.argv[2], 'server/assistbridge/src'), 500, 250));
    }
    // Alternate the first implementation to limit ordering bias.
    const order = i => i % 2 ? [...targets].reverse() : targets;
    for (let i = 0; i < 10; i++) {
        for (const impl of order(i)) await measureOpen(impl);
    }
    const full = solidJpeg(1920, 1080, [47, 131, 201]);
    const delta = solidJpeg(32, 32, [10, 30, 50]);
    let expected;
    for (let i = 0; i <= 12; i++) {
        for (const impl of order(i)) {
            const json = measurePlane(impl, full, delta, i === 0);
            expected ??= json;
            assert.ok(json === expected, 'serialized frame rectangles differ');
        }
    }
    const results = targets.map(({ name, opening, samples }) => ({
        name, opening, ...Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, summary(values)])),
    }));
    console.log(JSON.stringify({ node: process.version, loopback: true, identicalRects: true, results }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
