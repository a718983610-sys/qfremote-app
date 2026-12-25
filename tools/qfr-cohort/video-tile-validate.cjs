'use strict';

// V1 real-tile validator.
//
// The parent line can capture an authorized host tile sequence (offsets, size,
// order, JPEG bytes) plus one reference complete frame, then run this tool to
// prove the compositor produces the same complete screen. It never fetches or
// uploads anything; only the supplied files are read. A synthesized sequence is
// not field evidence and this tool does not authenticate its origin.

const fs = require('node:fs');
const path = require('node:path');
const jpeg = require('jpeg-js');
const { createVideoCompositor, jpegDimensions } = require('../../server/assistbridge/src/video-compositor');

const DEFAULTS = { meanAbs: 12, p95Abs: 24, maxOutOfTolerancePct: 1, tolerance: 32 };

function decode(bytes) {
    return jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
}

function compare(output, reference, tolerance) {
    if (output.width !== reference.width || output.height !== reference.height) return null;
    const diffs = [];
    let sum = 0;
    let over = 0;
    for (let i = 0; i < output.width * output.height; i += 1) {
        for (let c = 0; c < 3; c += 1) {
            const delta = Math.abs(output.data[i * 4 + c] - reference.data[i * 4 + c]);
            diffs.push(delta);
            sum += delta;
            if (delta > tolerance) over += 1;
        }
    }
    diffs.sort((a, b) => a - b);
    const p95 = diffs[Math.min(diffs.length - 1, Math.floor(diffs.length * 0.95))];
    return {
        meanAbs: Number((sum / diffs.length).toFixed(3)),
        p95Abs: p95,
        maxAbs: diffs[diffs.length - 1],
        outOfTolerancePct: Number(((over / diffs.length) * 100).toFixed(3)),
        samples: diffs.length,
    };
}

function validateSequence(manifest, options = {}) {
    const load = options.loadFile || ((file) => fs.readFileSync(file));
    const thresholds = { ...DEFAULTS, ...(options.thresholds || {}) };
    if (!manifest || !manifest.screen || !Number.isSafeInteger(manifest.screen.width) || !Number.isSafeInteger(manifest.screen.height) ||
        manifest.screen.width < 1 || manifest.screen.height < 1) {
        return { ok: false, reason: 'invalid-screen' };
    }
    if (!Array.isArray(manifest.tiles) || manifest.tiles.length === 0) return { ok: false, reason: 'no-tiles' };
    if (typeof manifest.reference !== 'string' || !manifest.reference) return { ok: false, reason: 'no-reference' };

    const compositor = createVideoCompositor({ codec: {
        decode: (bytes) => decode(bytes),
        encode: (frame, quality) => jpeg.encode(frame, quality),
    } });
    let accepted = 0;
    let rejected = 0;
    let keyframes = 0;
    let maxAreaRatio = 0;
    let lastSeq = null;
    const rejects = [];
    for (const tile of manifest.tiles) {
        if (!tile || typeof tile.file !== 'string') return { ok: false, reason: 'invalid-tile' };
        if (lastSeq !== null && tile.seq <= lastSeq) return { ok: false, reason: 'non-monotonic-sequence' };
        lastSeq = tile.seq;
        const bytes = load(tile.file);
        const dims = jpegDimensions(bytes);
        if (!dims) return { ok: false, reason: 'invalid-jpeg', file: tile.file };
        maxAreaRatio = Math.max(maxAreaRatio, (dims.width * dims.height) / (manifest.screen.width * manifest.screen.height));
        const result = compositor.receive({ x: tile.x, y: tile.y, w: manifest.screen.width, h: manifest.screen.height, seq: tile.seq, jpeg: bytes });
        if (result.ok) {
            accepted += 1;
            if (result.kind === 'keyframe') keyframes += 1;
        } else {
            rejected += 1;
            rejects.push({ file: tile.file, reason: result.reason });
        }
    }
    const final = compositor.image();
    if (!final) {
        return {
            ok: false,
            reason: 'no-complete-frame',
            accepted,
            rejected,
            keyframes,
            narrowOnly: maxAreaRatio < 1 && keyframes === 0,
            maxTileAreaRatio: maxAreaRatio,
            rejects,
        };
    }
    const reference = decode(load(manifest.reference));
    const metrics = compare(decode(final.jpeg), reference, thresholds.tolerance);
    if (!metrics) return { ok: false, reason: 'dimension-mismatch', accepted, rejected, keyframes };
    const narrowOnly = maxAreaRatio < 1 && keyframes === 0;
    const ok = !narrowOnly && metrics.meanAbs <= thresholds.meanAbs &&
        metrics.p95Abs <= thresholds.p95Abs && metrics.outOfTolerancePct <= thresholds.maxOutOfTolerancePct;
    return {
        ok,
        reason: ok ? null : (narrowOnly ? 'narrow-only-sequence' : 'pixel-mismatch'),
        screen: manifest.screen,
        accepted,
        rejected,
        keyframes,
        maxTileAreaRatio: Number(maxAreaRatio.toFixed(4)),
        narrowOnly,
        metrics,
        thresholds,
        outputFrameSeq: final.frameSeq,
        outputBytes: final.jpeg.length,
        rejects,
    };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const at = args.indexOf('--manifest');
    if (at === -1) {
        process.stderr.write('usage: video-tile-validate.cjs --manifest <manifest.json> [--out result.json]\n');
        process.exitCode = 2;
    } else {
        const manifestPath = path.resolve(args[at + 1]);
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const base = path.dirname(manifestPath);
        const result = validateSequence(manifest, {
            loadFile: (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(base, file)),
        });
        const text = `${JSON.stringify({ label: 'TILE_SEQUENCE_OFFLINE_CHECK_NOT_FIELD_AUTH', ...result }, null, 2)}\n`;
        const outAt = args.indexOf('--out');
        if (outAt !== -1 && args[outAt + 1]) fs.writeFileSync(path.resolve(args[outAt + 1]), text);
        process.stdout.write(text);
        process.exitCode = result.ok ? 0 : 1;
    }
}

module.exports = { validateSequence, compare, DEFAULTS };
