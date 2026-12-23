'use strict';
// tokens.js — REAL production dependency of bridge.js (not a test stub).
//
// MG-09 rework, line B (dependency closure), ruling
// QFR-300-BATCH4-MG09-REWORK-20261207-001 §6. No usable production spec
// existed: GAP-D-REPORT/MANIFEST only record that the cross-line test
// copied in-memory stubs from the GAP-A harness, and every copy of those
// stubs is labelled "TEST STUB ONLY — NOT A DELIVERABLE". This module is
// therefore implemented from the bridge.js call sites (see REPORT.md
// call-site table) with fail-closed semantics:
//
//   - Only a sha256 hash of a token is ever stored or compared. The
//     plaintext token is never written to disk, never logged, and never
//     returned by verify().
//   - verify() returns null for a missing, unknown, malformed, or
//     revoked token. There is no default-allow path.
//   - Persistence is a JSON file (0600, atomic tmp+rename). A missing
//     file means an empty store (fail-closed). A corrupt file is logged
//     and treated as empty (fail-closed), never auto-seeded.
//   - No file path given (undefined) means memory-only operation; the
//     module never throws from the constructor, because bridge.js builds
//     it in its own constructor outside any try/catch.
//   - No production keys, production config, or user data are read.
//     Only the path passed in by the caller is touched.
//   - Only Node built-ins (fs/path/crypto) are used. No network.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HASH_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function boundFields(r) {
    const out = {};
    if (r && typeof r.boundNodeId === 'string' && r.boundNodeId.length > 0) out.boundNodeId = r.boundNodeId;
    if (r && Number.isFinite(r.expiresAt)) out.expiresAt = r.expiresAt;
    return out;
}

function sha256Hex(s) {
    return crypto.createHash('sha256').update(String(s)).digest('hex');
}

class TokenStore {
    constructor(filePath) {
        this.filePath = filePath || null;
        this.records = new Map(); // plaintextHash -> record
        this._persistFailed = false;
        if (this.filePath) this._load();
    }

    _load() {
        let raw;
        try { raw = fs.readFileSync(this.filePath, 'utf8'); }
        catch (e) {
            if (e && e.code === 'ENOENT') return; // missing file: empty store (fail-closed)
            console.error('[tokens] cannot read token file ' + this.filePath + ': ' + e.message + '; starting with an empty store');
            return;
        }
        let doc;
        try { doc = JSON.parse(raw); }
        catch (e) {
            console.error('[tokens] token file ' + this.filePath + ' is not valid JSON; starting with an empty store (fail-closed)');
            return;
        }
        const list = doc && Array.isArray(doc.records) ? doc.records : [];
        for (const r of list) {
            if (r && typeof r.id === 'string' && typeof r.role === 'string'
                && typeof r.plaintextHash === 'string' && HASH_RE.test(r.plaintextHash)) {
                this.records.set(r.plaintextHash, {
                    id: r.id, role: r.role, plaintextHash: r.plaintextHash,
                    sessionId: typeof r.sessionId === 'string' ? r.sessionId : undefined,
                    createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
                    ...boundFields(r),
                });
            }
        }
    }

    _persist() {
        if (!this.filePath) return true; // memory-only mode: nothing to persist
        const doc = { version: 1, records: [...this.records.values()] };
        try {
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
            const tmp = this.filePath + '.tmp-' + process.pid;
            fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
            fs.renameSync(tmp, this.filePath);
            try { fs.chmodSync(this.filePath, 0o600); } catch (e) { /* best effort */ }
            this._persistFailed = false;
            return true;
        } catch (e) {
            console.error('[tokens] cannot persist token file ' + this.filePath + ': ' + e.message);
            this._persistFailed = true;
            return false;
        }
    }

    // Write the store and read it back. Migration is not done until the
    // file on disk contains this id and bound node. No fsync, no file,
    // or a read-back that does not match is a failure.
    _persistConfirmed(id, nodeId) {
        if (!this.filePath) return false;
        const doc = { version: 1, records: [...this.records.values()] };
        const body = JSON.stringify(doc, null, 2) + '\n';
        let fd = null;
        const tmp = this.filePath + '.tmp-' + process.pid;
        try {
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
            fd = fs.openSync(tmp, 'w', 0o600);
            fs.writeFileSync(fd, body);
            fs.fsyncSync(fd);
            fs.closeSync(fd);
            fd = null;
            fs.renameSync(tmp, this.filePath);
            try { fs.chmodSync(this.filePath, 0o600); } catch (e) { /* best effort */ }
            try {
                const dirfd = fs.openSync(path.dirname(this.filePath), 'r');
                try { fs.fsyncSync(dirfd); } finally { fs.closeSync(dirfd); }
            } catch (e) { /* directory fsync is best effort */ }
            const raw = fs.readFileSync(this.filePath, 'utf8');
            const parsed = JSON.parse(raw);
            const list = parsed && Array.isArray(parsed.records) ? parsed.records : [];
            const row = list.find((r) => r && r.id === id);
            if (!row || row.boundNodeId !== nodeId) {
                this._persistFailed = true;
                return false;
            }
            this._persistFailed = false;
            return true;
        } catch (e) {
            if (fd != null) { try { fs.closeSync(fd); } catch (e2) { /* ignore */ } }
            try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
            console.error('[tokens] cannot confirm token file ' + this.filePath + ': ' + e.message);
            this._persistFailed = true;
            return false;
        }
    }
    // Create a new token. Returns { record, plaintext }. The plaintext is
    // returned exactly once to the caller; only its hash is stored.
    // role must be a non-empty string ('assistant' | 'owner' | 'view' ...).
    static generate(role, opts = {}) {
        const { idPrefix = 'tok', boundNodeId, expiresAt } = opts;
        if (typeof role !== 'string' || role.length === 0) throw new Error('TokenStore.generate: role required');
        const prefix = String(idPrefix).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'tok';
        const id = prefix + '_' + crypto.randomBytes(8).toString('hex');
        const plaintext = id + '.' + crypto.randomBytes(16).toString('hex');
        const record = { id, role, plaintextHash: sha256Hex(plaintext), createdAt: Date.now(), ...boundFields({ boundNodeId, expiresAt }) };
        return { record, plaintext };
    }

    // Store a record produced by generate() (or equivalent). Validates the
    // shape; rejects anything without a proper sha256 hash. Returns the
    // stored record (a copy, without any plaintext — there is none).
    add(record) {
        if (!record || typeof record.id !== 'string' || !ID_RE.test(record.id)
            || typeof record.role !== 'string' || record.role.length === 0
            || typeof record.plaintextHash !== 'string' || !HASH_RE.test(record.plaintextHash)) {
            throw new Error('TokenStore.add: invalid token record');
        }
        const stored = {
            id: record.id, role: record.role, plaintextHash: record.plaintextHash,
            sessionId: typeof record.sessionId === 'string' ? record.sessionId : undefined,
            createdAt: typeof record.createdAt === 'number' ? record.createdAt : Date.now(),
            ...boundFields(record),
        };
        this.records.set(stored.plaintextHash, stored);
        this._persist();
        return { ...stored };
    }

    // Verify a presented plaintext token. Returns a copy of the record
    // ({id, role, sessionId?, createdAt}) or null. Comparison is
    // timing-safe over the hash; a missing/unknown/revoked token is null.
    // Never returns or logs the plaintext.
    verify(plaintext) {
        if (typeof plaintext !== 'string' || plaintext.length === 0) return null;
        const h = sha256Hex(plaintext);
        const rec = this.records.get(h);
        if (!rec) return null;
        // Timing-safe equality on the stored hash (defence in depth: the
        // Map lookup already matched, but do not leak timing on the path).
        const a = Buffer.from(h, 'utf8');
        const b = Buffer.from(rec.plaintextHash, 'utf8');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
        if (Number.isFinite(rec.expiresAt) && Date.now() >= rec.expiresAt) return null;
        return { ...rec };
    }

    // Revoke by token id. Removes every record with that id. Returns true
    // if at least one record was removed, false otherwise.
    revoke(id) {
        if (typeof id !== 'string') return false;
        let removed = false;
        for (const [h, r] of this.records) {
            if (r.id === id) { this.records.delete(h); removed = true; }
        }
        if (removed) this._persist();
        return removed;
    }

    // Lookup by token id. Returns a copy, never a plaintext.
    findById(id) {
        if (typeof id !== 'string') return null;
        for (const r of this.records.values()) {
            if (r.id === id) return { ...r };
        }
        return null;
    }

    // Bind an already-issued record to one node. Does not rotate the
    // secret and does not print it. Refuses to move a token that is
    // already bound to a different node.
    bindNode(id, nodeId) {
        if (typeof id !== 'string' || typeof nodeId !== 'string' || nodeId.length === 0) {
            return { ok: false, code: 'bad-bind' };
        }
        let found = null;
        for (const r of this.records.values()) {
            if (r.id === id) { found = r; break; }
        }
        if (!found) return { ok: false, code: 'NOT_FOUND' };
        if (typeof found.boundNodeId === 'string' && found.boundNodeId.length > 0 && found.boundNodeId !== nodeId) {
            return { ok: false, code: 'already-bound-elsewhere', boundNodeId: found.boundNodeId };
        }
        if (!this.filePath) return { ok: false, code: 'persist-failed' };
        if (found.boundNodeId === nodeId) {
            if (!this._persistConfirmed(id, nodeId)) return { ok: false, code: 'persist-failed' };
            return { ok: true, already: true, boundNodeId: nodeId };
        }
        const previous = found.boundNodeId;
        found.boundNodeId = nodeId;
        if (!this._persistConfirmed(id, nodeId)) {
            if (typeof previous === 'string' && previous.length > 0) found.boundNodeId = previous;
            else delete found.boundNodeId;
            return { ok: false, code: 'persist-failed' };
        }
        return { ok: true, migrated: true, boundNodeId: nodeId };
    }
}

// Extract the bearer token from an incoming request: Authorization:
// Bearer <token>, then x-bridge-token, then ?token=. Returns the token
// string or null. Never throws on a malformed request.
function extractToken(req) {
    try {
        const h = (req && req.headers) || {};
        const auth = h.authorization || h.Authorization || '';
        if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7) || null;
        if (typeof h['x-bridge-token'] === 'string' && h['x-bridge-token']) return h['x-bridge-token'];
        if (typeof req.url === 'string') {
            const u = new URL(req.url, 'http://bridge');
            const t = u.searchParams.get('token');
            if (t) return t;
        }
    } catch (e) { /* malformed request: no token */ }
    return null;
}

module.exports = { TokenStore, extractToken };
