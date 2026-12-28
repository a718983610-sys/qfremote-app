'use strict';

// Local codec latency probe for the isolated compositor. It measures this
// machine's JPEG decode/copy/encode/cached-read cost only; it is not an
// end-to-end stream measurement and must not be reported as real-device
// latency or as a QFCore native-codec result.

const jpeg = require('jpeg-js');
const os = require('node:os');
const { createVideoCompositor } = require('../../server/assistbridge/src/video-compositor');

function rgba(width, height) {
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            data[i] = (x * 7 + y * 3) & 255;
            data[i + 1] = (x * 3) & 255;
            data[i + 2] = (y * 5) & 255;
            data[i + 3] = 255;
        }
    }
    return { width, height, data };
}

function encode(image, quality = 90) {
    return Buffer.from(jpeg.encode(image, quality).data);
}

function nearestRank(values, percentile) {
    const sorted = [...values].sort((a, b) => a - b);
    const rank = Math.max(1, Math.ceil((percentile / 100) * sorted.length));
    return sorted[Math.min(sorted.length - 1, rank - 1)];
}

function summarize(values) {
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return {
        n: values.length,
        p50: Number(nearestRank(values, 50).toFixed(3)),
        p95: Number(nearestRank(values, 95).toFixed(3)),
        max: Number(Math.max(...values).toFixed(3)),
        mean: Number(mean.toFixed(3)),
    };
}

function run({ width = 1280, height = 720, samples = 10, warmup = 2 } = {}) {
    const screen = rgba(width, height);
    const base = encode(screen);
    const deltaImage = { width: 32, height: 64, data: Buffer.alloc(32 * 64 * 4) };
    for (let i = 0; i < 32 * 64; i += 1) {
        deltaImage.data[i * 4] = 240;
        deltaImage.data[i * 4 + 1] = 30;
        deltaImage.data[i * 4 + 2] = 30;
        deltaImage.data[i * 4 + 3] = 255;
    }
    const delta = encode(deltaImage);
    const codec = {
        decode: (bytes) => jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true }),
        encode: (frame, quality) => jpeg.encode(frame, quality),
    };
    const timings = { fullDecodeCopy: [], deltaDecodeCopy: [], outputEncode: [], cachedRead: [] };
    const total = samples + warmup;
    for (let i = 0; i < total; i += 1) {
        const compositor = createVideoCompositor({ codec });
        let start = process.hrtime.bigint();
        const full = compositor.receive({ x: 0, y: 0, w: width, h: height, seq: 0, jpeg: base });
        const fullMs = Number(process.hrtime.bigint() - start) / 1e6;
        if (!full.ok) throw new Error(`keyframe rejected: ${full.reason}`);
        start = process.hrtime.bigint();
        const deltaResult = compositor.receive({ x: 64, y: 64, w: width, h: height, seq: 1, jpeg: delta });
        const deltaMs = Number(process.hrtime.bigint() - start) / 1e6;
        if (!deltaResult.ok) throw new Error(`delta rejected: ${deltaResult.reason}`);
        start = process.hrtime.bigint();
        const image = compositor.image();
        const encodeMs = Number(process.hrtime.bigint() - start) / 1e6;
        if (!image) throw new Error('encode failed');
        start = process.hrtime.bigint();
        const cached = compositor.image();
        const cachedMs = Number(process.hrtime.bigint() - start) / 1e6;
        if (!cached) throw new Error('cached read failed');
        if (i < warmup) continue;
        timings.fullDecodeCopy.push(fullMs);
        timings.deltaDecodeCopy.push(deltaMs);
        timings.outputEncode.push(encodeMs);
        timings.cachedRead.push(cachedMs);
    }
    return {
        label: 'LOCAL_CODEC_LATENCY_NOT_REAL_DEVICE',
        codec: 'jpeg-js@0.4.4',
        node: process.version,
        platform: `${os.platform()} ${os.release()}`,
        cpu: os.cpus() && os.cpus()[0] ? os.cpus()[0].model : 'unknown',
        resolution: `${width}x${height}`,
        samples,
        warmup,
        ms: {
            fullDecodeCopy: summarize(timings.fullDecodeCopy),
            deltaDecodeCopy: summarize(timings.deltaDecodeCopy),
            outputEncode: summarize(timings.outputEncode),
            cachedRead: summarize(timings.cachedRead),
        },
        note: 'CPU JPEG decode/encode in this Node process; excludes network, host capture, transport and display. Not a pass/fail threshold.',
    };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const numberAt = (flag, fallback) => {
        const index = args.indexOf(flag);
        if (index === -1) return fallback;
        const value = Number.parseInt(args[index + 1], 10);
        return Number.isSafeInteger(value) && value > 0 ? value : fallback;
    };
    const report = run({
        width: numberAt('--width', 1280),
        height: numberAt('--height', 720),
        samples: numberAt('--samples', 10),
        warmup: numberAt('--warmup', 2),
    });
    const text = `${JSON.stringify(report, null, 2)}\n`;
    const outAt = args.indexOf('--out');
    if (outAt !== -1 && args[outAt + 1]) {
        const fs = require('node:fs');
        fs.writeFileSync(args[outAt + 1], text);
    }
    process.stdout.write(text);
}

module.exports = { run, summarize, nearestRank };
