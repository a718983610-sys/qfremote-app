'use strict';

// Backend stream contract for the Dot bridge computer.
// The primary path is this process: session, snapshot, mouse, key,
// one-scalar text, clipboard, and file chunks. It does not open a browser.
// Opening QFR remote in a browser is auxiliary only.
// Nothing here dials a live host or stores a secret.

const crypto = require('node:crypto');
const { resumeLiveTransport, fpsForRtt, createDirectLane } = require('./direct-lane');

const FRONTEND_QFR = Object.freeze({
    role: 'auxiliary',
    primary: 'backend-stream',
    browserRemote: 'assist-only',
    note: '前端浏览器打开 QFR 远程只辅助。控机主路径是后端流，不把浏览器当主通道。',
});

const SEGMENTS = Object.freeze(['session', 'snapshot', 'mouse', 'key', 'text-key', 'clipboard', 'file']);

function sha256Hex(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function chooseControl({ builtinAvailable = false, approval = null, stepDone = false } = {}) {
    if (builtinAvailable === true) {
        return { channel: 'builtin', bridge: false, report: 'builtin', frontend: FRONTEND_QFR.role };
    }
    if (stepDone === true && approval && approval.approved === true) {
        return { channel: 'builtin', bridge: false, report: 'switched-back', code: 'bridge-step-finished', frontend: FRONTEND_QFR.role };
    }
    if (!approval || approval.approved !== true || approval.used === true) {
        return { channel: 'none', bridge: false, code: 'bridge-needs-parent-approval', frontend: FRONTEND_QFR.role };
    }
    return {
        channel: 'bridge',
        bridge: true,
        once: true,
        report: 'bridge-for-this-step',
        frontend: FRONTEND_QFR.role,
    };
}

function finishBridgeStep(approval) {
    if (!approval || approval.approved !== true) return { approved: false, used: false };
    return { approved: true, used: true, id: approval.id || null };
}

function acceptChunk(state, chunk) {
    const prev = state || { nextSeq: 1, segments: {} };
    if (!chunk || !SEGMENTS.includes(chunk.segment)) return { ok: false, code: 'BAD_SEGMENT', state: prev };
    if (!Number.isInteger(chunk.seq) || chunk.seq !== prev.nextSeq) {
        return { ok: false, code: 'SEQ_GAP', state: prev, expected: prev.nextSeq };
    }
    let payload = chunk.payload;
    if (chunk.segment === 'text-key') {
        const text = typeof payload === 'string' ? payload : '';
        const scalars = Array.from(text);
        if (scalars.length !== 1) return { ok: false, code: 'TEXT_NOT_PER_KEY', state: prev };
        payload = Buffer.from(text, 'utf8');
    } else if (typeof payload === 'string') payload = Buffer.from(payload, 'utf8');
    else if (!Buffer.isBuffer(payload)) payload = Buffer.alloc(0);
    if (!Number.isInteger(chunk.bytes) || chunk.bytes !== payload.length) {
        return { ok: false, code: 'LENGTH_MISMATCH', state: prev };
    }
    const hash = sha256Hex(payload);
    if (chunk.sha256 !== hash) return { ok: false, code: 'HASH_MISMATCH', state: prev };
    if (chunk.segment === 'file' && chunk.complete === true && chunk.bytes === 0 && prev.segments.file !== hash) {
        return { ok: false, code: 'FILE_EMPTY_COMPLETE', state: prev };
    }
    const next = {
        nextSeq: prev.nextSeq + 1,
        segments: { ...prev.segments, [chunk.segment]: hash },
    };
    return { ok: true, sha256: hash, state: next };
}

function segmentLatencies(marks) {
    if (!Array.isArray(marks) || marks.length === 0) return { ok: false, code: 'NO_MARKS' };
    const open = new Map();
    const rows = [];
    for (const mark of marks) {
        if (!mark || !SEGMENTS.includes(mark.segment) || (mark.phase !== 'start' && mark.phase !== 'end')) {
            return { ok: false, code: 'BAD_MARK' };
        }
        if (!Number.isFinite(mark.atMs)) return { ok: false, code: 'BAD_TIME' };
        if (mark.phase === 'start') {
            if (open.has(mark.segment)) return { ok: false, code: 'NESTED_SEGMENT' };
            open.set(mark.segment, mark.atMs);
            continue;
        }
        if (!open.has(mark.segment)) return { ok: false, code: 'END_WITHOUT_START' };
        const ms = mark.atMs - open.get(mark.segment);
        open.delete(mark.segment);
        if (ms < 0) return { ok: false, code: 'NEGATIVE_LATENCY' };
        rows.push({ segment: mark.segment, ms });
    }
    if (open.size) return { ok: false, code: 'OPEN_SEGMENT' };
    return { ok: true, segments: rows, collapsed: false };
}

function observeFrame(prev, frame, now, maxSilentMs) {
    const base = prev || { hash: null, changedAt: now, frozen: false };
    if (!frame || frame.source === 'screenshot') {
        return { ...base, live: false, frozen: false, code: 'SCREENSHOT_NOT_DIRECT' };
    }
    if (typeof frame.sha256 !== 'string' || !Number.isFinite(now)) {
        return { ...base, live: false, code: 'BAD_FRAME' };
    }
    if (frame.sha256 === base.hash) {
        const silent = now - base.changedAt;
        const frozen = silent >= maxSilentMs;
        return { hash: base.hash, changedAt: base.changedAt, live: !frozen, frozen, silentMs: silent, code: frozen ? 'FRAME_FROZEN' : 'UNCHANGED' };
    }
    return { hash: frame.sha256, changedAt: now, live: true, frozen: false, silentMs: 0, code: 'FRAME_MOVED' };
}

function observePermission(prev, sample) {
    const was = prev && prev.allowed === true;
    const allowed = sample && sample.allowed;
    const reportedOk = !!(sample && sample.reportedOk === true);
    const error = sample && sample.error ? String(sample.error) : '';
    if (was && allowed === false && reportedOk && !error) {
        return { allowed: false, silent: true, code: 'PERMISSION_SILENT_FAILURE' };
    }
    if (allowed === false) return { allowed: false, silent: false, code: 'PERMISSION_DENIED' };
    if (allowed === true) return { allowed: true, silent: false, code: 'PERMISSION_OK' };
    return { allowed: null, silent: false, code: 'PERMISSION_UNKNOWN' };
}

module.exports = {
    FRONTEND_QFR, SEGMENTS, chooseControl, finishBridgeStep, acceptChunk,
    segmentLatencies, observeFrame, observePermission,
    resumeLiveTransport, fpsForRtt, createDirectLane,
};
