'use strict';
// audit.js — REAL production dependency of bridge.js (not a test stub).
//
// MG-09 rework, line B (dependency closure), ruling
// QFR-300-BATCH4-MG09-REWORK-20261207-001 §6. No usable production spec
// existed: the only prior copies are GAP-A harness stubs labelled
// "TEST STUB ONLY — NOT A DELIVERABLE" (in-memory, no disk, detail
// helpers returning {}). This module is implemented from the bridge.js
// call sites (see REPORT.md call-site table):
//
//   - AuditLog(dir) with append(type, fields) / purgeOld() /
//     writeAnchor() / find(type). Records are real JSONL lines on disk,
//     one file per UTC day (audit-YYYY-MM-DD.jsonl, 0600, dir 0700).
//   - Sensitive information is never written in cleartext: any field
//     whose key looks like a token / password / secret / cookie /
//     credential is replaced with '[redacted]' (recursively, with a
//     depth cap). Audit must never become a credential leak.
//   - append() never throws: a write failure is logged to stderr,
//     counted in this.dropped, and the line is kept in a bounded
//     in-memory fallback (1000 lines). bridge.js calls append() on
//     every route; an audit disk fault must not turn into a 500.
//   - Detail helpers describe events without content: textDetail()
//     records only the character count (typed text may be a password);
//     keyDetail()/mouseDetail() record key/zone names only (mouse
//     coordinates are already reduced to a nine-grid zone by
//     frame-assembler.zoneOf); snapshotDetail() records the JPEG size
//     and its sha256, never the bytes.
//   - Only Node built-ins (fs/path/crypto) are used. No network.
//   - No production keys, production config, or user data are read.
//     Only the directory passed in by the caller is touched.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SENSITIVE_KEY_RE = /token|password|passwd|pwd|secret|cookie|authorization|plaintext|credential|ticket|entitlement|pass\b/i;
const MAX_MEMORY_LINES = 1000;
const DEFAULT_RETENTION_DAYS = 30;

function dayString(d) {
    return d.toISOString().slice(0, 10);
}

// Recursively replace sensitive values with '[redacted]'. Depth-capped;
// circular structures are replaced with '[circular]'. Non-plain values
// (Buffer etc.) are summarised, never dumped raw.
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

class AuditLog {
    constructor(dir) {
        this.dir = dir || null;
        this.dropped = 0;
        this.lastError = null;
        this._memory = []; // bounded fallback when no dir / disk fault
        this._warnedNoDir = false;
        if (this.dir) {
            try { fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); }
            catch (e) {
                console.error('[audit] cannot create audit dir ' + this.dir + ': ' + e.message + '; audit falls back to memory only');
                this.lastError = e;
            }
        }
    }

    _fileFor(date) {
        return path.join(this.dir, 'audit-' + dayString(date || new Date()) + '.jsonl');
    }

    // Append one audit line. Returns the line object, or null if it could
    // not be persisted (counted in this.dropped). Never throws.
    append(type, fields) {
        const line = { type: String(type), at: new Date().toISOString(), atMs: Date.now(), ...(redact(fields || {})) };
        if (!this.dir) {
            if (!this._warnedNoDir) { console.error('[audit] no audit dir configured; audit lines kept in memory only'); this._warnedNoDir = true; }
            this._pushMemory(line);
            return line;
        }
        try {
            fs.appendFileSync(this._fileFor(), JSON.stringify(line) + '\n', { mode: 0o600 });
            return line;
        } catch (e) {
            console.error('[audit] append failed (' + type + '): ' + e.message);
            this.dropped++;
            this.lastError = e;
            this._pushMemory(line);
            return null;
        }
    }

    _pushMemory(line) {
        this._memory.push(line);
        if (this._memory.length > MAX_MEMORY_LINES) this._memory.splice(0, this._memory.length - MAX_MEMORY_LINES);
    }

    // Delete audit-*.jsonl files older than retentionDays (mtime-based).
    // Default 30 days. Missing dir is a no-op. Returns {removed}.
    purgeOld(retentionDays = DEFAULT_RETENTION_DAYS) {
        if (!this.dir) return { removed: 0 };
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        let removed = 0;
        try {
            for (const name of fs.readdirSync(this.dir)) {
                if (!/^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue;
                const p = path.join(this.dir, name);
                try {
                    if (fs.statSync(p).mtimeMs < cutoff) { fs.unlinkSync(p); removed++; }
                } catch (e) { /* per-file best effort */ }
            }
        } catch (e) { /* dir unreadable: nothing to purge */ }
        return { removed };
    }

    // Clean-shutdown marker. Best effort; never throws.
    writeAnchor() {
        try { this.append('anchor', { event: 'shutdown' }); } catch (e) { /* ignore */ }
    }

    // Read back audit lines of a given type (verification / diagnosis
    // use). Scans audit-*.jsonl in the dir plus the memory fallback.
    // Returns an array of parsed line objects (oldest first).
    find(type, { sinceMs = 0 } = {}) {
        const out = [];
        if (this.dir) {
            let names = [];
            try { names = fs.readdirSync(this.dir).filter((n) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort(); } catch (e) { names = []; }
            for (const name of names) {
                let raw;
                try { raw = fs.readFileSync(path.join(this.dir, name), 'utf8'); } catch (e) { continue; }
                for (const l of raw.split('\n')) {
                    if (!l) continue;
                    try {
                        const obj = JSON.parse(l);
                        if (obj.type === type && (!sinceMs || (obj.atMs || 0) >= sinceMs)) out.push(obj);
                    } catch (e) { /* skip corrupt line */ }
                }
            }
        }
        for (const obj of this._memory) {
            if (obj.type === type && (!sinceMs || (obj.atMs || 0) >= sinceMs)) out.push(obj);
        }
        return out;
    }
}

// Detail helpers: describe the event, never its sensitive content.
//
// textDetail(text): typed text may be a password — record only the
// character count, never the text itself.
function textDetail(text) {
    const n = typeof text === 'string' ? [...text].length : 0;
    return { textChars: n, textRedacted: true };
}

// keyDetail(name, {printable}): name is the key label bridge.js passes
// ('vk:82', 'combo', 'unicode', ...). No keystroke content is recorded.
function keyDetail(name, { printable } = {}) {
    return { key: String(name), printable: !!printable };
}

// mouseDetail(zone, action): zone is the nine-grid zone string from
// frame-assembler.zoneOf (never exact pixels); action is the mouse
// action name ('move' | 'click' | ...).
function mouseDetail(zone, action) {
    return { zone: String(zone == null ? 'unknown' : zone), action: String(action == null ? '' : action) };
}

// snapshotDetail(jpeg): JPEG size + sha256 fingerprint. The image bytes
// themselves are never written to the audit log.
function snapshotDetail(jpeg) {
    if (!jpeg || typeof jpeg.length !== 'number') return { jpegBytes: 0, jpegSha256: null };
    const buf = Buffer.isBuffer(jpeg) ? jpeg : Buffer.from(jpeg);
    return { jpegBytes: buf.length, jpegSha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

module.exports = { AuditLog, textDetail, keyDetail, mouseDetail, snapshotDetail };
