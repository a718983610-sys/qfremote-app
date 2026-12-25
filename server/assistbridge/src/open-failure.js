'use strict';

// Opening failure taxonomy for the bridge. This module is pure: it never
// contains a token, a ticket, or a credential. It classifies an error that
// happened inside one opening stage so the HTTP response, the audit line and
// /status all use the same bounded set of reason codes.

function detailOf(err) {
    const text = String((err && err.message) || err || '');
    return text.replace(/\s+/g, ' ').slice(0, 200);
}

function classifyOpenFailure(err, stage = 'connect') {
    const code = String((err && err.code) || '');
    const name = String((err && err.name) || '');
    const message = String((err && err.message) || err || '');
    const safeStage = ['notify-ack', 'connect', 'first-frame'].includes(stage) ? stage : 'connect';
    let reason = 'open-failed';
    let retryable = true;
    if (code === 'OPEN_TIMEOUT' || name === 'AbortError' || /^OPEN_TIMEOUT:/.test(message)) {
        reason = 'open-timeout';
    } else if (code === 'NO_FRESH_FRAME' || /no fresh frame/i.test(message)) {
        reason = 'no-fresh-frame';
    } else if (/RELAY_TIMEOUT:/.test(message) || /agent never paired/i.test(message)) {
        reason = 'agent-not-paired';
    } else if (/NODE_NOT_VISIBLE/.test(message)) {
        reason = 'node-not-visible';
        retryable = false;
    } else if (/AUTH_FAIL|CONTROL_FAIL|HTTP_TIMEOUT|WS_CONNECT_TIMEOUT/.test(message) || code === 'STEP_TIMEOUT') {
        reason = 'control-unavailable';
    } else if (/CONNECT_IN_PROGRESS/.test(message)) {
        reason = 'connect-in-progress';
    } else if (safeStage === 'first-frame') {
        reason = 'first-frame-failed';
    }
    return {
        ok: false,
        code: reason,
        reason,
        stage: safeStage,
        errorCode: code || null,
        retryable,
        detail: detailOf(err),
    };
}

function publicOpenFailure(failure) {
    if (!failure) return null;
    return {
        code: failure.code,
        stage: failure.stage,
        retryable: failure.retryable === true,
        errorCode: failure.errorCode || null,
        detail: failure.detail || '',
    };
}

function openingTimings(timeline, nowMono) {
    if (!timeline) return null;
    const t = timeline;
    const diff = (a, b) => (Number.isFinite(t[a]) && Number.isFinite(t[b]) ? Math.max(0, t[a] - t[b]) : null);
    return {
        ackMs: diff('T02', 'T01'),
        connectMs: diff('T15', 'T02'),
        firstFrameMs: diff('T16', 'T15'),
        totalMs: Number.isFinite(t.T01) && Number.isFinite(nowMono) ? Math.max(0, nowMono - t.T01) : null,
        // Last stage reached is explicit; a missing number is never rendered as 0.
        stage: Number.isFinite(t.T17) ? 'live' : Number.isFinite(t.T16) ? 'first-frame' : Number.isFinite(t.T15) ? 'connect' : Number.isFinite(t.T02) ? 'notify-ack' : 'received',
        terminal: Number.isFinite(t.T05) ? { reasonCode: t._terminalReason || null, atMono: t.T05 } : null,
    };
}

module.exports = { classifyOpenFailure, publicOpenFailure, openingTimings };
