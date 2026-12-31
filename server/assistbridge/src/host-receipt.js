'use strict';

// V5 bridge-side host receipt channel.
//
// Existing MeshAgent builds send no qfHostReceipt, so a sent command is only
// SENT_UNCONFIRMED. This module defines the bridge side of the missing loop:
// each operation carries an unguessable nonce bound to session/generation; the
// host sender returns a signed execution receipt and a separate delivery ACK on
// an independent lane. Nothing here treats a transport send, an ACK or a timeout
// as executed. Physical key release is reported as unverified because this code
// cannot read the host hardware state.

const crypto = require('node:crypto');

const RECEIPT_TTL_MS = 5000;
const ACK_TIMEOUT_MS = 1000;
const MAX_PENDING = 256;
const CLOCK_SKEW_MS = 2000;

// Canonical form of the host's read-back of the parameters it actually
// encoded for the native injection (e.g. vk/scan/flags, x/y/button/flags).
// Only flat primitive fields survive; key order never affects the signature.
function canonicalEncoded(encoded) {
    if (!encoded || typeof encoded !== 'object' || Array.isArray(encoded)) return null;
    const keys = Object.keys(encoded).sort();
    if (keys.length === 0 || keys.length > 16) return null;
    const out = {};
    for (const key of keys) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key)) return null;
        const value = encoded[key];
        if (typeof value === 'string') { if (value.length > 64) return null; }
        else if (typeof value === 'number') { if (!Number.isFinite(value)) return null; }
        else if (typeof value !== 'boolean' && value !== null) return null;
        out[key] = value;
    }
    return out;
}

function receiptParts(receipt) {
    return [
        'receipt',
        receipt.opId,
        receipt.sessionId,
        receipt.generation,
        receipt.nonce,
        receipt.executed === true,
        receipt.executedAtMs,
        receipt.resultCode,
        receipt.deviceId ?? null,
        canonicalEncoded(receipt.encoded),
    ];
}

function ackParts(ack) {
    return ['ack', ack.opId, ack.sessionId, ack.generation, ack.nonce, ack.ackedAtMs, ack.deviceId ?? null];
}

function sign(key, parts) {
    return crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('hex');
}

function signReceipt(key, receipt) {
    return sign(key, receiptParts(receipt));
}

function signAck(key, ack) {
    return sign(key, ackParts(ack));
}

function validDigest(value) {
    return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function safeEqualHex(a, b) {
    if (!validDigest(a) || !validDigest(b)) return false;
    const left = Buffer.from(a, 'hex');
    const right = Buffer.from(b, 'hex');
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// Keep lightweight duplicate protection for the whole original 60 s window
// even if a burst evicts the much larger signed results. When saturated,
// refuse fresh IDs rather than evicting a still-protected operation.
function createOperationWindow() {
    const seen = new Map();
    return function reserve(opId, at) {
        for (const [id, stamp] of seen) {
            if (at - stamp <= 60000) break;
            seen.delete(id);
        }
        if (seen.has(opId)) return 'DUPLICATE_OP_ID';
        if (seen.size >= 65536) return 'TOO_MANY_PENDING';
        seen.set(opId, at);
        return null;
    };
}

function createReceiptChannel(options = {}) {
    const clock = typeof options.clock === 'function' ? options.clock : Date.now;
    const key = options.key;
    const sessionId = options.sessionId;
    const generation = options.generation;
    const ttlMs = Number.isSafeInteger(options.ttlMs) && options.ttlMs >= 100 ? options.ttlMs : RECEIPT_TTL_MS;
    const ackTimeoutMs = Number.isSafeInteger(options.ackTimeoutMs) && options.ackTimeoutMs >= 50 ? options.ackTimeoutMs : ACK_TIMEOUT_MS;
    const sendAck = typeof options.sendAck === 'function' ? options.sendAck : null;
    const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
    const maxPending = Number.isSafeInteger(options.maxPending) && options.maxPending > 0 ? options.maxPending : MAX_PENDING;
    const deviceId = typeof options.deviceId === 'string' && options.deviceId.length > 0 ? options.deviceId : null;
    const requireEncodedParams = options.requireEncodedParams === true;

    if (!Buffer.isBuffer(key) || key.length < 32) throw new TypeError('32-byte session key required');
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw new TypeError('sessionId required');
    if (!Number.isSafeInteger(generation) || generation < 1) throw new TypeError('generation required');

    const pending = new Map();
    // Tombstones absorb duplicates, but must not occupy in-flight slots.
    const recent = new Map();
    const reserve = createOperationWindow();
    const recentLimit = 512;
    let closed = false;
    let issued = 0;
    let rejected = 0;
    let late = 0;
    let duplicates = 0;

    function now() {
        const value = clock();
        if (!Number.isFinite(value)) throw new TypeError('clock must return a finite time');
        return value;
    }

    function emit(kind, payload) {
        if (!onEvent) return;
        try { onEvent(Object.freeze({ kind, ...payload })); } catch { /* observe only */ }
    }

    function finish(entry, status, extra = {}) {
        if (entry.settled) return;
        entry.settled = true;
        entry.settledAt = now();
        entry.status = status;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        pending.delete(entry.opId);
        recent.set(entry.opId, entry);
        while (recent.size > recentLimit) recent.delete(recent.keys().next().value);
        Object.assign(entry, extra);
        emit('finished', { opId: entry.opId, status, ackState: entry.ackState });
        if (entry.resolve) entry.resolve(Object.freeze({
            opId: entry.opId,
            status,
            executed: status === 'EXECUTED',
            receipt: entry.receipt,
            ackState: entry.ackState,
            reason: entry.reason || null,
        }));
        entry.resolve = null;
    }

    function deadline(entry) {
        if (closed || entry.settled) return;
        if (entry.ackState === 'waiting') entry.ackState = 'failed';
        if (entry.receipt?.executed === true) {
            finish(entry, 'EXECUTED_UNACKED', { reason: 'independent-ack-missing' });
        } else {
            finish(entry, 'UNCONFIRMED', { reason: 'receipt-timeout' });
        }
    }

    function issue(request = {}) {
        if (closed) return { ok: false, code: 'CHANNEL_CLOSED' };
        prune();
        if (pending.size >= maxPending) return { ok: false, code: 'TOO_MANY_PENDING' };
        const { opId, kind, payload, priority } = request;
        const expectedEncoded = request.expectedEncoded === undefined ? null : canonicalEncoded(request.expectedEncoded);
        if (request.expectedEncoded !== undefined && !expectedEncoded) return { ok: false, code: 'INVALID_EXPECTED_ENCODED' };
        if (typeof opId !== 'string' || opId.length < 1 || opId.length > 128) return { ok: false, code: 'INVALID_OP_ID' };
        if (pending.has(opId) || recent.has(opId)) return { ok: false, code: 'DUPLICATE_OP_ID' };
        if (typeof kind !== 'string' || kind.length < 1 || kind.length > 64) return { ok: false, code: 'INVALID_KIND' };
        const issuedAtMs = now();
        const requestedExpiry = Number.isSafeInteger(request.expiresAtMs) ? request.expiresAtMs : issuedAtMs + ttlMs;
        const expiresAtMs = Math.min(requestedExpiry, issuedAtMs + ttlMs);
        if (expiresAtMs <= issuedAtMs) return { ok: false, code: 'ALREADY_EXPIRED' };
        const refused = reserve(opId, issuedAtMs);
        if (refused) return { ok:false, code:refused };
        const nonce = crypto.randomBytes(16).toString('hex');
        const entry = {
            opId,
            kind,
            nonce,
            issuedAtMs,
            expiresAtMs,
            ackDeadlineMs: Math.min(expiresAtMs, issuedAtMs + ackTimeoutMs),
            priority: priority === 'safety' ? 'safety' : 'normal',
            status: 'PENDING',
            ackState: 'waiting',
            expectedEncoded,
            receipt: null,
            reason: null,
            settled: false,
            resolve: null,
            timer: null,
        };
        entry.timer = setTimeout(() => deadline(entry), Math.max(1, expiresAtMs - issuedAtMs));
        if (typeof entry.timer.unref === 'function') entry.timer.unref();
        pending.set(opId, entry);
        issued += 1;
        emit('issued', { opId, kind, expiresAtMs });
        const requestOut = Object.freeze({
            opId,
            sessionId,
            generation,
            nonce,
            kind,
            payload: payload === undefined ? null : payload,
            deviceId,
            expectedEncoded,
            issuedAtMs,
            expiresAtMs,
            priority: entry.priority,
        });
        return { ok: true, request: requestOut, result: awaitResult(entry) };
    }

    function awaitResult(entry) {
        if (entry.settled) {
            return Promise.resolve(Object.freeze({ opId: entry.opId, status: entry.status, executed: entry.status === 'EXECUTED', receipt: entry.receipt, ackState: entry.ackState, reason: entry.reason || null }));
        }
        return new Promise((resolve) => { entry.resolve = resolve; });
    }

    function verifyReceipt(receipt) {
        if (!receipt || typeof receipt !== 'object') return { ok: false, reason: 'invalid-receipt' };
        if (!Number.isSafeInteger(receipt.generation) || receipt.generation !== generation) return { ok: false, reason: 'wrong-generation' };
        if (receipt.sessionId !== sessionId) return { ok: false, reason: 'wrong-session' };
        if (deviceId !== null && receipt.deviceId !== deviceId) return { ok: false, reason: 'wrong-device' };
        if (typeof receipt.opId !== 'string' || typeof receipt.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(receipt.nonce)) return { ok: false, reason: 'malformed' };
        const expected = signReceipt(key, receipt);
        if (!safeEqualHex(receipt.hmac, expected)) return { ok: false, reason: 'bad-signature' };
        if (typeof receipt.executed !== 'boolean') return { ok: false, reason: 'missing-executed' };
        if (!Number.isSafeInteger(receipt.executedAtMs) || receipt.executedAtMs < 0) return { ok: false, reason: 'invalid-executed-at' };
        if (typeof receipt.resultCode !== 'string' || receipt.resultCode.length > 64) return { ok: false, reason: 'invalid-result-code' };
        if (receipt.encoded !== undefined && receipt.encoded !== null && !canonicalEncoded(receipt.encoded)) return { ok: false, reason: 'invalid-encoded-params' };
        if (requireEncodedParams && receipt.executed === true && !canonicalEncoded(receipt.encoded)) return { ok: false, reason: 'missing-encoded-params' };
        return { ok: true };
    }

    async function handleAck(ack) {
        if (!ack || typeof ack !== 'object') return { accepted: false, reason: 'invalid-ack' };
        if (ack.sessionId !== sessionId || ack.generation !== generation) return { accepted: false, reason: 'wrong-binding' };
        if (deviceId !== null && ack.deviceId !== deviceId) return { accepted: false, reason: 'wrong-device' };
        const entry = pending.get(ack.opId) || recent.get(ack.opId);
        if (!entry) return { accepted: false, reason: 'unknown-op' };
        if (ack.nonce !== entry.nonce) return { accepted: false, reason: 'nonce-mismatch' };
        if (!safeEqualHex(ack.hmac, signAck(key, ack))) return { accepted: false, reason: 'bad-signature' };
        const at = now();
        if (!Number.isSafeInteger(ack.ackedAtMs) || ack.ackedAtMs < entry.issuedAtMs - CLOCK_SKEW_MS || ack.ackedAtMs > at + CLOCK_SKEW_MS) {
            return { accepted: false, reason: 'invalid-ack-time' };
        }
        if (closed) return { accepted:false, reason:'channel-closed' };
        if (entry.ackState === 'acked') return { accepted:true, duplicate:true, opId:entry.opId };
        if (entry.settled || entry.ackState === 'failed' || at >= entry.ackDeadlineMs) {
            if (!entry.settled) {
                entry.ackState = 'failed';
                if (entry.receipt || at >= entry.expiresAtMs) deadline(entry);
            }
            return { accepted:false, reason:'late-ack' };
        }
        entry.ackState = 'acked';
        entry.ackedAtMs = ack.ackedAtMs;
        emit('acked', { opId: entry.opId });
        // Independent channels may deliver a valid receipt before this ACK.
        if (entry.receipt?.executed === true) finish(entry, 'EXECUTED');
        return { accepted: true, opId: entry.opId };
    }

    async function handleReceipt(receipt) {
        const verification = verifyReceipt(receipt);
        if (verification.ok !== true) {
            rejected += 1;
            return { accepted: false, reason: verification.reason };
        }
        const entry = pending.get(receipt.opId) || recent.get(receipt.opId);
        if (!entry) {
            rejected += 1;
            return { accepted: false, reason: 'unknown-op' };
        }
        if (receipt.nonce !== entry.nonce) {
            rejected += 1;
            return { accepted: false, reason: 'nonce-mismatch' };
        }
        if (entry.expectedEncoded && JSON.stringify(canonicalEncoded(receipt.encoded)) !== JSON.stringify(entry.expectedEncoded)) {
            rejected += 1;
            return { accepted: false, reason: 'encoded-mismatch' };
        }
        if (entry.receipt) {
            duplicates += 1;
            return { accepted: true, duplicate: true, status: entry.status };
        }
        const at = now();
        if (receipt.executedAtMs < entry.issuedAtMs - CLOCK_SKEW_MS || receipt.executedAtMs > at + CLOCK_SKEW_MS) {
            rejected += 1;
            return { accepted: false, reason: 'invalid-execution-time' };
        }
        // Clock skew only applies to a signed remote timestamp. The local
        // arrival deadline cannot move if the event loop delayed our timer.
        if (entry.settled || (receipt.executed && at >= entry.expiresAtMs) || at > entry.expiresAtMs + CLOCK_SKEW_MS) {
            if (!entry.settled) deadline(entry);
            late += 1;
            entry.lateReceipt = Object.freeze({ ...receipt });
            return { accepted: false, reason: 'late-receipt', status: entry.settled ? entry.status : 'PENDING' };
        }
        entry.receipt = Object.freeze({ ...receipt });
        entry.executedAtMs = receipt.executedAtMs;
        const status = receipt.executed === true ? 'EXECUTED' : (receipt.resultCode === 'REFUSED' ? 'REFUSED' : 'FAILED');
        // Optional audit ACK from bridge to host for the receipt itself; it is
        // not execution evidence and never changes the classification.
        if (sendAck) {
            try { Promise.resolve(sendAck(Object.freeze({ opId: entry.opId, sessionId, generation, status }))).catch(() => {}); } catch { /* audit only */ }
        }
        // Independent ACK (host -> bridge) is delivery evidence; execution is
        // only confirmed when both arrived before the deadline.
        if (status !== 'EXECUTED' || entry.ackState === 'acked') finish(entry, status);
        else if (at >= entry.ackDeadlineMs || entry.ackState === 'failed') deadline(entry);
        else {
            clearTimeout(entry.timer);
            entry.timer = setTimeout(() => deadline(entry), entry.ackDeadlineMs - at);
            if (entry.timer.unref) entry.timer.unref();
        }
        return { accepted: true, status: entry.status };
    }

    function tick() {
        const at = now();
        prune();
        for (const entry of pending.values()) {
            if (entry.ackState === 'waiting' && at >= entry.ackDeadlineMs) entry.ackState = 'failed';
            if (at >= entry.expiresAtMs || (entry.ackState === 'failed' && entry.receipt)) deadline(entry);
        }
        return pending.size;
    }

    // Settled entries stay briefly so late duplicate receipts are idempotent,
    // then are pruned; otherwise a long session would exhaust maxPending.
    function prune() {
        const at = now();
        for (const [opId, entry] of recent) {
            if (at - entry.settledAt <= 60000) break;
            recent.delete(opId);
        }
    }

    function get(opId) {
        const entry = pending.get(opId) || recent.get(opId);
        if (!entry) return null;
        return {
            opId: entry.opId,
            status: entry.status,
            ackState: entry.ackState,
            issuedAtMs: entry.issuedAtMs,
            expiresAtMs: entry.expiresAtMs,
            executedAtMs: entry.executedAtMs ?? null,
            resultCode: entry.receipt ? entry.receipt.resultCode : null,
            deviceId: entry.receipt ? (entry.receipt.deviceId ?? null) : deviceId,
            encoded: entry.receipt ? canonicalEncoded(entry.receipt.encoded) : null,
        };
    }

    function disconnect(reason = 'transport-down') {
        closed = true;
        for (const entry of pending.values()) {
            if (entry.ackState === 'waiting') entry.ackState = 'failed';
            finish(entry, 'UNCONFIRMED', { reason });
        }
        emit('disconnected', { reason });
    }

    // Release requests are commands too: they are issued on the same channel so
    // the host sender can sign a receipt. Only that verified receipt proves the
    // command was executed; hardware state remains unverified here.
    function releaseAll(pressed = []) {
        const values = Array.isArray(pressed) ? pressed.filter((k) => typeof k === 'string' && k.length > 0 && k.length <= 64).slice(0, 32) : [];
        return values.map((key, index) => {
            const issued = issue({
                opId: `release-${now()}-${index}-${crypto.randomBytes(4).toString('hex')}`,
                kind: 'release',
                payload: { key },
                priority: 'safety',
            });
            return issued.ok ? { key, request: issued.request, result: issued.result } : { key, error: issued.code };
        });
    }

    function stats() {
        // Preserve the original pending (tracked IDs) for existing metrics.
        return { issued, rejected, late, duplicates, pending: pending.size + recent.size,
            inFlight: pending.size, recent: recent.size, closed };
    }

    return Object.freeze({
        issue,
        handleReceipt,
        handleAck,
        verifyReceipt,
        tick,
        get,
        disconnect,
        releaseAll,
        stats,
        sessionId,
        generation,
        ttlMs,
    });
}

module.exports = {
    createReceiptChannel,
    createOperationWindow,
    signReceipt,
    signAck,
    canonicalEncoded,
    receiptParts,
    ackParts,
    RECEIPT_TTL_MS,
    ACK_TIMEOUT_MS,
    CLOCK_SKEW_MS,
};
