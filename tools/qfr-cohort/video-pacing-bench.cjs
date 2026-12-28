'use strict';

// Local synthetic pacing benchmark (NOT field evidence, NOT an end-to-end
// latency claim). It compares the legacy one-full-encode-per-delta path with
// the V7 coalescing path on the same tile burst and the same machine.

const jpeg = require('jpeg-js');
const os = require('node:os');
const { createVideoService } = require('../../server/assistbridge/src/video-service');

function screen(width, height) {
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
        data[i * 4] = (i * 13) & 255;
        data[i * 4 + 1] = (i * 7) & 255;
        data[i * 4 + 2] = (i * 3) & 255;
        data[i * 4 + 3] = 255;
    }
    return { width, height, data };
}

function encodeJpeg(image, quality = 85) {
    return Buffer.from(jpeg.encode(image, quality).data);
}

function solid(width, height, color) {
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
        data[i * 4] = color[0]; data[i * 4 + 1] = color[1]; data[i * 4 + 2] = color[2]; data[i * 4 + 3] = 255;
    }
    return encodeJpeg({ width, height, data }, 90);
}

function runMode(config, keyframeJpeg, deltaJpeg, width, height, deltas) {
    let encodes = 0;
    const codec = {
        decode: (bytes) => jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true }),
        encode: (frame, quality) => { encodes += 1; return jpeg.encode(frame, quality); },
    };
    const service = createVideoService({
        authorize: () => ({ ok: true, tier: 'pro', entitlementCurrent: true }),
        codec,
        requestKeyframe: () => {},
        releaseInput: () => {},
        config: { enabled: true, framePacingMs: config.framePacingMs, requestKeyframeOnOpen: false, keyframeOnReject: false, revalidateMs: 0, frameAfterWaitMs: 0 },
    });
    service.open({ sessionId: 'bench', deviceId: 'synthetic', generation: 1, token: 'bench', mode: 'stream' });
    service.onTile('bench', { x: 0, y: 0, w: width, h: height, seq: 0, jpeg: keyframeJpeg });
    const started = process.hrtime.bigint();
    for (let seq = 1; seq <= deltas; seq += 1) {
        service.onTile('bench', { x: 32 + (seq % 8) * 16, y: 24 + (seq % 5) * 16, w: width, h: height, seq, jpeg: deltaJpeg });
    }
    if (config.flush) service.flush('bench');
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    const health = service.health('bench');
    const result = {
        mode: config.name,
        framePacingMs: config.framePacingMs,
        encodes,
        publishedFrames: health.publishedFrames,
        coalescedTiles: health.coalescedTiles,
        elapsedMs: Number(elapsedMs.toFixed(2)),
        msPerPublishedFrame: Number((elapsedMs / Math.max(1, health.publishedFrames)).toFixed(3)),
        finalFrameSeq: health.frameSeq,
    };
    service.dispose();
    return result;
}

function run({ width = 640, height = 480, deltas = 30 } = {}) {
    const keyframeJpeg = encodeJpeg(screen(width, height), 85);
    const deltaJpeg = solid(48, 32, [220, 40, 40]);
    const legacy = runMode({ name: 'legacy-per-delta', framePacingMs: 0 }, keyframeJpeg, deltaJpeg, width, height, deltas);
    const coalesced = runMode({ name: 'coalesced-manual-flush', framePacingMs: 60000, flush: true }, keyframeJpeg, deltaJpeg, width, height, deltas);
    return {
        label: 'LOCAL_SYNTHETIC_PACING_BENCH_NOT_FIELD_EVIDENCE',
        node: process.version,
        platform: `${os.platform()} ${os.release()}`,
        cpu: os.cpus() && os.cpus()[0] ? os.cpus()[0].model : 'unknown',
        resolution: `${width}x${height}`,
        deltaCount: deltas,
        legacy,
        coalesced,
        ratios: {
            encodes: Number((legacy.encodes / Math.max(1, coalesced.encodes)).toFixed(2)),
            elapsed: Number((legacy.elapsedMs / Math.max(0.01, coalesced.elapsedMs)).toFixed(2)),
        },
        note: 'Synthetic tiles on this CPU only. It measures encode work removed by coalescing; it is not real-device latency, throughput or QFCore native-codec evidence.',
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
        width: numberAt('--width', 640),
        height: numberAt('--height', 480),
        deltas: numberAt('--deltas', 30),
    });
    const text = `${JSON.stringify(report, null, 2)}\n`;
    const outAt = args.indexOf('--out');
    if (outAt !== -1 && args[outAt + 1]) require('node:fs').writeFileSync(args[outAt + 1], text);
    process.stdout.write(text);
}

module.exports = { run };
