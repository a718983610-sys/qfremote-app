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
        this._diskRecords = [];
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
        this._diskRecords = list.map((r) => ({ ...r }));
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
            this._diskRecords = doc.records.map((r) => ({ ...r }));
            this._persistFailed = false;
            return true;
        } catch (e) {
            console.error('[tokens] cannot persist token file ' + this.filePath + ': ' + e.message);
            this._persistFailed = true;
            return false;
        }
    }

    // Write the store and read it back. A migration is not done until the
    // file on disk matches every expected id. No file, no fsync, or a
    // read-back that does not match is a failure. On that failure the
    // previous file bytes are written back.
    _snapshotFile() {
        if (!this.filePath) return { error: true };
        try {
            return { prevBytes: fs.readFileSync(this.filePath), hadFile: true, error: false };
        } catch (e) {
            if (e && e.code === 'ENOENT') return { prevBytes: null, hadFile: false, error: false };
            return { error: true };
        }
    }

    _readConfirmedFile() {
        return fs.readFileSync(this.filePath, 'utf8');
    }

    _restorePrevious(prevBytes, hadFile) {
        const tmp = this.filePath + '.restore-' + process.pid;
        try {
            if (!hadFile) {
                try { fs.unlinkSync(this.filePath); } catch (e) { /* nothing to remove */ }
                return;
            }
            const fd = fs.openSync(tmp, 'w', 0o600);
            try {
                fs.writeFileSync(fd, prevBytes);
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            fs.renameSync(tmp, this.filePath);
            try { fs.chmodSync(this.filePath, 0o600); } catch (e) { /* best effort */ }
        } catch (e) {
            try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
            console.error('[tokens] cannot restore token file ' + this.filePath + ': ' + e.message);
        }
    }

    _bodyRecords() {
        const live = [...this.records.values()];
        const disk = Array.isArray(this._diskRecords) ? this._diskRecords : [];
        if (disk.length !== live.length) return live;
        const byHash = new Map(live.map((r) => [r.plaintextHash, r]));
        const merged = [];
        for (const raw of disk) {
            if (!raw || typeof raw.plaintextHash !== 'string' || !byHash.has(raw.plaintextHash)) return live;
            const src = byHash.get(raw.plaintextHash);
            const next = { ...raw };
            if (typeof src.boundNodeId === 'string' && src.boundNodeId.length > 0) next.boundNodeId = src.boundNodeId;
            else delete next.boundNodeId;
            if (Number.isFinite(src.expiresAt)) next.expiresAt = src.expiresAt;
            else delete next.expiresAt;
            merged.push(next);
            byHash.delete(raw.plaintextHash);
        }
        if (byHash.size !== 0) return live;
        return merged;
    }

    _writeConfirmed(expectRows, prevBytes, hadFile) {
        if (!this.filePath) return false;
        const doc = { version: 1, records: this._bodyRecords() };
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
            const raw = this._readConfirmedFile();
            const parsed = JSON.parse(raw);
            const list = parsed && Array.isArray(parsed.records) ? parsed.records : [];
            for (const expect of expectRows) {
                const row = list.find((r) => r && r.id === expect.id);
                if (!row || row.boundNodeId !== expect.boundNodeId) {
                    this._restorePrevious(prevBytes, hadFile);
                    this._persistFailed = true;
                    return false;
                }
                if (Object.prototype.hasOwnProperty.call(expect, 'expiresAt') && row.expiresAt !== expect.expiresAt) {
                    this._restorePrevious(prevBytes, hadFile);
                    this._persistFailed = true;
                    return false;
                }
            }
            this._diskRecords = list.map((r) => ({ ...r }));
            this._persistFailed = false;
            return true;
        } catch (e) {
            if (fd != null) { try { fs.closeSync(fd); } catch (e2) { /* ignore */ } }
            try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
            this._restorePrevious(prevBytes, hadFile);
            console.error('[tokens] cannot confirm token file ' + this.filePath + ': ' + e.message);
            this._persistFailed = true;
            return false;
        }
    }

    _persistConfirmed(id, nodeId) {
        if (!this.filePath) return false;
        const snap = this._snapshotFile();
        if (snap.error) return false;
        return this._writeConfirmed([{ id, boundNodeId: nodeId }], snap.prevBytes, snap.hadFile);
    }

    count() {
        return this.records.size;
    }

    diskCount() {
        return Array.isArray(this._diskRecords) ? this._diskRecords.length : 0;
    }

    // Safe listing. No plaintext and no plaintextHash.
    inventory() {
        const out = [];
        for (const r of this.records.values()) {
            const bound = typeof r.boundNodeId === 'string' && r.boundNodeId.length > 0;
            out.push({
                id: r.id,
                role: r.role,
                bound,
                expiresAt: Number.isFinite(r.expiresAt) ? r.expiresAt : null,
                boundNodeId: bound ? r.boundNodeId : null,
            });
        }
        return out;
    }

    // Bind exactly three assistant rows, with expiry, or change nothing.
    // A failed read-back restores the previous file bytes and the caller
    // rolls memory back via the false return (this method rolls it back).
    bindAssistants(specs) {
        if (!Array.isArray(specs) || specs.length !== 3) return { ok: false, code: 'not-three' };
        const ids = specs.map((s) => s && s.id);
        if (ids.some((id) => typeof id !== 'string' || !ID_RE.test(id)) || new Set(ids).size !== 3) {
            return { ok: false, code: 'duplicate-id' };
        }
        const groups = [];
        for (const spec of specs) {
            if (!spec || typeof spec.nodeId !== 'string' || spec.nodeId.length === 0 || !Number.isFinite(spec.expiresAt)) {
                return { ok: false, code: 'bad-bind' };
            }
            const group = [];
            for (const r of this.records.values()) {
                if (r.id === spec.id) group.push(r);
            }
            if (group.length === 0) return { ok: false, code: 'NOT_FOUND' };
            if (group.some((r) => r.role === 'view')) return { ok: false, code: 'view-untouched' };
            if (group.some((r) => r.role !== 'assistant')) return { ok: false, code: 'role-forbidden' };
            if (group.some((r) => typeof r.boundNodeId === 'string' && r.boundNodeId.length > 0 && r.boundNodeId !== spec.nodeId)) {
                const other = group.find((r) => typeof r.boundNodeId === 'string' && r.boundNodeId.length > 0 && r.boundNodeId !== spec.nodeId);
                return { ok: false, code: 'already-bound-elsewhere', boundNodeId: other.boundNodeId };
            }
            groups.push(group.map((rec) => ({
                rec,
                boundNodeId: rec.boundNodeId,
                hadBound: Object.prototype.hasOwnProperty.call(rec, 'boundNodeId'),
                expiresAt: rec.expiresAt,
                hadExpiry: Object.prototype.hasOwnProperty.call(rec, 'expiresAt'),
            })));
        }
        if (!this.filePath) return { ok: false, code: 'persist-failed' };
        const snap = this._snapshotFile();
        if (snap.error) return { ok: false, code: 'persist-failed' };
        for (let i = 0; i < specs.length; i++) {
            for (const item of groups[i]) {
                item.rec.boundNodeId = specs[i].nodeId;
                item.rec.expiresAt = specs[i].expiresAt;
            }
        }
        const expectRows = specs.map((s) => ({ id: s.id, boundNodeId: s.nodeId, expiresAt: s.expiresAt }));
        if (!this._writeConfirmed(expectRows, snap.prevBytes, snap.hadFile)) {
            for (const group of groups) {
                for (const item of group) {
                    if (item.hadBound) item.rec.boundNodeId = item.boundNodeId;
                    else delete item.rec.boundNodeId;
                    if (item.hadExpiry) item.rec.expiresAt = item.expiresAt;
                    else delete item.rec.expiresAt;
                }
            }
            return { ok: false, code: 'persist-failed' };
        }
        return {
            ok: true,
            ids: specs.map((s) => s.id),
            expiresAt: specs[0].expiresAt,
            nodeId: specs[0].nodeId,
        };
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
