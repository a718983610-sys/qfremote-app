'use strict';

// Production wiring for the isolated video path, with the gate OFF by default.
//
// Nothing here changes an existing permission, transport or configuration entry.
// The caller supplies the authorization decision, the host operation channel,
// the keyframe request and the local input-release hook. This module assembles
// V1 compositor + encoder exit + V2 stream hub + V3 watchdog + V4 batch + V5
// receipt channel. If a dependency is absent it fails closed or downgrades to
// the existing snapshot path and says why; it never claims the QFCore kernel is
// connected, a host receipt exists, or keys were physically released.
//
// V7 experience layer (opt-in through config.experience):
//   - coalesce: deltas arriving inside one pacing window are composed into a
//     single complete frame encode instead of one full-frame JPEG per delta;
//   - request a keyframe on stream open / after a rejected tile (rate-limited);
//   - health() exposes frame age, encode cost, coalescing and queue state for
//     reconnect and UI decisions; flush() drains buffered deltas deterministically.
// The default 'legacy' profile keeps the exact synchronous semantics of V1-V6.

const { createVideoCompositor } = require('./video-compositor');
const { createEncoderExit } = require('./video-encoder-exit');
const { createFrameStreamHub } = require('./frame-stream');
const { createFrameWatchdog } = require('./frame-watchdog');
const { createBatchRuntime } = require('./batch-runtime');
const { createReceiptChannel } = require('./host-receipt');

const EXPERIENCE_PROFILES = Object.freeze({
    legacy: Object.freeze({
        framePacingMs: 0, requestKeyframeOnOpen: false, keyframeOnReject: false,
        adaptivePacing: false, maxPacingMs: 50, keyframeRequestGapMs: 500,
    }),
    responsive: Object.freeze({
        framePacingMs: 8, requestKeyframeOnOpen: true, keyframeOnReject: true,
        adaptivePacing: false, maxPacingMs: 50, keyframeRequestGapMs: 500,
    }),
    balanced: Object.freeze({
        framePacingMs: 16, requestKeyframeOnOpen: true, keyframeOnReject: true,
        adaptivePacing: false, maxPacingMs: 50, keyframeRequestGapMs: 500,
    }),
    eco: Object.freeze({
        framePacingMs: 33, requestKeyframeOnOpen: true, keyframeOnReject: true,
        adaptivePacing: true, maxPacingMs: 66, keyframeRequestGapMs: 750,
    }),
});

// A rejected tile in these categories means the complete baseline is missing or
// no longer trustworthy; asking the host for a fresh keyframe is the recovery.
const KEYFRAME_ON_REJECT_REASONS = Object.freeze([
    'no-baseline', 'sequence-gap', 'geometry-mismatch', 'decode-failed', 'decode-mismatch',
    'invalid-jpeg', 'invalid-jpeg-size', 'out-of-bounds-tile', 'invalid-tile',
]);

function resolveConfig(raw = {}) {
    const profileName = raw.experience === undefined ? 'legacy' : raw.experience;
    if (typeof profileName !== 'string' || !Object.prototype.hasOwnProperty.call(EXPERIENCE_PROFILES, profileName)) {
        throw new TypeError(`unknown experience profile: ${String(profileName)}`);
    }
    const p = EXPERIENCE_PROFILES[profileName];
    const int = (value, fallback, min) => Number.isSafeInteger(value) && value >= min ? value : fallback;
    const bool = (value, fallback) => typeof value === 'boolean' ? value : fallback;
    const cfg = {
        enabled: raw.enabled === true,
        profile: profileName,
        framePacingMs: int(raw.framePacingMs, p.framePacingMs, 0),
        requestKeyframeOnOpen: bool(raw.requestKeyframeOnOpen, p.requestKeyframeOnOpen),
        keyframeOnReject: bool(raw.keyframeOnReject, p.keyframeOnReject),
        adaptivePacing: bool(raw.adaptivePacing, p.adaptivePacing),
        maxPacingMs: int(raw.maxPacingMs, p.maxPacingMs, 1),
        keyframeRequestGapMs: int(raw.keyframeRequestGapMs, p.keyframeRequestGapMs, 0),
        staleMs: raw.staleMs ?? 2000,
        abortMs: raw.abortMs ?? 5000,
        maxWaitMs: raw.maxWaitMs ?? 5000,
        receiptTtlMs: raw.receiptTtlMs ?? 2000,
        batchTimeoutMs: raw.batchTimeoutMs ?? 30000,
        frameAfterWaitMs: raw.frameAfterWaitMs ?? 300,
        revalidateMs: raw.revalidateMs ?? 15000,
    };
    if (cfg.maxPacingMs < cfg.framePacingMs) cfg.maxPacingMs = cfg.framePacingMs;
    return cfg;
}

function monotonicMs() {
    return Number(process.hrtime.bigint()) / 1e6;
}

function createVideoService(options = {}) {
    const clock = typeof options.clock === 'function' ? options.clock : Date.now;
    const authorize = options.authorize;
    const codec = options.codec || null;
    const nativeEncoder = options.nativeEncoder || null;
    const sendHostOp = typeof options.sendHostOp === 'function' ? options.sendHostOp : null;
    const requestKeyframe = typeof options.requestKeyframe === 'function' ? options.requestKeyframe : null;
    const releaseInput = typeof options.releaseInput === 'function' ? options.releaseInput : null;
    const receiptKey = typeof options.receiptKey === 'function' ? options.receiptKey : null;
    const sendAuditAck = typeof options.sendAuditAck === 'function' ? options.sendAuditAck : null;
    const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
    const config = resolveConfig(options.config || {});
    if (typeof authorize !== 'function') throw new TypeError('authorize required');

    const states = new Map();
    const bindings = new Map();
    const encoder = createEncoderExit({ native: nativeEncoder, codec });
    let disposed = false;

    function emit(kind, payload) {
        if (!onEvent) return;
        try { onEvent(Object.freeze({ kind, ...payload })); } catch { /* audit only */ }
    }

    function pressedFromAction(action) {
        const payload = action.payload || {};
        if (action.kind === 'key' && typeof payload.key === 'string') {
            if (payload.action === 'down') return `key:${payload.key}`;
            if (payload.action === 'up') return `-key:${payload.key}`;
        }
        if (action.kind === 'mouse' && typeof payload.button === 'string') {
            if (payload.action === 'down') return `mouse:${payload.button}`;
            if (payload.action === 'up') return `-mouse:${payload.button}`;
        }
        return null;
    }

    function track(state, action) {
        const delta = pressedFromAction(action);
        if (!delta) return;
        if (delta.startsWith('-')) state.pressed.delete(delta.slice(1));
        else if (state.pressed.size < 32) state.pressed.add(delta);
    }

    function releaseSession(sessionId, reason = 'session-closed') {
        const state = states.get(sessionId);
        const pressed = state ? [...state.pressed] : [];
        let local = null;
        if (releaseInput) {
            try { local = releaseInput({ sessionId, reason, pressed, physicalReleaseVerified: false }); } catch { local = { failed: true }; }
        }
        if (state && state.channel && sendHostOp && pressed.length > 0) {
            for (const release of state.channel.releaseAll(pressed)) {
                if (!release.request) continue;
                Promise.resolve()
                    .then(() => sendHostOp({ sessionId, generation: state.generation }, release.request))
                    .catch(() => {});
            }
        }
        if (state) state.pressed.clear();
        const payload = {
            sessionId,
            reason,
            pressed,
            releaseRequested: pressed.length > 0,
            localRelease: local,
            physicalReleaseVerified: false,
        };
        emit('released', payload);
        return payload;
    }

    const hub = createFrameStreamHub({
        clock,
        authorize,
        canStream: () => !!codec,
        stallMs: config.staleMs,
        maxWaitMs: config.maxWaitMs,
        revalidateMs: config.revalidateMs,
        release: ({ sessionId, reason }) => {
            // stop() is synchronous. Do not leave a timer, raster or batch from
            // a closed session available to a same-ID reopen before tick().
            const state = states.get(sessionId);
            releaseSession(sessionId, reason);
            if (state && states.get(sessionId) === state) {
                states.delete(sessionId);
                teardownState(state);
            }
        },
        onError: (error, event) => emit('listener-error', { event, message: String(error && error.message) }),
    });

    function requestKeyframeThrottled(state, reason) {
        if (!requestKeyframe || !state) return false;
        const now = clock();
        if (state.lastKeyframeRequestAt !== null && now - state.lastKeyframeRequestAt < config.keyframeRequestGapMs) return false;
        state.lastKeyframeRequestAt = now;
        state.stats.keyframeRequests += 1;
        try {
            requestKeyframe({ sessionId: state.sessionId, reason });
            emit('keyframe-requested', { sessionId: state.sessionId, reason });
            return true;
        } catch {
            return false;
        }
    }

    hub.on('stalled', ({ sessionId, frameAgeMs, code }) => {
        const state = states.get(sessionId);
        if (!state) return;
        requestKeyframeThrottled(state, 'stalled');
        emit('stalled', { sessionId, frameAgeMs, code });
    });

    function newStats() {
        return {
            tiles: 0, acceptedTiles: 0, rejectedTiles: 0,
            publishedFrames: 0, coalescedTiles: 0, encodeCount: 0,
            encodeMsLast: 0, encodeMsEma: 0, encodeMsMax: 0,
            keyframeRequests: 0, rejectedPublishes: 0,
        };
    }

    function buildState(sessionId, generation, opened) {
        const state = {
            sessionId,
            generation,
            deviceId: null,
            mode: opened.mode,
            tier: opened.tier,
            downgraded: opened.downgraded,
            reason: opened.reason,
            compositor: codec ? createVideoCompositor({ codec }) : null,
            channel: null,
            batch: null,
            watchdog: null,
            pressed: new Set(),
            activeBatch: null,
            closed: false,
            dirty: false,
            flushTimer: null,
            lastPublishAt: -Infinity,
            lastTileAt: null,
            tilesSincePublish: 0,
            lastKeyframeRequestAt: null,
            stats: newStats(),
        };
        if (receiptKey) {
            let key = null;
            try { key = receiptKey({ sessionId, generation }); } catch { key = null; }
            if (Buffer.isBuffer(key) && key.length >= 32) {
                state.channel = createReceiptChannel({
                    clock,
                    key,
                    sessionId,
                    generation,
                    protocolVersion: options.receiptProtocolVersion===2 ? 2 : 1,
                    ttlMs: config.receiptTtlMs,
                    sendAck: sendAuditAck || undefined,
                    onEvent: (event) => emit('receipt', { sessionId, ...event }),
                });
            }
        }
        if (state.mode === 'stream') {
            state.watchdog = createFrameWatchdog({
                clock,
                staleMs: config.staleMs,
                abortMs: config.abortMs,
                requestKeyframe: (request) => requestKeyframeThrottled(state, request.reason),
                onEvent: (event) => {
                    emit('watchdog', { sessionId, ...event });
                    if (event.kind === 'aborted') hub.revoke(sessionId, 'FRAME_STALE', 'no-new-frame');
                },
            });
        }
        state.batch = createBatchRuntime({
            clock,
            defaultTimeoutMs: config.batchTimeoutMs,
            frameAfterWaitMs: config.frameAfterWaitMs,
            frameSource: {
                latest: () => state.closed ? null : hub.latest(sessionId, 0),
                waitAfter: (afterSeq, waitMs) => state.closed ? null : hub.waitFrame(sessionId, afterSeq, Math.min(waitMs, config.maxWaitMs)),
            },
            release: (payload) => {
                if (!state.closed && states.get(sessionId) === state) releaseSession(sessionId, `batch-${payload.reason}`);
            },
            execute: (action, context) => executeAction(state, action, context),
        });
        return state;
    }

    function clearFlushTimer(state) {
        if (state.flushTimer) {
            clearTimeout(state.flushTimer);
            state.flushTimer = null;
        }
    }

    function teardownState(state) {
        state.closed = true;
        if (state.activeBatch !== null) state.batch.cancel(state.activeBatch, 'session-closed');
        clearFlushTimer(state);
        state.dirty = false;
        if (state.watchdog) state.watchdog.close();
        if (state.channel) state.channel.disconnect('session-closed');
        if (state.compositor) state.compositor.invalidate();
    }

    function effectivePacing(state) {
        const base = config.framePacingMs;
        if (base <= 0) return 0;
        if (!config.adaptivePacing) return base;
        return Math.min(config.maxPacingMs, Math.max(base, Math.ceil(state.stats.encodeMsEma || 0)));
    }

    function scheduleFlush(state, delayMs) {
        if (state.flushTimer || state.closed) return;
        state.flushTimer = setTimeout(() => {
            state.flushTimer = null;
            flushState(state, false);
        }, Math.max(1, Math.ceil(delayMs)));
    }

    function flushState(state, force) {
        if (!state || state.closed || disposed || !state.compositor || !state.dirty) return null;
        const now = clock();
        const pacing = effectivePacing(state);
        if (!force && pacing > 0 && state.lastPublishAt !== -Infinity && now - state.lastPublishAt < pacing) {
            scheduleFlush(state, pacing - (now - state.lastPublishAt));
            return null;
        }
        clearFlushTimer(state);
        state.dirty = false;
        const started = monotonicMs();
        // JPEG delivery does not need an extra full-screen RGBA copy (about
        // 8 MiB at 1080p). A verified native adapter receives only the raster.
        // If it fails, generate JPEG from the pristine compositor on demand.
        const native = encoder.probe().available;
        const composed = native ? state.compositor.raw({ consumeDirty: true }) : state.compositor.image();
        const encoded = composed ? encoder.encode({
            ...composed,
            capturedAt: composed.capturedAt ?? state.lastTileAt,
            fallbackJpeg: native ? () => state.compositor.image()?.jpeg : null,
        }) : { ok: false, reason: state.compositor.state().lastReject || 'no-baseline' };
        const elapsed = monotonicMs() - started;
        state.stats.encodeCount += 1;
        state.stats.encodeMsLast = Number(elapsed.toFixed(3));
        state.stats.encodeMsEma = state.stats.encodeMsEma === 0
            ? elapsed
            : Number((state.stats.encodeMsEma * 0.8 + elapsed * 0.2).toFixed(3));
        state.stats.encodeMsMax = Math.max(state.stats.encodeMsMax, Number(elapsed.toFixed(3)));
        if (!encoded.ok) {
            state.stats.rejectedPublishes += 1;
            emit('encode-rejected', { sessionId: state.sessionId, reason: encoded.reason });
            if (config.keyframeOnReject) requestKeyframeThrottled(state, 'encode-rejected');
            return { accepted: false, code: 'ENCODE_REJECTED', reason: encoded.reason };
        }
        const published = hub.publish(state.sessionId, {
            data: encoded.data,
            codec: encoded.codec,
            width: encoded.width,
            height: encoded.height,
            frameSeq: encoded.frameSeq,
            capturedAt: encoded.capturedAt ?? clock(),
            complete: true,
            encodingSource: encoded.encodingSource,
            keyframe: encoded.keyframe,
            dirtyRects: composed.dirtyRects,
        });
        if (published.accepted) {
            state.lastPublishAt = clock();
            state.stats.publishedFrames += 1;
            state.stats.coalescedTiles += Math.max(0, state.tilesSincePublish - 1);
            state.tilesSincePublish = 0;
            if (state.watchdog) state.watchdog.noteFrame({ frameSeq: encoded.frameSeq });
        } else {
            state.stats.rejectedPublishes += 1;
            emit('publish-rejected', { sessionId: state.sessionId, reason: published.reason });
        }
        return published;
    }

    async function executeAction(state, action, context) {
        if (!state.channel) return { status: 'sent', resultCode: 'NO_RECEIPT_CHANNEL' };
        if (!sendHostOp) return { status: 'failed', resultCode: 'NO_HOST_TRANSPORT' };
        const issued = state.channel.issue({
            opId: action.opId,
            kind: action.kind,
            payload: action.payload,
            expiresAtMs: action.expiresAtMs,
        });
        if (!issued.ok) return { status: 'failed', resultCode: issued.code };
        emit('host-op-issued', { sessionId: state.sessionId, opId: action.opId, at: clock() });
        try {
            await sendHostOp({ sessionId: state.sessionId, generation: state.generation }, issued.request);
        } catch {
            return { status: 'failed', resultCode: 'SEND_FAILED' };
        }
        if (state.closed) return { status: 'sent', resultCode: 'SESSION_CLOSED' };
        emit('host-op-sent', { sessionId: state.sessionId, opId: action.opId, at: clock() });
        track(state, action);
        hub.notePressed(state.sessionId, [...state.pressed]);
        const remaining = Math.max(100, context.deadlineMs - clock());
        let timeoutHandle = null;
        const timedOut = new Promise((resolve) => {
            timeoutHandle = setTimeout(() => resolve({ status: 'wait-timeout' }), Math.min(remaining, state.channel.ttlMs));
            if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
        });
        const result = await Promise.race([issued.result, timedOut]);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        emit('host-op-result', { sessionId: state.sessionId, opId: action.opId, status: result.status, at: clock() });
        if (result.status === 'wait-timeout') return { status: 'sent', resultCode: 'RECEIPT_TIMEOUT' };
        const receipt = result.receipt ? {
            verified: result.status === 'EXECUTED' || result.status === 'EXECUTED_UNACKED' || result.status === 'REFUSED' || result.status === 'FAILED',
            executed: result.status === 'EXECUTED' || result.status === 'EXECUTED_UNACKED',
            ackState: result.ackState,
            binding: { opId: action.opId, sessionId: state.sessionId, generation: state.generation },
        } : null;
        const mapped = result.status === 'EXECUTED' || result.status === 'EXECUTED_UNACKED'
            ? 'executed'
            : result.status === 'REFUSED' ? 'refused'
                : result.status === 'UNCONFIRMED' ? 'sent' : 'failed';
        return {
            status: mapped,
            executedAtMs: result.receipt?.executedAtMs,
            resultCode: result.status,
            receipt,
        };
    }

    function open(request = {}) {
        if (!config.enabled) return { ok: false, code: 'VIDEO_STREAM_DISABLED' };
        if (disposed) return { ok: false, code: 'SERVICE_DISPOSED' };
        const priorBinding = bindings.get(request.sessionId);
        if (priorBinding && priorBinding.deviceId !== request.deviceId) return { ok: false, code: 'DEVICE_MISMATCH' };
        let decision;
        try {
            decision = authorize({
                token: request.token,
                sessionId: request.sessionId,
                deviceId: request.deviceId,
                generation: request.generation,
                mode: request.mode,
            });
        } catch {
            return { ok: false, code: 'AUTH_UNAVAILABLE' };
        }
        if (!decision || decision.ok !== true) return { ok: false, code: (decision && decision.code) || 'TOKEN_UNBOUND' };
        if (decision.entitlementCurrent !== true) return { ok: false, code: decision.code || 'ENTITLEMENT_REQUIRED' };
        if (decision.tier === 'expired' || decision.expired === true) return { ok: false, code: 'ENTITLEMENT_EXPIRED' };
        const opened = hub.open({ ...request, decision });
        if (!opened.ok) return opened;
        if (priorBinding && priorBinding.generation !== opened.generation) {
            emit('generation-changed', { sessionId: opened.sessionId, from: priorBinding.generation, to: opened.generation });
        }
        let state = states.get(opened.sessionId);
        if (!state) {
            state = buildState(opened.sessionId, opened.generation, opened);
            state.deviceId = request.deviceId;
            states.set(opened.sessionId, state);
        } else {
            state.mode = opened.mode;
            state.tier = opened.tier;
        }
        bindings.set(opened.sessionId, { deviceId: request.deviceId, generation: opened.generation });
        emit('opened', { sessionId: opened.sessionId, mode: opened.mode, downgraded: opened.downgraded, reason: opened.reason, generation: opened.generation });
        if (opened.mode === 'stream' && config.requestKeyframeOnOpen) requestKeyframeThrottled(state, 'session-open');
        return opened;
    }

    function reconnect(request = {}) {
        if (!config.enabled) return { ok: false, code: 'VIDEO_STREAM_DISABLED' };
        const prior = bindings.get(request.sessionId);
        if (prior && prior.deviceId !== request.deviceId) return { ok: false, code: 'DEVICE_MISMATCH' };
        const mode = request.mode || 'stream';
        const opened = open({ ...request, mode });
        if (!opened.ok) return opened;
        const state = states.get(opened.sessionId);
        if (opened.mode === 'stream') requestKeyframeThrottled(state, 'reconnect');
        return { ...opened, reconnect: true, needsKeyframe: true };
    }

    function onTile(sessionId, tile) {
        if (!config.enabled) return { accepted: false, code: 'VIDEO_STREAM_DISABLED' };
        const state = states.get(sessionId);
        if (!state || !state.compositor) return { accepted: false, code: 'NO_CODEC' };
        state.stats.tiles += 1;
        const arrival = clock();
        const received = state.compositor.receive(tile);
        if (!received.ok) {
            state.stats.rejectedTiles += 1;
            if (!state.compositor.state().valid) {
                clearFlushTimer(state);
                state.dirty = false;
                state.tilesSincePublish = 0;
            }
            if (config.keyframeOnReject && KEYFRAME_ON_REJECT_REASONS.includes(received.reason)) {
                requestKeyframeThrottled(state, `tile-rejected:${received.reason}`);
            }
            return { accepted: false, code: 'COMPOSITE_REJECTED', reason: received.reason };
        }
        state.lastTileAt = arrival;
        state.stats.acceptedTiles += 1;
        state.tilesSincePublish += 1;
        state.dirty = true;
        if (config.framePacingMs <= 0) {
            return flushState(state, true) || { accepted: false, code: 'NO_COMPLETE_FRAME' };
        }
        const published = flushState(state, false);
        if (published) return published;
        return { accepted: true, queued: true, tileSeq: received.tileSeq, frameSeq: received.frameSeq };
    }

    function flush(sessionId, force = true) {
        const state = states.get(sessionId);
        if (!state) return null;
        return flushState(state, force !== false);
    }

    function flushAll() {
        for (const state of states.values()) flushState(state, true);
    }

    function onHostReceipt(sessionId, receipt) {
        const state = states.get(sessionId);
        if (!state || !state.channel) return Promise.resolve({ accepted: false, reason: 'no-channel' });
        return state.channel.handleReceipt(receipt);
    }

    function onHostAck(sessionId, ack) {
        const state = states.get(sessionId);
        if (!state || !state.channel) return Promise.resolve({ accepted: false, reason: 'no-channel' });
        return state.channel.handleAck(ack);
    }

    async function runBatch(sessionId, request = {}) {
        if (!config.enabled) return { ok: false, code: 'VIDEO_STREAM_DISABLED', confirmed: false };
        const state = states.get(sessionId);
        if (!state) return { ok: false, code: 'SESSION_NOT_FOUND', confirmed: false };
        if (request.generation !== undefined && request.generation !== state.generation) {
            return { ok: false, code: 'WRONG_GENERATION', confirmed: false };
        }
        // One batch at a time per session: actions from two batches must never
        // interleave, because a cancel or failure would then have no single
        // owner. Per-session exclusivity also matches the existing serial input
        // queue.
        if (state.activeBatch !== null) return { ok: false, code: 'BATCH_ALREADY_ACTIVE', confirmed: false };
        state.activeBatch = request.batchId || 'unnamed';
        try {
            return await state.batch.run({ ...request, generation: state.generation, tier: state.tier, entitlementCurrent: true });
        } finally {
            state.activeBatch = null;
        }
    }

    function cancelBatch(sessionId, batchId, reason) {
        const state = states.get(sessionId);
        return state ? state.batch.cancel(batchId, reason) : false;
    }

    function keyframe(sessionId, reason = 'api') {
        if (!config.enabled || !requestKeyframe) return false;
        const state = states.get(sessionId);
        if (!state) return false;
        return requestKeyframeThrottled(state, reason);
    }

    function health(sessionId) {
        const view = hub.get(sessionId);
        const state = states.get(sessionId);
        if (!view || !state) return { ok: false, code: 'SESSION_NOT_FOUND' };
        const frame = hub.latest(sessionId, 0);
        const now = clock();
        return {
            ok: true,
            sessionId,
            generation: view.generation,
            mode: view.mode,
            tier: view.tier,
            frameSeq: view.frameSeq,
            capturedAt: frame ? frame.capturedAt : null,
            frameAgeMs: frame && Number.isFinite(frame.capturedAt) ? Math.max(0, now - frame.capturedAt) : null,
            stalled: view.stalled,
            droppedFrames: view.droppedFrames ?? 0,
            pendingDeltas: state.dirty ? 1 : 0,
            flushScheduled: state.flushTimer !== null,
            coalescedTiles: state.stats.coalescedTiles,
            encodeMsLast: state.stats.encodeMsLast,
            encodeMsEma: state.stats.encodeMsEma,
            encodeCount: state.stats.encodeCount,
            publishedFrames: state.stats.publishedFrames,
            keyframeRequests: state.stats.keyframeRequests,
            receiptPending: state.channel ? state.channel.stats().pending : 0,
            activeBatch: state.activeBatch,
            profile: config.profile,
            framePacingMs: config.framePacingMs,
        };
    }

    function tick() {
        if (!config.enabled || disposed) return;
        hub.tick();
        for (const [sessionId, state] of states) {
            if (!hub.get(sessionId)) {
                if (!state.closed) {
                    state.closed = true;
                    teardownState(state);
                    states.delete(sessionId);
                }
                continue;
            }
            if (state.watchdog) state.watchdog.tick();
            if (state.dirty) flushState(state, false);
            if (state.channel) {
                state.channel.tick();
                // Bound memory even when the host never answers.
                if (state.channel.stats().pending > 128) emit('receipt-pending-high', { sessionId });
            }
        }
    }

    function revoke(sessionId, code = 'ENTITLEMENT_REVOKED') {
        return hub.revoke(sessionId, code);
    }

    function close(sessionId, reason) {
        return hub.close(sessionId, reason);
    }

    function dispose() {
        if (disposed) return;
        for (const view of hub.describe()) {
            try { hub.close(view.sessionId, 'service-disposed'); } catch { /* release already best-effort */ }
        }
        for (const state of states.values()) teardownState(state);
        states.clear();
        bindings.clear();
        disposed = true;
    }

    function status() {
        return {
            enabled: config.enabled,
            disposed,
            kernelConnected: false,
            nativeProbe: encoder.probe(),
            experience: {
                profile: config.profile,
                framePacingMs: config.framePacingMs,
                adaptivePacing: config.adaptivePacing,
                requestKeyframeOnOpen: config.requestKeyframeOnOpen,
                keyframeOnReject: config.keyframeOnReject,
            },
            sessions: hub.describe(),
            batch: [...states.values()].map((state) => ({
                sessionId: state.sessionId,
                pressed: [...state.pressed],
                mode: state.mode,
                tier: state.tier,
                stats: { ...state.stats },
            })),
        };
    }

    return Object.freeze({
        open,
        reconnect,
        onTile,
        flush,
        flushAll,
        onHostReceipt,
        onHostAck,
        runBatch,
        cancelBatch,
        keyframe,
        health,
        tick,
        revoke,
        close,
        dispose,
        status,
        hub,
        config,
    });
}

module.exports = { createVideoService, EXPERIENCE_PROFILES, KEYFRAME_ON_REJECT_REASONS, resolveConfig };
