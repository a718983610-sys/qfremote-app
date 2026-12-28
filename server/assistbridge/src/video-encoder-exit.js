'use strict';

// Native encoding exit + explicit tile fallback.
//
// QFCore's native H.264 output is NOT connected here. This module defines the
// exit an integrator must supply and, when that exit is absent or fails, keeps
// producing complete bridge-composited JPEG frames (tiles). It never reports a
// native codec it did not verify: a native adapter must carry provenance from
// the host build, otherwise its output is treated as unverified and the tile
// path is used with a reason.
//
// The result contract is consumed by the stream hub; "kind" is one of
// native | tile-fallback | unavailable, and kernelConnected is always false on
// this side of the boundary.

function createEncoderExit(options = {}) {
    const native = options.native || null;
    const codec = options.codec || null;
    const quality = Number.isSafeInteger(options.quality) && options.quality >= 30 && options.quality <= 95 ? options.quality : 80;
    const requireProvenance = options.requireProvenance !== false;
    let forcedFallback = null;
    let nativeFailures = 0;

    function probe() {
        if (!native || typeof native.encode !== 'function') return { available: false, reason: 'no-native-exit' };
        if (requireProvenance && (typeof native.provenance !== 'string' || native.provenance.length < 8)) {
            return { available: false, reason: 'native-provenance-unverified' };
        }
        return { available: true, reason: null, provenance: native.provenance || null };
    }

    function fallback(frame, reason) {
        let jpeg = frame.jpeg;
        if (!jpeg && typeof frame.fallbackJpeg === 'function') {
            try { jpeg = frame.fallbackJpeg(); } catch { /* failed composite */ }
            if (!(jpeg instanceof Uint8Array) || !jpeg.length) {
                return { ok: false, kind: 'unavailable', reason: 'tile-encode-failed' };
            }
        }
        if (jpeg instanceof Uint8Array && jpeg.length > 0) {
            return {
                ok: true,
                kind: 'tile-fallback',
                data: Buffer.from(jpeg),
                codec: 'jpeg',
                encodingSource: frame.encodingSource || 'bridge-composite',
                nativeEncoder: false,
                fallbackReason: reason,
                width: frame.width,
                height: frame.height,
                frameSeq: frame.frameSeq ?? null,
                capturedAt: frame.capturedAt ?? null,
                kernelConnected: false,
                keyframe: true,
            };
        }
        if (!codec || typeof codec.encode !== 'function') return { ok: false, kind: 'unavailable', reason: 'no-codec' };
        let encoded;
        try {
            encoded = codec.encode({ width: frame.width, height: frame.height, data: frame.data }, quality);
        } catch {
            return { ok: false, kind: 'unavailable', reason: 'tile-encode-failed' };
        }
        const bytes = encoded && encoded.data instanceof Uint8Array ? encoded.data : null;
        if (!bytes || bytes.length === 0) return { ok: false, kind: 'unavailable', reason: 'tile-encode-invalid' };
        return {
            ok: true,
            kind: 'tile-fallback',
            data: Buffer.from(bytes),
            codec: 'jpeg',
            encodingSource: 'bridge-composite',
            nativeEncoder: false,
            fallbackReason: reason,
            width: frame.width,
            height: frame.height,
            frameSeq: frame.frameSeq ?? null,
            capturedAt: frame.capturedAt ?? null,
            kernelConnected: false,
            keyframe: true,
        };
    }

    function encode(frame) {
        if (!frame || !Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height) ||
            frame.width < 1 || frame.height < 1) {
            return { ok: false, kind: 'unavailable', reason: 'invalid-frame' };
        }
        const hasRaster = frame.data instanceof Uint8Array && frame.data.length === frame.width * frame.height * 4;
        const hasJpeg = frame.jpeg instanceof Uint8Array && frame.jpeg.length > 0;
        if (!hasRaster && !hasJpeg) return { ok: false, kind: 'unavailable', reason: 'invalid-frame' };
        const capability = probe();
        if (forcedFallback !== null) return fallback(frame, forcedFallback);
        if (!capability.available) return fallback(frame, capability.reason);
        if (!hasRaster) return fallback(frame, 'native-needs-raster');
        let nativeResult;
        try {
            nativeResult = native.encode({
                width: frame.width,
                height: frame.height,
                data: frame.data,
                frameSeq: frame.frameSeq ?? null,
                capturedAt: frame.capturedAt ?? null,
                keyframe: true,
            });
        } catch {
            nativeFailures += 1;
            return fallback(frame, 'native-encode-failed');
        }
        if (!nativeResult || nativeResult.ok !== true || !(nativeResult.data instanceof Uint8Array) ||
            nativeResult.data.length < 4 || !['jpeg', 'h264'].includes(nativeResult.codec)) {
            nativeFailures += 1;
            return fallback(frame, 'native-output-invalid');
        }
        return {
            ok: true,
            kind: 'native',
            data: Buffer.from(nativeResult.data),
            codec: nativeResult.codec,
            encodingSource: 'qfcore-native',
            nativeEncoder: true,
            fallbackReason: null,
            width: frame.width,
            height: frame.height,
            frameSeq: frame.frameSeq ?? null,
            capturedAt: frame.capturedAt ?? null,
            kernelConnected: false,
            provenance: capability.provenance,
            keyframe: nativeResult.keyframe !== false,
        };
    }

    function forceFallback(reason) {
        forcedFallback = typeof reason === 'string' && reason.length > 0 ? reason : 'forced-fallback';
    }

    function state() {
        return { probe: probe(), forcedFallback, nativeFailures, kernelConnected: false };
    }

    return Object.freeze({ encode, probe, forceFallback, state });
}

module.exports = { createEncoderExit };
