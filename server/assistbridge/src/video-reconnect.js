'use strict';

// V7 connectivity policy for the isolated video candidate.
//
// Pure decision helpers only: no timer, no socket, no credential. A caller feeds
// connection outcomes to decide() and uses the returned delay for its own
// reconnect attempt. The policy is deliberately fail-closed: only known
// transient transport failures are retried; entitlement/revocation/owner
// actions and unknown codes stop. A resume is allowed only when the same
// account/device/ticket, owner consent and current entitlement are all present.

const RETRYABLE_CODES = Object.freeze([
    'TRANSPORT_DOWN',
    'NETWORK_LOST',
    'NETWORK_CHANGED',
    'FRAME_STALE',
    'SESSION_TIMEOUT',
    'SERVER_BUSY',
]);
const TERMINAL_CODES = Object.freeze([
    'ENTITLEMENT_EXPIRED',
    'ENTITLEMENT_REVOKED',
    'ENTITLEMENT_DOWNGRADED',
    'TOKEN_UNBOUND',
    'TOKEN_MISMATCH',
    'SESSION_NOT_FOUND',
    'SESSION_REPLACED',
    'PAUSED_BY_USER',
    'OWNER_TAKEOVER',
    'VIDEO_STREAM_DISABLED',
]);

function createReconnectPolicy(options = {}) {
    const baseDelayMs = Number.isSafeInteger(options.baseDelayMs) && options.baseDelayMs >= 1 ? options.baseDelayMs : 250;
    const maxDelayMs = Number.isSafeInteger(options.maxDelayMs) && options.maxDelayMs >= baseDelayMs ? options.maxDelayMs : 8000;
    const factor = typeof options.factor === 'number' && options.factor >= 1 && options.factor <= 10 ? options.factor : 2;
    const jitter = typeof options.jitter === 'number' && options.jitter >= 0 && options.jitter <= 0.5 ? options.jitter : 0.2;
    const maxAttempts = Number.isSafeInteger(options.maxAttempts) && options.maxAttempts >= 1 ? options.maxAttempts : 8;
    const random = typeof options.random === 'function' ? options.random : Math.random;

    let attempts = 0;
    let stopped = false;
    let stopReason = null;

    function decide(outcome = {}) {
        const code = typeof outcome.code === 'string' ? outcome.code : 'UNKNOWN';
        if (stopped) {
            return Object.freeze({ action: 'stop', reason: stopReason, code, attempt: attempts, delayMs: 0 });
        }
        if (outcome.explicit === true) {
            stopped = true;
            stopReason = 'explicit-stop';
            return Object.freeze({ action: 'stop', reason: stopReason, code, attempt: attempts, delayMs: 0 });
        }
        if (TERMINAL_CODES.includes(code)) {
            stopped = true;
            stopReason = code;
            return Object.freeze({ action: 'stop', reason: stopReason, code, attempt: attempts, delayMs: 0 });
        }
        if (!RETRYABLE_CODES.includes(code)) {
            stopped = true;
            stopReason = 'non-retryable';
            return Object.freeze({ action: 'stop', reason: stopReason, code, attempt: attempts, delayMs: 0 });
        }
        attempts += 1;
        if (attempts > maxAttempts) {
            stopped = true;
            stopReason = 'attempts-exhausted';
            return Object.freeze({ action: 'stop', reason: stopReason, code, attempt: attempts, delayMs: 0 });
        }
        const raw = Math.min(maxDelayMs, baseDelayMs * Math.pow(factor, attempts - 1));
        const rawSample = random();
        const sample = Math.min(1, Math.max(0, typeof rawSample === 'number' ? rawSample : 0.5));
        // Never reveal a negative or sub-millisecond delay; jitter only moves
        // within [1-jitter, 1+jitter] of the capped raw backoff.
        const spread = 1 - jitter + 2 * jitter * sample;
        const delayMs = Math.max(0, Math.round(raw * spread));
        return Object.freeze({ action: 'retry', reason: 'transient', code, attempt: attempts, delayMs });
    }

    function onConnected() {
        attempts = 0;
        stopped = false;
        stopReason = null;
    }

    function state() {
        return { attempts, stopped, stopReason, baseDelayMs, maxDelayMs, maxAttempts };
    }

    return Object.freeze({ decide, onConnected, state });
}

// Facts are supplied by the caller after checking its own authority. Anything
// missing is a refusal; a browser-supplied "sameDevice" boolean is not trusted
// as authorization by itself.
function evaluateResume(facts, now = Date.now()) {
    if (!facts || typeof facts !== 'object') return Object.freeze({ ok: false, code: 'NO_FACTS' });
    if (facts.explicit === true) return Object.freeze({ ok: false, code: 'EXPLICIT_STOP' });
    if (facts.revoked === true) return Object.freeze({ ok: false, code: 'REVOKED' });
    if (facts.accountMatch !== true || facts.deviceMatch !== true) return Object.freeze({ ok: false, code: 'BINDING_CHANGED' });
    if (facts.ownerConsent !== true) return Object.freeze({ ok: false, code: 'CONSENT_MISSING' });
    if (facts.ticketValid !== true) return Object.freeze({ ok: false, code: 'TOKEN_INVALID' });
    if (facts.pausedByUser === true) return Object.freeze({ ok: false, code: 'PAUSED_BY_USER' });
    if (facts.entitlementCurrent !== true) return Object.freeze({ ok: false, code: 'ENTITLEMENT_REQUIRED' });
    if (!Number.isFinite(facts.expiresAtMs) || facts.expiresAtMs <= now) return Object.freeze({ ok: false, code: 'ENTITLEMENT_EXPIRED' });
    return Object.freeze({ ok: true, needsKeyframe: true });
}

module.exports = { createReconnectPolicy, evaluateResume, RETRYABLE_CODES, TERMINAL_CODES };
