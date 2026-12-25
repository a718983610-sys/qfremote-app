'use strict';

// V4 batch contract with real waiting/cancellation state.
//
// Validates the whole batch before executing anything, waits for an explicit
// frame precondition (sequence or changed region), enforces an overall deadline
// and per-action expiry, stops or continues on failure, supports cancellation,
// and returns frameSeqAfter only for a newer complete current frame. An action
// is never called EXECUTED on the strength of a transport send: a verified,
// acknowledged host receipt is required. A refused or timed-out batch reports
// that state honestly; timed-out work is not retried.

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 120000;
const DEFAULT_MAX_ACTIONS = 40;

function slug(value, max = 128) {
    return typeof value === 'string' && value.length >= 1 && value.length <= max;
}

function validRegion(region) {
    if (!region || typeof region !== 'object') return false;
    const { x, y, w, h } = region;
    return [x, y, w, h].every(Number.isSafeInteger) && w > 0 && h > 0 && w <= 16384 && h <= 16384;
}

function intersects(a, b) {
    if (!Array.isArray(a)) return false;
    return a.some((r) => r && Number.isSafeInteger(r.x) && Number.isSafeInteger(r.y) &&
        Number.isSafeInteger(r.w) && Number.isSafeInteger(r.h) &&
        r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y);
}

function createBatchRuntime(options = {}) {
    const clock = typeof options.clock === 'function' ? options.clock : Date.now;
    const execute = options.execute;
    const frameSource = options.frameSource || null;
    const release = typeof options.release === 'function' ? options.release : null;
    const defaultTimeoutMs = Number.isSafeInteger(options.defaultTimeoutMs) && options.defaultTimeoutMs >= 100 ? options.defaultTimeoutMs : DEFAULT_TIMEOUT_MS;
    const maxTimeoutMs = Number.isSafeInteger(options.maxTimeoutMs) && options.maxTimeoutMs > defaultTimeoutMs ? options.maxTimeoutMs : MAX_TIMEOUT_MS;
    const maxActions = Number.isSafeInteger(options.maxActions) && options.maxActions >= 1 ? options.maxActions : DEFAULT_MAX_ACTIONS;
    const frameAfterWaitMs = Number.isSafeInteger(options.frameAfterWaitMs) && options.frameAfterWaitMs >= 0 ? options.frameAfterWaitMs : 0;

    if (typeof execute !== 'function') throw new TypeError('execute required');

    const active = new Map();
    let completed = 0;

    function now() {
        const value = clock();
        if (!Number.isFinite(value)) throw new TypeError('clock must return a finite time');
        return value;
    }

    function frameOk(frame) {
        return !!frame && Number.isSafeInteger(frame.frameSeq) && frame.frameSeq > 0 &&
            frame.complete !== false && frame.stale !== true;
    }

    function preconditionMet(precondition, frame) {
        if (!frameOk(frame)) return false;
        if (Number.isSafeInteger(precondition.frameSeqAtLeast) && frame.frameSeq < precondition.frameSeqAtLeast) return false;
        if (precondition.region && !intersects(frame.dirtyRects, precondition.region)) return false;
        return true;
    }

    function validate(request) {
        if (!request || typeof request !== 'object') return 'invalid-request';
        if (!slug(request.batchId, 64)) return 'invalid-batch-id';
        if (!Number.isSafeInteger(request.generation) || request.generation < 1) return 'invalid-generation';
        if (!['fast', 'snapshot'].includes(request.mode)) return 'invalid-mode';
        if (!['ordinary', 'trial', 'pro', 'expired'].includes(request.tier)) return 'invalid-tier';
        if (request.tier === 'expired' || request.entitlementCurrent !== true) return 'entitlement';
        if (request.mode === 'fast' && request.tier !== 'pro') return 'entitlement';
        if (!Array.isArray(request.actions) || request.actions.length < 1 || request.actions.length > maxActions) return 'invalid-actions';
        const opIds = new Set();
        for (const action of request.actions) {
            if (!action || typeof action !== 'object') return 'invalid-action';
            if (!slug(action.opId, 128) || opIds.has(action.opId)) return 'invalid-op-id';
            opIds.add(action.opId);
            if (!slug(action.kind, 64)) return 'invalid-kind';
            if (action.expiresAtMs !== undefined && (!Number.isSafeInteger(action.expiresAtMs) || action.expiresAtMs < 0)) return 'invalid-expiry';
            if (JSON.stringify(action.payload ?? null).length > 4096) return 'oversize-action';
        }
        const p = request.precondition;
        if (p !== undefined && p !== null) {
            if (typeof p !== 'object') return 'invalid-precondition';
            if (p.frameSeqAtLeast !== undefined && (!Number.isSafeInteger(p.frameSeqAtLeast) || p.frameSeqAtLeast < 0)) return 'invalid-precondition';
            if (p.region !== undefined && !validRegion(p.region)) return 'invalid-precondition';
            if (p.timeoutMs !== undefined && (!Number.isSafeInteger(p.timeoutMs) || p.timeoutMs < 100 || p.timeoutMs > maxTimeoutMs)) return 'invalid-precondition';
            if (p.frameSeqAtLeast === undefined && p.region === undefined) return 'invalid-precondition';
        }
        if (request.timeoutMs !== undefined && (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 100 || request.timeoutMs > maxTimeoutMs)) return 'invalid-timeout';
        if (request.onError !== undefined && !['stop', 'continue'].includes(request.onError)) return 'invalid-on-error';
        return null;
    }

    function cancel(batchId, reason = 'cancelled-by-user') {
        const record = active.get(batchId);
        if (!record) return false;
        record.cancelled = true;
        record.cancelReason = typeof reason === 'string' ? reason.slice(0, 128) : 'cancelled';
        // A held key must be released even when the remaining actions are
        // discarded; the release itself still needs a host receipt to count.
        if (release) {
            Promise.resolve()
                .then(() => release({ batchId, reason: record.cancelReason }))
                .catch(() => {});
        }
        return true;
    }

    async function run(request = {}) {
        const invalid = validate(request);
        if (invalid) {
            const code = invalid === 'entitlement' ? 'ENTITLEMENT_REQUIRED' : 'INVALID_BATCH';
            return { ok: false, code, detail: invalid, confirmed: false };
        }
        if (active.has(request.batchId)) return { ok: false, code: 'BATCH_ALREADY_ACTIVE', confirmed: false };

        const startedAtMs = now();
        const timeoutMs = Number.isSafeInteger(request.timeoutMs) ? request.timeoutMs : defaultTimeoutMs;
        const deadlineMs = startedAtMs + Math.min(timeoutMs, maxTimeoutMs);
        const onError = request.onError || 'stop';
        const record = { batchId: request.batchId, cancelled: false, cancelReason: null };
        active.set(request.batchId, record);

        const results = [];
        const finish = (outcome, extra = {}) => {
            active.delete(request.batchId);
            completed += 1;
            const finishedAtMs = now();
            return {
                ok: outcome === 'confirmed',
                confirmed: outcome === 'confirmed',
                outcome,
                batchId: request.batchId,
                generation: request.generation,
                mode: request.mode,
                startedAtMs,
                finishedAtMs,
                elapsedMs: finishedAtMs - startedAtMs,
                cancelled: record.cancelled,
                cancelReason: record.cancelReason,
                actions: results,
                frameSeqAfter: extra.frameSeqAfter ?? null,
                releaseRequested: record.cancelled && !!release,
                networkAuthority: false,
            };
        };

        let beforeSeq = null;
        const currentFrame = frameSource && typeof frameSource.latest === 'function' ? frameSource.latest() : null;
        if (frameOk(currentFrame)) beforeSeq = currentFrame.frameSeq;

        const precondition = request.precondition || null;
        if (precondition) {
            if (!frameSource || typeof frameSource.latest !== 'function') {
                return finish('precondition-failed');
            }
            const waitBudget = precondition.timeoutMs ?? Math.max(100, Math.min(timeoutMs, deadlineMs - startedAtMs));
            const waitUntil = Math.min(deadlineMs, startedAtMs + waitBudget);
            let frame = frameSource.latest();
            while (!preconditionMet(precondition, frame)) {
                if (record.cancelled) return finish('cancelled');
                const remaining = waitUntil - now();
                if (remaining <= 0) return finish('precondition-timeout');
                if (typeof frameSource.waitAfter !== 'function') return finish('precondition-failed');
                let next = null;
                try {
                    next = await frameSource.waitAfter(frameOk(frame) ? frame.frameSeq : beforeSeq ?? 0, Math.max(50, Math.min(250, remaining)));
                } catch {
                    return finish('precondition-failed');
                }
                if (record.cancelled) return finish('cancelled');
                if (next === undefined) return finish('precondition-failed');
                if (next) frame = next;
            }
            if (frameOk(frame)) beforeSeq = frame.frameSeq;
        }

        let executedCount = 0;
        let unconfirmedCount = 0;
        let failureCount = 0;
        let expiredCount = 0;
        let timedOut = false;
        let stopped = false;
        let lastReceiptAtMs = null;
        let lastProcessed = 0;

        for (let index = 0; index < request.actions.length; index += 1) {
            const action = request.actions[index];
            if (record.cancelled) break;
            const at = now();
            if (at >= deadlineMs) { timedOut = true; stopped = true; break; }
            if (action.expiresAtMs !== undefined && at >= action.expiresAtMs) {
                results.push({ opId: action.opId, kind: action.kind, status: 'EXPIRED' });
                lastProcessed = index + 1;
                expiredCount += 1;
                failureCount += 1;
                if (onError === 'stop') { stopped = true; break; }
                continue;
            }
            let raw;
            try {
                raw = await execute(action, {
                    batchId: request.batchId,
                    generation: request.generation,
                    deadlineMs,
                    isCancelled: () => record.cancelled,
                });
            } catch {
                raw = { status: 'failed' };
            }
            let status;
            if (raw && raw.status === 'executed') {
                const receipt = raw.receipt || null;
                const verified = !!(receipt && receipt.verified === true && receipt.executed === true);
                const acked = !!(receipt && receipt.ackState === 'acked');
                status = verified && acked ? 'EXECUTED' : 'SENT_UNCONFIRMED';
            } else if (raw && raw.status === 'sent') {
                status = 'SENT_UNCONFIRMED';
            } else if (raw && raw.status === 'refused') {
                status = 'REFUSED';
            } else {
                status = 'FAILED';
            }
            if (raw && Number.isSafeInteger(raw.executedAtMs)) lastReceiptAtMs = raw.executedAtMs;
            results.push({
                opId: action.opId,
                kind: action.kind,
                status,
                executedAtMs: raw && Number.isSafeInteger(raw.executedAtMs) ? raw.executedAtMs : null,
                resultCode: raw && typeof raw.resultCode === 'string' ? raw.resultCode.slice(0, 64) : null,
            });
            lastProcessed = index + 1;
            if (status === 'EXECUTED') executedCount += 1;
            else if (status === 'SENT_UNCONFIRMED') unconfirmedCount += 1;
            else failureCount += 1;
            if (status !== 'EXECUTED' && onError === 'stop') { stopped = true; break; }
        }

        // Remaining actions are honestly marked, never silently dropped.
        const remainingStatus = record.cancelled ? 'SKIPPED' : (timedOut ? 'TIMEOUT' : (stopped ? 'SKIPPED' : 'SKIPPED'));
        for (let index = lastProcessed; index < request.actions.length; index += 1) {
            results.push({ opId: request.actions[index].opId, kind: request.actions[index].kind, status: remainingStatus });
        }

        let frameSeqAfter = null;
        if (frameSource && beforeSeq !== null && executedCount > 0) {
            let frame = typeof frameSource.latest === 'function' ? frameSource.latest() : null;
            if (!frameOk(frame) || frame.frameSeq <= beforeSeq) {
                if (frameAfterWaitMs > 0 && typeof frameSource.waitAfter === 'function') {
                    try { frame = await frameSource.waitAfter(beforeSeq, Math.min(frameAfterWaitMs, Math.max(0, deadlineMs - now()))); } catch { frame = null; }
                }
            }
            if (frameOk(frame) && frame.frameSeq > beforeSeq &&
                (lastReceiptAtMs === null || frame.capturedAt === undefined || frame.capturedAt >= lastReceiptAtMs)) {
                frameSeqAfter = frame.frameSeq;
            }
        }

        let outcome;
        if (record.cancelled) outcome = 'cancelled';
        else if (timedOut) outcome = 'timeout';
        else if (executedCount === request.actions.length) outcome = 'confirmed';
        else if (executedCount > 0 && (failureCount > 0 || unconfirmedCount > 0)) outcome = onError === 'continue' ? 'partial' : 'partial';
        else if (executedCount > 0) outcome = 'partial';
        else if (failureCount > 0 && expiredCount > 0) outcome = 'failed';
        else if (failureCount > 0) outcome = 'failed';
        else if (unconfirmedCount > 0) outcome = 'unconfirmed';
        else outcome = 'failed';
        if (outcome !== 'confirmed' && unconfirmedCount > 0 && failureCount === 0 && executedCount === 0) outcome = 'unconfirmed';

        return finish(outcome, { frameSeqAfter });
    }

    function state() {
        return { active: [...active.keys()], completed };
    }

    return Object.freeze({ run, cancel, state });
}

module.exports = { createBatchRuntime, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULT_MAX_ACTIONS };
