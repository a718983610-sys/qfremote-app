'use strict';
const { coversDisplay } = require('./frame-assembler');

// V1 isolated full-frame compositor.
//
// The bridge transports a full JPEG at (0,0) followed by independent JPEG
// rectangles at arbitrary (x,y). Snapshot consumers must never be handed a
// narrow rectangle as if it were a complete screen. This module keeps one RGBA
// raster, applies ordered deltas by coordinate and only re-encodes a complete
// frame. Codec is injected explicitly (decode/encode) and is never assumed from
// host parameters; output is always labelled bridge-composite.
//
// It is intentionally inert without a codec: callers then keep the existing
// snapshot path and report why. No permission, transport or configuration
// entry is changed here.

const MAX_PIXELS_DEFAULT = 4096 * 2160;
const MAX_BYTES_DEFAULT = 8 * 1024 * 1024;
const MAX_DIRTY_RECTS = 256;

function jpegDimensions(jpeg) {
    const bytes = jpeg instanceof Uint8Array ? jpeg : null;
    if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 3 < bytes.length) {
        if (bytes[offset] !== 0xff) return null;
        let marker = bytes[offset + 1];
        while (marker === 0xff && offset + 2 < bytes.length) {
            offset += 1;
            marker = bytes[offset + 1];
        }
        offset += 2;
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
        if (offset + 1 >= bytes.length) return null;
        const length = (bytes[offset] << 8) | bytes[offset + 1];
        if (length < 2 || offset + length > bytes.length) return null;
        if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
            if (length < 7) return null;
            const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
            const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
            if (width < 1 || height < 1) return null;
            return { width, height };
        }
        offset += length;
    }
    return null;
}

function createVideoCompositor(options = {}) {
    const codec = options.codec || null;
    const maxPixels = Number.isSafeInteger(options.maxPixels) && options.maxPixels > 0 ? options.maxPixels : MAX_PIXELS_DEFAULT;
    const maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_BYTES_DEFAULT;
    const quality = Number.isSafeInteger(options.quality) && options.quality >= 30 && options.quality <= 95 ? options.quality : 80;
    const available = !!(codec && typeof codec.decode === 'function' && typeof codec.encode === 'function');

    let raster = null;
    let width = 0;
    let height = 0;
    let cache = null;
    // The sequence watermark includes refused packets. Only accepted pixels
    // may advance the image timestamp and sequence observed by consumers.
    let highWater = null;
    let appliedSeq = null;
    let appliedAt = null;
    let dirtyRects = [];
    let lastReject = null;
    let frames = 0;
    let resets = 0;

    function reject(reason) {
        lastReject = reason;
        return { ok: false, reason };
    }

    // Raster loss is not a new stream epoch: the sequence watermark survives so
    // an older full frame can never resurrect a rejected baseline. Only an
    // explicit reset() (new session / new generation) clears the watermark.
    function invalidate() {
        if (raster) raster.fill(0);
        raster = null;
        cache = null;
        appliedSeq = null;
        appliedAt = null;
        dirtyRects = [];
        width = 0;
        height = 0;
    }

    function reset() {
        invalidate();
        highWater = null;
        dirtyRects = [];
        resets += 1;
    }

    function addDirty(x, y, w, h) {
        if (w <= 0 || h <= 0) return;
        dirtyRects.push({ x, y, w, h });
        if (dirtyRects.length > MAX_DIRTY_RECTS) {
            // Coalesce to the bounding box; correctness does not depend on the
            // report being minimal.
            let minX = Infinity, minY = Infinity, maxX = 0, maxY = 0;
            for (const r of dirtyRects) {
                minX = Math.min(minX, r.x);
                minY = Math.min(minY, r.y);
                maxX = Math.max(maxX, r.x + r.w);
                maxY = Math.max(maxY, r.y + r.h);
            }
            dirtyRects = [{ x: minX, y: minY, w: maxX - minX, h: maxY - minY }];
        }
    }

    function receive(tile) {
        if (!available) return reject('codec-unavailable');
        if (!tile || typeof tile !== 'object') return reject('invalid-tile');
        const { x, y, w, h, jpeg, seq, capturedAt } = tile;
        const ints = [x, y, w, h, seq];
        if (!ints.every(Number.isSafeInteger) || x < 0 || y < 0 || w < 1 || h < 1 || seq < 0 || seq >= Number.MAX_SAFE_INTEGER) return reject('invalid-tile');
        if (!(jpeg instanceof Uint8Array) || jpeg.length < 4 || jpeg.length > maxBytes) return reject('invalid-jpeg-size');
        if (w * h > maxPixels) return reject('geometry-too-large');
        if (highWater !== null && seq <= highWater) return reject('stale-seq');
        // A structurally observed tile consumes its sequence even if it is
        // later refused: the same sequence can never be replayed as a different
        // image. Recovery uses a newer sequence (the host counter advances).
        highWater = seq;

        const dims = jpegDimensions(jpeg);
        if (!dims) return reject('invalid-jpeg');
        const keyframe = x === 0 && y === 0 && coversDisplay(dims,w,h);
        if (!keyframe && (x + dims.width > w || y + dims.height > h)) {
            invalidate();
            return reject('out-of-bounds-tile');
        }
        if (dims.width * dims.height > maxPixels) return reject('tile-too-large');

        if (capturedAt != null && !Number.isFinite(capturedAt)) return reject('invalid-tile');

        if (!keyframe) {
            if (!raster) return reject('no-baseline');
            if (seq !== appliedSeq + 1) {
                invalidate();
                return reject('sequence-gap');
            }
            if (width !== w || height !== h) {
                invalidate();
                return reject('geometry-mismatch');
            }
        }

        let decoded;
        try {
            decoded = codec.decode(jpeg, { useTArray: true, formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: 64, maxMemoryUsageInMB: 256 });
        } catch {
            invalidate();
            return reject('decode-failed');
        }
        if (!decoded || decoded.width !== dims.width || decoded.height !== dims.height ||
            !(decoded.data instanceof Uint8Array) || decoded.data.length !== dims.width * dims.height * 4) {
            invalidate();
            return reject('decode-mismatch');
        }
        const pixels = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);

        if (keyframe) {
            invalidate();
            width = w;
            height = h;
            raster = Buffer.from(pixels.subarray(0, w * h * 4));
            appliedSeq = seq;
            appliedAt = capturedAt ?? null;
            addDirty(0, 0, w, h);
            frames += 1;
            return { ok: true, kind: 'keyframe', tileSeq: seq, frameSeq: seq + 1, width, height };
        }

        // Row-wise copy of the decoded rectangle onto the existing raster.
        for (let row = 0; row < dims.height; row += 1) {
            const from = row * dims.width * 4;
            const to = ((y + row) * width + x) * 4;
            pixels.copy(raster, to, from, from + dims.width * 4);
        }
        cache = null;
        appliedSeq = seq;
        appliedAt = capturedAt ?? null;
        addDirty(x, y, dims.width, dims.height);
        frames += 1;
        return { ok: true, kind: 'delta', tileSeq: seq, frameSeq: seq + 1, width, height };
    }

    function image() {
        if (!available || !raster) return null;
        if (!cache) {
            let encoded;
            try {
                encoded = codec.encode({ width, height, data: raster }, quality);
            } catch {
                invalidate();
                lastReject = 'encode-failed';
                return null;
            }
            const bytes = encoded && encoded.data instanceof Uint8Array ? encoded.data : null;
            const outDims = bytes ? jpegDimensions(bytes) : null;
            if (!bytes || bytes.length > maxBytes || !outDims || outDims.width !== width || outDims.height !== height) {
                invalidate();
                lastReject = 'encode-mismatch';
                return null;
            }
            cache = Buffer.from(bytes);
        }
        const rects = dirtyRects.map((r) => ({ ...r }));
        dirtyRects = [];
        return {
            jpeg: Buffer.from(cache),
            width,
            height,
            frameSeq: appliedSeq + 1,
            tileSeq: appliedSeq,
            capturedAt: appliedAt,
            dirtyRects: rects,
            encodingSource: 'bridge-composite',
        };
    }

    function raw({ consumeDirty = false } = {}) {
        if (!available || !raster) return null;
        const rects = dirtyRects.map((r) => ({ ...r }));
        if (consumeDirty) dirtyRects = [];
        return {
            data: Buffer.from(raster),
            width,
            height,
            frameSeq: appliedSeq + 1,
            tileSeq: appliedSeq,
            capturedAt: appliedAt,
            dirtyRects: rects,
        };
    }

    function state() {
        return {
            available,
            valid: !!raster,
            width,
            height,
            highWater,
            frames,
            resets,
            dirtyRects: dirtyRects.length,
            lastReject,
            cached: !!cache,
        };
    }

    return Object.freeze({ available, receive, image, raw, invalidate, reset, state });
}

module.exports = { createVideoCompositor, jpegDimensions, MAX_PIXELS_DEFAULT, MAX_BYTES_DEFAULT };
