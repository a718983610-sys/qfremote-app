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
    ];
}

function ackParts(ack) {
    return ['ack', ack.opId, ack.sessionId, ack.generation, ack.nonce, ack.ackedAtMs];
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

    if (!Buffer.isBuffer(key) || key.length < 32) throw new TypeError('32-byte session key required');
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw new TypeError('sessionId required');
    if (!Number.isSafeInteger(generation) || generation < 1) throw new TypeError('generation required');

    const pending = new Map();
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

    function issue(request = {}) {
        if (closed) return { ok: false, code: 'CHANNEL_CLOSED' };
        prune();
        if (pending.size >= maxPending) return { ok: false, code: 'TOO_MANY_PENDING' };
        const { opId, kind, payload, priority } = request;
        if (typeof opId !== 'string' || opId.length < 1 || opId.length > 128) return { ok: false, code: 'INVALID_OP_ID' };
        if (pending.has(opId)) return { ok: false, code: 'DUPLICATE_OP_ID' };
        if (typeof kind !== 'string' || kind.length < 1 || kind.length > 64) return { ok: false, code: 'INVALID_KIND' };
        const issuedAtMs = now();
        const requestedExpiry = Number.isSafeInteger(request.expiresAtMs) ? request.expiresAtMs : issuedAtMs + ttlMs;
        const expiresAtMs = Math.min(requestedExpiry, issuedAtMs + ttlMs);
        if (expiresAtMs <= issuedAtMs) return { ok: false, code: 'ALREADY_EXPIRED' };
        const nonce = crypto.randomBytes(16).toString('hex');
        const entry = {
            opId,
            kind,
            nonce,
            issuedAtMs,
            expiresAtMs,
            ackDeadlineMs: issuedAtMs + ackTimeoutMs,
            priority: priority === 'safety' ? 'safety' : 'normal',
            status: 'PENDING',
            ackState: 'waiting',
            receipt: null,
            reason: null,
            settled: false,
            resolve: null,
            timer: null,
        };
        entry.timer = setTimeout(() => {
            if (closed) return;
            finish(entry, 'UNCONFIRMED', { reason: 'receipt-timeout' });
        }, Math.max(1, expiresAtMs - issuedAtMs));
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
        if (typeof receipt.opId !== 'string' || typeof receipt.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(receipt.nonce)) return { ok: false, reason: 'malformed' };
        const expected = signReceipt(key, receipt);
        if (!safeEqualHex(receipt.hmac, expected)) return { ok: false, reason: 'bad-signature' };
        if (typeof receipt.executed !== 'boolean') return { ok: false, reason: 'missing-executed' };
        if (!Number.isSafeInteger(receipt.executedAtMs) || receipt.executedAtMs < 0) return { ok: false, reason: 'invalid-executed-at' };
        if (typeof receipt.resultCode !== 'string' || receipt.resultCode.length > 64) return { ok: false, reason: 'invalid-result-code' };
        return { ok: true };
    }

    async function handleAck(ack) {
        if (!ack || typeof ack !== 'object') return { accepted: false, reason: 'invalid-ack' };
        if (ack.sessionId !== sessionId || ack.generation !== generation) return { accepted: false, reason: 'wrong-binding' };
        const entry = pending.get(ack.opId);
        if (!entry) return { accepted: false, reason: 'unknown-op' };
        if (ack.nonce !== entry.nonce) return { accepted: false, reason: 'nonce-mismatch' };
        if (!safeEqualHex(ack.hmac, signAck(key, ack))) return { accepted: false, reason: 'bad-signature' };
        const at = now();
        if (!Number.isSafeInteger(ack.ackedAtMs) || ack.ackedAtMs < entry.issuedAtMs - CLOCK_SKEW_MS || ack.ackedAtMs > at + CLOCK_SKEW_MS) {
            return { accepted: false, reason: 'invalid-ack-time' };
        }
        entry.ackState = 'acked';
        entry.ackedAtMs = ack.ackedAtMs;
        emit('acked', { opId: entry.opId });
        return { accepted: true, opId: entry.opId };
    }

    async function handleReceipt(receipt) {
        const verification = verifyReceipt(receipt);
        if (verification.ok !== true) {
            rejected += 1;
            return { accepted: false, reason: verification.reason };
        }
        const entry = pending.get(receipt.opId);
        if (!entry) {
            rejected += 1;
            return { accepted: false, reason: 'unknown-op' };
        }
        if (receipt.nonce !== entry.nonce) {
            rejected += 1;
            return { accepted: false, reason: 'nonce-mismatch' };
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
        if (at > entry.expiresAtMs + CLOCK_SKEW_MS) {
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
        if (status === 'EXECUTED' && entry.ackState === 'acked') finish(entry, 'EXECUTED');
        else if (status === 'EXECUTED') finish(entry, 'EXECUTED_UNACKED', { reason: 'independent-ack-missing' });
        else finish(entry, status);
        return { accepted: true, status: entry.status };
    }

    function tick() {
        const at = now();
        prune();
        for (const entry of pending.values()) {
            if (entry.settled) continue;
            if (entry.ackState === 'waiting' && at > entry.ackDeadlineMs) entry.ackState = 'failed';
            if (at > entry.expiresAtMs) finish(entry, 'UNCONFIRMED', { reason: 'receipt-timeout' });
        }
        return pending.size;
    }

    // Settled entries stay briefly so late duplicate receipts are idempotent,
    // then are pruned; otherwise a long session would exhaust maxPending.
    function prune() {
        const at = now();
        for (const [opId, entry] of pending) {
            if (entry.settled && at - (entry.settledAt ?? at) > 60000) pending.delete(opId);
        }
    }

    function get(opId) {
        const entry = pending.get(opId);
        if (!entry) return null;
        return {
            opId: entry.opId,
            status: entry.status,
            ackState: entry.ackState,
            issuedAtMs: entry.issuedAtMs,
            expiresAtMs: entry.expiresAtMs,
            executedAtMs: entry.executedAtMs ?? null,
            resultCode: entry.receipt ? entry.receipt.resultCode : null,
        };
    }

    function disconnect(reason = 'transport-down') {
        closed = true;
        for (const entry of pending.values()) {
            if (!entry.settled) finish(entry, 'UNCONFIRMED', { reason });
            if (entry.ackState === 'waiting') entry.ackState = 'failed';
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
        return { issued, rejected, late, duplicates, pending: pending.size, closed };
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
    signReceipt,
    signAck,
    receiptParts,
    ackParts,
    RECEIPT_TTL_MS,
    ACK_TIMEOUT_MS,
    CLOCK_SKEW_MS,
};
