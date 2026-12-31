'use strict';

// V5 host-side sender.
//
// This is the module a same-version host MESAgent build must load. It receives a
// qfHostOp, emits an independent qfHostAck before execution, executes through the
// host's native injectInput, and only then emits a signed qfHostReceipt that
// states whether the host reports the action executed. Duplicate ops replay the
// cached receipt without injecting again. A transport close releases every key
// the sender saw pressed, but the sender cannot read physical hardware state and
// therefore never claims a verified physical release.

const { signReceipt, signAck, createOperationWindow, canonicalEncoded } = require('./host-receipt');

const MAX_KEYS = 32;
const CACHE_LIMIT = 512;

function createHostSender(options = {}) {
    const clock = typeof options.clock === 'function' ? options.clock : Date.now;
    const transport = options.transport;
    const injectInput = options.injectInput;
    const key = options.sharedSecret;
    const sessionId = options.sessionId;
    const generation = options.generation;
    const deviceId = typeof options.deviceId === 'string' && options.deviceId.length > 0 ? options.deviceId : null;
    const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;

    if (!transport || typeof transport.send !== 'function' || typeof transport.on !== 'function') throw new TypeError('transport with send/on required');
    if (typeof injectInput !== 'function') throw new TypeError('injectInput required');
    if (!Buffer.isBuffer(key) || key.length < 32) throw new TypeError('shared secret required');
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw new TypeError('sessionId required');
    if (!Number.isSafeInteger(generation) || generation < 1) throw new TypeError('generation required');

    const receipts = new Map();
    const running = new Map();
    const reserve = createOperationWindow();
    let closed = false;
    const pressed = new Set();
    let installed = false;
    let unsubscribe = null;
    let lastRelease = null;
    let executed = 0;
    let refused = 0;

    function now() {
        const value = clock();
        if (!Number.isFinite(value)) throw new TypeError('clock must return a finite time');
        return value;
    }

    function emit(kind, payload) {
        if (!onEvent) return;
        try { onEvent(Object.freeze({ kind, ...payload })); } catch { /* observer only */ }
    }

    function remember(opId, receipt, ack = null) {
        receipts.set(opId, { receipt, ack });
        while (receipts.size > CACHE_LIMIT) {
            const oldest = receipts.keys().next().value;
            receipts.delete(oldest);
        }
    }

    function trackPress(op) {
        const payload = op.payload || {};
        const kind = op.kind;
        if (kind === 'key' && typeof payload.key === 'string') {
            if (payload.action === 'down') {
                if (pressed.size >= MAX_KEYS) return;
                pressed.add(`key:${payload.key}`);
            } else if (payload.action === 'up') {
                pressed.delete(`key:${payload.key}`);
            }
        } else if (kind === 'mouse' && typeof payload.button === 'string') {
            if (payload.action === 'down') {
                if (pressed.size >= MAX_KEYS) return;
                pressed.add(`mouse:${payload.button}`);
            } else if (payload.action === 'up') {
                pressed.delete(`mouse:${payload.button}`);
            }
        }
    }

    function buildReceipt(op, outcome) {
        const receipt = {
            opId: op.opId,
            sessionId,
            generation,
            nonce: op.nonce,
            executed: outcome.executed === true,
            executedAtMs: Number.isSafeInteger(outcome.executedAtMs) ? outcome.executedAtMs : now(),
            resultCode: typeof outcome.resultCode === 'string' && outcome.resultCode.length > 0 ? outcome.resultCode.slice(0, 64) : (outcome.executed === true ? 'OK' : 'NOT_EXECUTED'),
        };
        if (deviceId !== null) receipt.deviceId = deviceId;
        // Read-back of the parameters the host actually encoded for the
        // native call, as returned by injectInput. Never echo typed text:
        // text/password fields are dropped before signing.
        const rawEncoded = outcome.encoded && typeof outcome.encoded === 'object' ? { ...outcome.encoded } : null;
        if (rawEncoded) { delete rawEncoded.text; delete rawEncoded.password; }
        const encoded = canonicalEncoded(rawEncoded);
        if (encoded) receipt.encoded = Object.freeze(encoded);
        return Object.freeze({ ...receipt, hmac: signReceipt(key, receipt) });
    }

    async function send(kind, payload) {
        try {
            await transport.send(kind, payload);
            return true;
        } catch {
            return false;
        }
    }

    async function handleOp(op) {
        if (!op || typeof op !== 'object') return { accepted: false, reason: 'invalid-op' };
        if (op.sessionId !== sessionId || op.generation !== generation) return { accepted: false, reason: 'wrong-binding' };
        if (deviceId !== null && op.deviceId !== undefined && op.deviceId !== null && op.deviceId !== deviceId) return { accepted: false, reason: 'wrong-device' };
        if (typeof op.opId !== 'string' || !op.opId.length || op.opId.length > 128 || typeof op.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(op.nonce)) return { accepted: false, reason: 'malformed-op' };
        if (closed) return { accepted:false, reason:'transport-down' };
        const cached = receipts.get(op.opId);
        const active = running.get(op.opId);
        if (cached || active) {
            const nonce = cached ? cached.receipt.nonce : active.nonce;
            if (op.nonce !== nonce) return { accepted:false, reason:'nonce-mismatch' };
            // Replay original evidence only. Never run the injector twice,
            // including while the original native call is still outstanding.
            const evidence = cached || await active.result;
            if (!evidence.receipt || closed) return { accepted:false, reason:'transport-down' };
            if (evidence.ack) void send('qfHostAck', evidence.ack);
            await send('qfHostReceipt', evidence.receipt);
            return { accepted:true, duplicate:true, receipt:evidence.receipt };
        }
        if (running.size >= CACHE_LIMIT) return { accepted:false, reason:'host-busy' };
        const receivedAt = now();
        const refusal = reserve(op.opId, receivedAt);
        if (refusal) return { accepted:false, reason:refusal === 'DUPLICATE_OP_ID' ? 'duplicate-op' : 'host-busy' };
        const result = Promise.resolve().then(() => execute(op, receivedAt));
        running.set(op.opId, { nonce:op.nonce, result });
        try { return await result; }
        finally { running.delete(op.opId); }
    }

    async function execute(op, receivedAt) {
        if (closed) return { accepted:false, reason:'transport-down' };
        if (op.expiresAtMs !== undefined && (!Number.isSafeInteger(op.expiresAtMs) || op.expiresAtMs <= now())) {
            const receipt = buildReceipt(op, { executed: false, resultCode: 'ACTION_EXPIRED' });
            remember(op.opId, receipt);
            refused += 1;
            await send('qfHostReceipt', receipt);
            return { accepted: true, expired: true, executed: false, receipt };
        }
        const ack = {
            opId: op.opId,
            sessionId,
            generation,
            nonce: op.nonce,
            ackedAtMs: now(),
        };
        if (deviceId !== null) ack.deviceId = deviceId;
        const signedAck = Object.freeze({ ...ack, hmac: signAck(key, ack) });
        // Start delivery before injection, but don't wait for a socket flush.
        // The bridge requires both signed messages, in either arrival order.
        void send('qfHostAck', signedAck);
        if (closed) return { accepted:false, reason:'transport-down' };
        let outcome;
        try {
            const raw = await injectInput({ ...op, receivedAtMs: receivedAt });
            if (!raw || typeof raw !== 'object' || typeof raw.executed !== 'boolean') {
                outcome = { executed: false, resultCode: 'NO_EXECUTION_EVIDENCE' };
            } else {
                outcome = {
                    executed: raw.executed === true,
                    executedAtMs: raw.executedAtMs,
                    resultCode: raw.resultCode ?? (raw.executed === true ? 'OK' : 'HOST_REFUSED'),
                    encoded: raw.encoded,
                };
            }
        } catch {
            outcome = { executed: false, resultCode: 'INJECT_THREW' };
        }
        if (outcome.executed === true) {
            executed += 1;
            trackPress(op);
        } else {
            refused += 1;
        }
        const receipt = buildReceipt(op, outcome);
        remember(op.opId, receipt, signedAck);
        // Close may race an in-flight native key-down. Release after it
        // completes as well, without claiming the hardware state is known.
        if (closed && pressed.size) await releasePressed('transport-down');
        if (!closed) await send('qfHostReceipt', receipt);
        emit(outcome.executed === true ? 'executed' : 'refused', { opId: op.opId, resultCode: receipt.resultCode });
        return { accepted: true, executed: outcome.executed === true, receipt, ack:signedAck };
    }

    let releaseTail = Promise.resolve();
    function releasePressed(reason = 'transport-down') {
        const release = () => releaseNow(reason);
        releaseTail = releaseTail.then(release,release);
        return releaseTail;
    }

    async function releaseNow(reason) {
        const released = [];
        const failed = [];
        for (const entry of [...pressed]) {
            const [type, ...rest] = entry.split(':');
            const value = rest.join(':');
            const op = type === 'key'
                ? { kind: 'key', payload: { key: value, action: 'up' } }
                : { kind: 'mouse', payload: { button: value, action: 'up' } };
            try {
                const raw = await injectInput({ ...op, synthetic: true, reason, sessionId, generation, receivedAtMs: now() });
                if (raw && typeof raw === 'object' && raw.executed === true) {
                    released.push(entry);
                    pressed.delete(entry);
                } else {
                    failed.push(entry);
                }
            } catch {
                failed.push(entry);
            }
        }
        lastRelease = Object.freeze({
            reason,
            released,
            failed,
            physicalReleaseVerified: false,
            atMs: now(),
        });
        emit('released', lastRelease);
        return lastRelease;
    }

    function install() {
        if (installed) return false;
        const off = transport.on('qfHostOp', handleOp);
        unsubscribe = typeof off === 'function' ? off : null;
        installed = true;
        if (typeof transport.onClose === 'function') {
            transport.onClose(() => {
                closed = true;
                return releasePressed('transport-down');
            });
        }
        return true;
    }

    function uninstall() {
        if (!installed) return false;
        if (unsubscribe) unsubscribe();
        installed = false;
        return true;
    }

    function state() {
        return {
            installed,
            sessionId,
            generation,
            deviceId,
            executed,
            refused,
            cached: receipts.size,
            pressed: [...pressed],
            lastRelease,
        };
    }

    return Object.freeze({ install, uninstall, handleOp, releasePressed, state });
}

module.exports = { createHostSender };
