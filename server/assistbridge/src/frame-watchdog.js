'use strict';

// V3 frame watchdog.
//
// Snapshot freshness keeps its existing 30 s window (SNAPSHOT_FRESH_MS). Stream
// mode uses its own tight thresholds: a frame older than staleMs is reported as
// FRAME_STALE and a keyframe is requested; if no newer complete frame arrives by
// abortMs the stream must be stopped with FRAME_STALE instead of hanging
// silently. Thresholds are explicit, not inferred from the snapshot path.

const SNAPSHOT_FRESH_MS = 30000;

function createFrameWatchdog(options = {}) {
    const clock = typeof options.clock === 'function' ? options.clock : Date.now;
    const staleMs = Number.isSafeInteger(options.staleMs) && options.staleMs > 0 ? options.staleMs : 2000;
    const abortMs = Number.isSafeInteger(options.abortMs) && options.abortMs > staleMs ? options.abortMs : 5000;
    const retryMs = Number.isSafeInteger(options.keyframeRetryMs) && options.keyframeRetryMs > 0 ? options.keyframeRetryMs : 1000;
    const requestKeyframe = typeof options.requestKeyframe === 'function' ? options.requestKeyframe : null;
    const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;

    if (abortMs <= staleMs) throw new TypeError('abortMs must exceed staleMs');
    const startedAt = clock();
    if (!Number.isFinite(startedAt)) throw new TypeError('clock must return a finite time');
    let lastFrameAt = null;
    let lastFrameSeq = null;
    let lastRequestAt = null;
    let stalled = false;
    let aborted = false;
    let closed = false;
    let requested = 0;

    function emit(kind, extra = {}) {
        if (!onEvent) return;
        try {
            onEvent(Object.freeze({
                kind,
                code: kind === 'stalled' || kind === 'aborted' ? 'FRAME_STALE' : null,
                frameSeq: lastFrameSeq,
                staleMs,
                abortMs,
                ...extra,
            }));
        } catch { /* observer errors never change state */ }
    }

    function noteFrame(frame) {
        if (closed || aborted) return false;
        if (!frame || !Number.isSafeInteger(frame.frameSeq) || frame.frameSeq < 1) return false;
        if (lastFrameSeq !== null && frame.frameSeq <= lastFrameSeq) return false;
        const now = clock();
        if (!Number.isFinite(now)) return false;
        lastFrameSeq = frame.frameSeq;
        lastFrameAt = now;
        const wasStalled = stalled;
        stalled = false;
        if (wasStalled) emit('recovered', { frameAgeMs: 0 });
        return true;
    }

    function request(reason, now) {
        if (!requestKeyframe) return false;
        if (lastRequestAt !== null && now - lastRequestAt < retryMs) return false;
        lastRequestAt = now;
        requested += 1;
        try {
            requestKeyframe({ reason, frameSeq: lastFrameSeq, requestedAt: now });
            return true;
        } catch {
            return false;
        }
    }

    function tick() {
        if (closed || aborted) return { stalled, aborted };
        const now = clock();
        if (!Number.isFinite(now)) return { stalled, aborted };
        const base = lastFrameAt === null ? startedAt : lastFrameAt;
        const age = now - base;
        if (!stalled && age >= staleMs) {
            stalled = true;
            emit('stalled', { frameAgeMs: age });
            request('stalled', now);
        } else if (stalled && age >= abortMs) {
            aborted = true;
            emit('aborted', { frameAgeMs: age });
        } else if (stalled) {
            request('stalled-retry', now);
        }
        return { stalled, aborted };
    }

    function close() {
        closed = true;
    }

    function state() {
        return { stalled, aborted, closed, frameSeq: lastFrameSeq, lastFrameAt, requested, staleMs, abortMs };
    }

    return Object.freeze({ noteFrame, tick, close, state });
}

function snapshotFrameFresh(capturedAt, now = Date.now(), maxAgeMs = SNAPSHOT_FRESH_MS) {
    if (!Number.isFinite(capturedAt) || !Number.isFinite(now) || !Number.isFinite(maxAgeMs) || maxAgeMs < 1) return false;
    const age = now - capturedAt;
    return age >= 0 && age <= maxAgeMs;
}

module.exports = { createFrameWatchdog, snapshotFrameFresh, SNAPSHOT_FRESH_MS };
