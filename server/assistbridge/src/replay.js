'use strict';
// replay.js — REAL production dependency of bridge.js (not a test stub).
//
// MG-09 rework, line B (dependency closure), ruling
// QFR-300-BATCH4-MG09-REWORK-20261207-001 §6. No usable production spec
// existed: the only prior copies are GAP-A harness stubs labelled
// "TEST STUB ONLY — NOT A DELIVERABLE" (in-memory only, close() always
// returning a fake anchor). This module is implemented from the bridge.js
// call sites (see REPORT.md call-site table) with real file-backed,
// session-isolated replay records:
//
//   - One directory per session under replayDir (sessionId is strictly
//     validated: [A-Za-z0-9][A-Za-z0-9_-]{0,127}; anything else throws,
//     so a session id can never escape its directory via traversal).
//   - writeMeta(meta) writes meta.json atomically (tmp+rename, 0600)
//     and returns the sha256 of the canonical meta JSON (bridge.js
//     stores it as headerHash). Meta fields are redacted the same way
//     as audit fields (no token/password/secret in cleartext).
//   - recordFrame(hash, len) / recordAction(type, fields) append
//     JSONL lines. They never throw into bridge.js callbacks: a write
//     fault is recorded (this.writeError) and the record is dropped,
//     which makes close() report incomplete=true instead of faking a
//     complete replay.
//   - maxBytes cap: once the session's recorded bytes reach the cap,
//     further records are dropped and the replay is marked truncated
//     (incomplete=true). The cap is enforced, not ignored.
//   - close(reason, counters) is idempotent, writes close.json, and
//     returns {closeAnchor, incomplete, reason, counters} where
//     closeAnchor = sha256(headerHash + reason + counters + counts)
//     and incomplete = truncated || writeError || meta never written.
//     A close anchor is only claimed for what was actually recorded.
//   - static purgeOld(replayDir, retentionDays) removes session dirs
//     older than the retention (mtime-based); a missing dir is a no-op.
//   - Only Node built-ins (fs/path/crypto) are used. No network.
//   - No production keys, production config, or user data are read.
//     Only the directory passed in by the caller is touched.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SENSITIVE_KEY_RE = /token|password|passwd|pwd|secret|cookie|authorization|plaintext|credential|ticket|entitlement|pass\b/i;

function sha256Hex(s) {
    return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function redact(value, depth = 0, seen = new Set()) {
    if (depth > 6) return '[redacted:too-deep]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[binary len=' + value.length + ']';
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) {
        if (seen.has(value)) return '[circular]';
        seen.add(value);
        const out = value.map((v) => redact(v, depth + 1, seen));
        seen.delete(value);
        return out;
    }
    if (typeof value === 'object') {
        if (seen.has(value)) return '[circular]';
        seen.add(value);
        const out = {};
        for (const k of Object.keys(value)) {
            if (SENSITIVE_KEY_RE.test(k)) out[k] = '[redacted]';
            else out[k] = redact(value[k], depth + 1, seen);
        }
        seen.delete(value);
        return out;
    }
    return '[redacted:unserializable]';
}

function canonicalJson(obj) {
    if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
    if (Array.isArray(obj)) return '[' + obj.map(canonicalJson).join(',') + ']';
    const keys = Object.keys(obj).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
}

class SessionReplay {
    constructor(replayDir, sessionId, opts = {}) {
        if (!replayDir || typeof replayDir !== 'string') throw new Error('SessionReplay: replayDir required');
        if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
            throw new Error('SessionReplay: invalid sessionId');
        }
        this.replayDir = replayDir;
        this.sessionId = sessionId;
        this.maxBytes = Number.isInteger(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : 500 * 1024 * 1024;
        this.retentionDays = Number.isInteger(opts.retentionDays) && opts.retentionDays > 0 ? opts.retentionDays : 7;
        this.dir = path.join(replayDir, sessionId);
        this.closed = false;
        this.metaWritten = false;
        this.headerHash = null;
        this.truncated = false;
        this.writeError = false;
        this.bytes = 0;
        this.frames = 0;
        this.actions = 0;
        this._closeRecord = null;
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    }

    _appendFile(name, line) {
        if (this.closed) return false;
        if (this.bytes >= this.maxBytes) { this.truncated = true; return false; }
        try {
            fs.appendFileSync(path.join(this.dir, name), line + '\n', { mode: 0o600 });
            this.bytes += Buffer.byteLength(line) + 1;
            if (this.bytes >= this.maxBytes) this.truncated = true;
            return true;
        } catch (e) {
            console.error('[replay] append failed for session ' + this.sessionId + ': ' + e.message);
            this.writeError = true;
            return false;
        }
    }

    // Write the session header (meta.json) atomically. Returns the sha256
    // of the canonical meta JSON (bridge.js stores it as headerHash).
    writeMeta(meta) {
        const clean = redact(meta || {});
        const canonical = canonicalJson(clean);
        const hash = sha256Hex(canonical);
        const tmp = path.join(this.dir, 'meta.json.tmp-' + process.pid);
        try {
            fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', { mode: 0o600 });
            fs.renameSync(tmp, path.join(this.dir, 'meta.json'));
            this.metaWritten = true;
            this.headerHash = hash;
            return hash;
        } catch (e) {
            try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
            throw new Error('SessionReplay.writeMeta failed: ' + e.message);
        }
    }

    // Record one frame reference (hash + byte length). No image bytes are
    // stored here. Returns false when dropped (closed / capped / error).
    recordFrame(hash, len) {
        if (this.closed) return false;
        const line = JSON.stringify({ t: Date.now(), hash: String(hash == null ? '' : hash), len: Number(len) || 0 });
        if (this._appendFile('frames.jsonl', line)) { this.frames++; return true; }
        return false;
    }

    // Record one action. Fields are redacted (no secrets in the replay).
    // Returns false when dropped (closed / capped / error).
    recordAction(type, fields) {
        if (this.closed) return false;
        const line = JSON.stringify({ t: Date.now(), type: String(type), ...(redact(fields || {})) });
        if (this._appendFile('actions.jsonl', line)) { this.actions++; return true; }
        return false;
    }

    // Close the replay record. Idempotent: a second call returns the same
    // record. incomplete=true iff recording was truncated by the byte
    // cap, a write failed, or no meta was ever written — i.e. the replay
    // on disk is not a complete record of the session.
    close(reason, counters) {
        if (this._closeRecord) return { ...this._closeRecord };
        this.closed = true;
        const safeCounters = counters && typeof counters === 'object' ? { ...counters } : {};
        const incomplete = this.truncated || this.writeError || !this.metaWritten;
        const closeAnchor = sha256Hex(
            (this.headerHash || 'no-meta') + '|' + String(reason) + '|'
            + canonicalJson(safeCounters) + '|' + this.frames + '|' + this.actions + '|' + this.bytes);
        const rec = {
            sessionId: this.sessionId,
            reason: String(reason),
            counters: safeCounters,
            closeAnchor, incomplete,
            frames: this.frames, actions: this.actions, bytes: this.bytes,
            truncated: this.truncated, writeError: this.writeError,
            closedAt: new Date().toISOString(),
        };
        try {
            fs.writeFileSync(path.join(this.dir, 'close.json'), JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 });
        } catch (e) {
            console.error('[replay] close.json write failed for session ' + this.sessionId + ': ' + e.message);
            rec.incomplete = true;
        }
        this._closeRecord = rec;
        return { closeAnchor: rec.closeAnchor, incomplete: rec.incomplete, reason: rec.reason, counters: rec.counters };
    }

    // Remove session replay dirs older than retentionDays (mtime-based).
    // A missing replayDir is a no-op. Returns {removed, kept}.
    static purgeOld(replayDir, retentionDays = 7) {
        if (!replayDir || typeof replayDir !== 'string') return { removed: 0, kept: 0 };
        const days = Number.isInteger(retentionDays) && retentionDays > 0 ? retentionDays : 7;
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        let removed = 0, kept = 0;
        let names = [];
        try { names = fs.readdirSync(replayDir); } catch (e) { return { removed: 0, kept: 0 }; }
        for (const name of names) {
            if (!SESSION_ID_RE.test(name)) continue;
            const p = path.join(replayDir, name);
            try {
                if (fs.statSync(p).mtimeMs < cutoff) { fs.rmSync(p, { recursive: true, force: true }); removed++; }
                else kept++;
            } catch (e) { /* per-entry best effort */ }
        }
        return { removed, kept };
    }
}

module.exports = { SessionReplay };
