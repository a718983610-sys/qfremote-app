'use strict';

// V2 event-driven full-frame stream hub.
//
// Frames are pushed when the compositor produces a complete frame; consumers
// wait on a monotonically increasing frameSeq instead of polling snapshots. The
// hub carries no transport and no permission logic of its own: a caller-supplied
// authorize() decision is enforced fail-closed on open and revalidated while the
// session lives. Ordinary/trial fast requests are downgraded to snapshot mode;
// expired or withdrawn entitlements stop the stream and invoke release() so the
// input side can drop pressed keys. Tokens are kept outside the session
// descriptor and never logged by this module.

const { coversDisplay } = require('./frame-assembler');
const { jpegDimensions } = require('./video-compositor');
const { createEmitter } = require('./video-events');
const crypto = require('node:crypto');

const MAX_WAIT_MS = 5000;
const DEFAULT_MAX_SESSIONS = 64;
const MAX_JPEG_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 4096 * 2160;

function createFrameStreamHub(options = {}) {
    const clock = typeof options.clock === 'function' ? options.clock : Date.now;
    const authorize = options.authorize;
    const release = typeof options.release === 'function' ? options.release : null;
    const canStream = typeof options.canStream === 'function' ? options.canStream : () => true;
    const stallMs = Number.isSafeInteger(options.stallMs) && options.stallMs > 0 ? options.stallMs : 2000;
    const revalidateMs = Number.isSafeInteger(options.revalidateMs) && options.revalidateMs >= 0 ? options.revalidateMs : 15000;
    const maxWaitMs = Number.isSafeInteger(options.maxWaitMs) && options.maxWaitMs > 0
        ? Math.min(options.maxWaitMs, MAX_WAIT_MS) : MAX_WAIT_MS;
    const maxSessions = Number.isSafeInteger(options.maxSessions) && options.maxSessions > 0 ? options.maxSessions : DEFAULT_MAX_SESSIONS;
    if (typeof authorize !== 'function') throw new TypeError('authorize required');

    const sessions = new Map();
    const credentials = new Map();
    const emitter = createEmitter({ onError: options.onError });

    function now() {
        const value = clock();
        if (!Number.isFinite(value)) throw new TypeError('clock must return a finite time');
        return value;
    }

    function view(session) {
        return {
            sessionId: session.sessionId,
            generation: session.generation,
            mode: session.mode,
            tier: session.tier,
            downgraded: session.downgraded,
            reason: session.reason,
            connectedAt: session.connectedAt,
            frameSeq: session.latest ? session.latest.frameSeq : null,
            stalled: session.stalled,
            droppedFrames: session.droppedFrames,
        };
    }

    function checkAuthorization(session, mode) {
        const credential = credentials.get(session.sessionId);
        if (!credential) return { ok: false, code: 'AUTH_UNAVAILABLE' };
        let decision;
        try {
            decision = authorize({
                token: credential.token,
                sessionId: session.sessionId,
                deviceId: session.deviceId,
                generation: session.generation,
                mode,
            });
        } catch {
            return { ok: false, code: 'AUTH_UNAVAILABLE' };
        }
        if (!decision || decision.ok !== true) return { ok: false, code: (decision && decision.code) || 'TOKEN_UNBOUND' };
        if (decision.entitlementCurrent !== true) return { ok: false, code: decision.code || 'ENTITLEMENT_REQUIRED' };
        if (decision.tier === 'expired' || decision.expired === true) return { ok: false, code: 'ENTITLEMENT_EXPIRED' };
        return { ok: true, tier: decision.tier, generation: decision.generation ?? session.generation };
    }

    function resolveWaiters(session, frame) {
        let delivered = 0;
        for (const waiter of [...session.waiters]) {
            if (frame && frame.frameSeq > waiter.afterSeq) {
                waiter.resolve(frame);
                delivered += 1;
            }
        }
        return delivered;
    }

    function closeWaiters(session, payload) {
        for (const waiter of [...session.waiters]) waiter.resolve(payload);
    }

    function stop(sessionId, code, reason) {
        const session = sessions.get(sessionId);
        if (!session || session.closed) return false;
        session.closed = true;
        sessions.delete(sessionId);
        credentials.delete(sessionId);
        closeWaiters(session, { closed: true, code, reason });
        emitter.emit('closed', { sessionId, code, reason });
        if (release) {
            try {
                release({ sessionId, code, reason, pressed: session.pressed ? [...session.pressed] : [] });
            } catch { /* release is best-effort; physical state is reported by V5 */ }
        }
        return true;
    }

    function open(request = {}) {
        const { sessionId, deviceId, generation, token, mode = 'stream' } = request;
        if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 128) return { ok: false, code: 'INVALID_SESSION' };
        if (typeof deviceId !== 'string' || deviceId.length < 1 || deviceId.length > 128) return { ok: false, code: 'INVALID_DEVICE' };
        if (!Number.isSafeInteger(generation) || generation < 1 || generation > Number.MAX_SAFE_INTEGER) return { ok: false, code: 'INVALID_GENERATION' };
        if (typeof token !== 'string' || token.length === 0) return { ok: false, code: 'TOKEN_UNBOUND' };
        if (!['stream', 'fast', 'snapshot'].includes(mode)) return { ok: false, code: 'INVALID_MODE' };
        const existing = sessions.get(sessionId);
        if (!existing && sessions.size >= maxSessions) return { ok: false, code: 'TOO_MANY_SESSIONS' };
        if (existing && existing.generation !== generation) {
            stop(sessionId, 'SESSION_REPLACED', 'generation-changed');
        }
        const current = sessions.get(sessionId);
        const effectiveRequested = mode === 'fast' ? 'stream' : mode;
        let decision;
        if (request.decision && request.decision.ok === true && request.decision.entitlementCurrent === true) {
            // Wiring may pass the decision it just obtained so authorization is
            // evaluated once per call. The same entitlement checks still apply.
            decision = request.decision;
        } else {
            try {
                decision = authorize({ token, sessionId, deviceId, generation, mode: effectiveRequested });
            } catch {
                return { ok: false, code: 'AUTH_UNAVAILABLE' };
            }
        }
        if (!decision || decision.ok !== true) return { ok: false, code: (decision && decision.code) || 'TOKEN_UNBOUND' };
        if (decision.entitlementCurrent !== true) return { ok: false, code: decision.code || 'ENTITLEMENT_REQUIRED' };
        if (decision.tier === 'expired' || decision.expired === true) return { ok: false, code: 'ENTITLEMENT_EXPIRED' };

        if (current && current.generation === generation) {
            current.tier = decision.tier;
            current.lastAuthAt = now();
            credentials.set(sessionId, { token });
            emitter.emit('resumed', { sessionId, generation });
            return { ok: true, ...view(current), resumed: true };
        }

        let actualMode = mode === 'fast' ? 'stream' : mode;
        let downgraded = false;
        let reason = null;
        let streaming = false;
        try { streaming = canStream() === true; } catch { streaming = false; }
        if ((mode === 'stream' || mode === 'fast') && (!streaming || decision.tier !== 'pro')) {
            actualMode = 'snapshot';
            downgraded = true;
            reason = streaming ? 'ordinary-snapshot' : 'codec-unavailable';
        }
        if (actualMode === 'snapshot' && (mode === 'stream' || mode === 'fast')) {
            downgraded = true;
        }

        const session = {
            sessionId,
            deviceId,
            generation,
            mode: actualMode,
            tier: decision.tier,
            downgraded,
            reason,
            connectedAt: now(),
            lastAuthAt: now(),
            lastFrameAt: null,
            stalled: false,
            droppedFrames: 0,
            latest: null,
            waiters: new Set(),
            consumers: new Set(),
            pressed: new Set(),
            closed: false,
        };
        sessions.set(sessionId, session);
        credentials.set(sessionId, { token });
        emitter.emit('opened', { sessionId, generation, mode: actualMode, downgraded, reason });
        return { ok: true, ...view(session), resumed: false };
    }

    function publish(sessionId, frame) {
        const session = sessions.get(sessionId);
        if (!session || session.closed) return { accepted: false, reason: 'closed' };
        if (!frame || typeof frame !== 'object') return { accepted: false, reason: 'invalid-frame' };
        const data = frame.data || frame.jpeg;
        const codec = frame && typeof frame.codec === 'string' ? frame.codec : 'jpeg';
        if (!(data instanceof Uint8Array) || data.length < 4 || data.length > MAX_JPEG_BYTES) {
            return { accepted: false, reason: 'invalid-jpeg' };
        }
        if (!Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height) ||
            frame.width < 1 || frame.height < 1 || frame.width * frame.height > MAX_PIXELS) {
            return { accepted: false, reason: 'invalid-geometry' };
        }
        const dims = codec === 'jpeg' ? jpegDimensions(data) : null;
        if (codec === 'jpeg') {
            if (!coversDisplay(dims,frame.width,frame.height) || dims.width * dims.height > MAX_PIXELS) {
                // A narrow strip or mismatched JPEG can never be published as a
                // complete frame.
                return { accepted: false, reason: 'incomplete-frame' };
            }
        } else if (codec !== 'h264') {
            return { accepted: false, reason: 'unsupported-codec' };
        }
        if (frame.complete !== true) return { accepted: false, reason: 'incomplete-frame' };
        if (!Number.isSafeInteger(frame.frameSeq) || frame.frameSeq < 1) return { accepted: false, reason: 'invalid-seq' };
        if (session.latest && frame.frameSeq <= session.latest.frameSeq) return { accepted: false, reason: 'stale-frame' };

        const payload = Buffer.from(data);
        const stored = Object.freeze({
            data: payload,
            codec,
            jpeg: codec === 'jpeg' ? payload : null,
            width: frame.width,
            height: frame.height,
            ...(dims && dims.height !== frame.height ? {encodedHeight:dims.height} : {}),
            frameSeq: frame.frameSeq,
            capturedAt: Number.isFinite(frame.capturedAt) ? frame.capturedAt : null,
            dirtyRects: Array.isArray(frame.dirtyRects) ? frame.dirtyRects.map((r) => ({ ...r })) : [],
            encodingSource: typeof frame.encodingSource === 'string' ? frame.encodingSource : 'bridge-composite',
            keyframe: frame.keyframe !== false,
        });
        session.latest = stored;
        session.lastFrameAt = now();
        const wasStalled = session.stalled;
        session.stalled = false;
        const delivered = resolveWaiters(session, stored);
        if (wasStalled) emitter.emit('recovered', { sessionId, frameSeq: stored.frameSeq });
        for (const consumer of [...session.consumers]) {
            try { consumer.push(stored); } catch { /* a slow consumer never blocks others */ }
        }
        emitter.emit('frame', { sessionId, frameSeq: stored.frameSeq, width: stored.width, height: stored.height });
        return { accepted: true, frameSeq: stored.frameSeq, delivered };
    }

    function latest(sessionId, afterSeq = 0) {
        const session = sessions.get(sessionId);
        if (!session || !session.latest) return null;
        if (Number.isSafeInteger(afterSeq) && afterSeq > 0 && session.latest.frameSeq <= afterSeq) return null;
        return session.latest;
    }

    function waitFrame(sessionId, afterSeq = 0, timeoutMs = MAX_WAIT_MS, signal) {
        const session = sessions.get(sessionId);
        if (!session) return Promise.resolve({ closed: true, code: 'SESSION_NOT_FOUND' });
        if (signal?.aborted) return Promise.resolve({ closed: true, code: 'CLIENT_CLOSED' });
        const seq = Number.isSafeInteger(afterSeq) && afterSeq > 0 ? afterSeq : 0;
        if (!session.stalled && session.latest && session.latest.frameSeq > seq) return Promise.resolve(session.latest);
        const wait = Number.isSafeInteger(timeoutMs) ? Math.min(maxWaitMs, Math.max(100, timeoutMs)) : maxWaitMs;
        return new Promise((resolve) => {
            const waiter = { afterSeq: seq, resolve: finish, timer: null };
            const onAbort = () => finish({ closed: true, code: 'CLIENT_CLOSED' });
            function finish(result) {
                if (!session.waiters.delete(waiter)) return;
                clearTimeout(waiter.timer);
                signal?.removeEventListener('abort', onAbort);
                resolve(result);
            }
            waiter.timer = setTimeout(() => {
                finish({ timeout: true, code: 'FRAME_WAIT_TIMEOUT', frameSeq: session.latest ? session.latest.frameSeq : null });
            }, wait);
            if (typeof waiter.timer.unref === 'function') waiter.timer.unref();
            session.waiters.add(waiter);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }

    function attachConsumer(sessionId, consumer) {
        const session = sessions.get(sessionId);
        if (!session) return null;
        if (!consumer || typeof consumer.push !== 'function') throw new TypeError('consumer.push required');
        session.consumers.add(consumer);
        return () => session.consumers.delete(consumer);
    }

    function notePressed(sessionId, pressedKeys) {
        const session = sessions.get(sessionId);
        if (!session) return false;
        session.pressed = new Set(Array.isArray(pressedKeys) ? pressedKeys : []);
        return true;
    }

    function tick() {
        const current = now();
        for (const session of [...sessions.values()]) {
            if (session.closed) continue;
            if (session.mode === 'stream' && session.lastFrameAt !== null && !session.stalled && current - session.lastFrameAt >= stallMs) {
                session.stalled = true;
                emitter.emit('stalled', {
                    sessionId: session.sessionId,
                    frameSeq: session.latest ? session.latest.frameSeq : null,
                    frameAgeMs: current - session.lastFrameAt,
                    code: 'FRAME_STALE',
                });
            }
            if (revalidateMs > 0 && current - session.lastAuthAt >= revalidateMs) {
                const check = checkAuthorization(session, session.mode);
                if (!check.ok) {
                    stop(session.sessionId, check.code, 'authorization-recheck');
                    continue;
                }
                if (session.mode === 'stream' && check.tier !== 'pro') {
                    stop(session.sessionId, 'ENTITLEMENT_DOWNGRADED', 'entitlement-no-longer-pro');
                    continue;
                }
                session.tier = check.tier;
                session.lastAuthAt = current;
            }
        }
        return sessions.size;
    }

    function revalidate(sessionId) {
        const session = sessions.get(sessionId);
        if (!session) return { ok: false, code: 'SESSION_NOT_FOUND' };
        const check = checkAuthorization(session, session.mode);
        session.lastAuthAt = now();
        if (!check.ok) {
            stop(sessionId, check.code, 'authorization-recheck');
            return { ok: false, code: check.code };
        }
        session.tier = check.tier;
        return { ok: true, tier: check.tier };
    }

    function revoke(sessionId, code = 'ENTITLEMENT_REVOKED', reason = 'revoked') {
        return stop(sessionId, code, reason);
    }

    function close(sessionId, reason = 'closed') {
        return stop(sessionId, 'SESSION_CLOSED', reason);
    }

    function closeAll(code = 'SESSION_CLOSED', reason = 'close-all') {
        let closedCount = 0;
        for (const sessionId of [...sessions.keys()]) {
            if (stop(sessionId, code, reason)) closedCount += 1;
        }
        return closedCount;
    }

    // A slow stream consumer discards intermediate frames and keeps the newest.
    // The counter makes that visible in health() instead of silently hiding lag.
    function noteConsumerDrop(sessionId, count = 1) {
        const session = sessions.get(sessionId);
        if (!session) return false;
        const value = Number.isSafeInteger(count) && count > 0 ? count : 1;
        session.droppedFrames += value;
        return true;
    }

    function get(sessionId) {
        const session = sessions.get(sessionId);
        return session ? view(session) : null;
    }

    function checkAccess(sessionId, token) {
        const session = sessions.get(sessionId);
        const credential = credentials.get(sessionId);
        if (!session || !credential) return { ok: false, code: 'SESSION_NOT_FOUND' };
        if (typeof token !== 'string' || token.length === 0) return { ok: false, code: 'TOKEN_UNBOUND' };
        const presented = crypto.createHash('sha256').update(token).digest();
        const stored = crypto.createHash('sha256').update(credential.token).digest();
        if (!crypto.timingSafeEqual(presented, stored)) return { ok: false, code: 'TOKEN_MISMATCH' };
        const check = checkAuthorization(session, session.mode);
        if (check.ok !== true) {
            stop(sessionId, check.code, 'authorization-check');
            return { ok: false, code: check.code };
        }
        session.tier = check.tier;
        session.lastAuthAt = now();
        return { ok: true, tier: check.tier, mode: session.mode, generation: session.generation };
    }

    function describe() {
        return [...sessions.values()].map(view);
    }

    function stats() {
        return {
            sessions: sessions.size,
            waiting: [...sessions.values()].reduce((n, s) => n + s.waiters.size, 0),
            droppedFrames: [...sessions.values()].reduce((n, s) => n + s.droppedFrames, 0),
        };
    }

    return Object.freeze({
        open,
        publish,
        latest,
        waitFrame,
        attachConsumer,
        notePressed,
        tick,
        revalidate,
        revoke,
        close,
        closeAll,
        noteConsumerDrop,
        get,
        checkAccess,
        describe,
        stats,
        on: emitter.on,
        off: emitter.off,
        stallMs,
    });
}

module.exports = { createFrameStreamHub, MAX_WAIT_MS, DEFAULT_MAX_SESSIONS };
