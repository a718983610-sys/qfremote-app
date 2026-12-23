'use strict';
// notify.js — REAL production dependency of bridge.js (not a test stub).
//
// MG-09 rework, line B (dependency closure), ruling
// QFR-300-BATCH4-MG09-REWORK-20261207-001 §6. No usable production spec
// existed: the only prior copies are GAP-A harness stubs labelled
// "TEST STUB ONLY — NOT A DELIVERABLE" (in-memory only). This module is
// implemented from the bridge.js call sites (see REPORT.md call-site
// table) with real file-backed notify + ACK semantics:
//
//   - write(type, fields) appends the event durably to the outbox
//     JSONL file (0600) and returns the event ({eventId, ...}). If the
//     event cannot be persisted it throws — the caller must not proceed
//     as if the owner had been notified.
//   - ack(eventId, by) records an ACK durably in the acks JSONL file
//     and returns the ack record. An unknown eventId returns null
//     (bridge.js turns that into 404 'event-not-found'). ACKs are
//     idempotent: re-acking returns the original ack record.
//   - waitAck(eventId, {timeoutMs, pollMs}) returns true ONLY when a
//     matching ACK record exists (in memory, or re-read from the acks
//     file so ACKs recorded by another process/route are seen —
//     bridge.js records ACKs via /ack in the same process, and the
//     real deployment also reads acks.jsonl across restarts). It
//     returns false on timeout. It never reports success without an
//     ACK. There is no cancel interface (bridge.js records this as a
//     known gap; a late ACK never retroactively allows an open that
//     already timed out, enforced by bridge.js itself).
//   - pending() lists written-but-unacked events.
//   - On construction, existing outbox/acks files are loaded so a
//     restart resumes the pending list instead of forgetting it.
//   - Only Node built-ins (fs/path/crypto) are used. No network.
//   - No production keys, production config, or user data are read.
//     Only the two paths passed in by the caller are touched.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class Outbox {
    constructor(outboxPath, acksPath) {
        this.outboxPath = outboxPath || null;
        this.acksPath = acksPath || null;
        this.events = new Map(); // eventId -> event
        this.acked = new Map();  // eventId -> ack record
        this._acksReadOffset = 0;
        this._waiters = new Map(); // eventId -> Set<fn>
        this._ackWatch = null;
        if (this.outboxPath) this._loadOutbox();
        if (this.acksPath) this._loadAcks(true);
    }

    _ensureParent(p) {
        if (!p) return;
        try { fs.mkdirSync(path.dirname(p), { recursive: true }); } catch (e) { /* best effort */ }
    }

    _appendLine(file, obj) {
        this._ensureParent(file);
        fs.appendFileSync(file, JSON.stringify(obj) + '\n', { mode: 0o600 });
    }

    _loadOutbox() {
        let raw;
        try { raw = fs.readFileSync(this.outboxPath, 'utf8'); } catch (e) { return; } // missing: empty
        for (const l of raw.split('\n')) {
            if (!l) continue;
            try {
                const ev = JSON.parse(l);
                if (ev && typeof ev.eventId === 'string') this.events.set(ev.eventId, ev);
            } catch (e) { /* skip corrupt line */ }
        }
    }

    // (Re-)read the acks file. full=true reads from the start (used at
    // construction); otherwise reads only lines appended since the last
    // read, tracked by byte offset. Returns true if any new ack was seen.
    _loadAcks(full = false) {
        if (!this.acksPath) return false;
        let raw;
        try {
            const st = fs.statSync(this.acksPath);
            if (!full && st.size < this._acksReadOffset) this._acksReadOffset = 0; // truncated/rotated
            const fd = fs.openSync(this.acksPath, 'r');
            try {
                const len = st.size - this._acksReadOffset;
                if (len <= 0) return false;
                const buf = Buffer.alloc(len);
                fs.readSync(fd, buf, 0, len, this._acksReadOffset);
                raw = buf.toString('utf8');
                this._acksReadOffset = st.size;
            } finally { fs.closeSync(fd); }
        } catch (e) { return false; } // missing file: no acks yet
        let saw = false;
        for (const l of raw.split('\n')) {
            if (!l) continue;
            try {
                const ack = JSON.parse(l);
                if (ack && typeof ack.eventId === 'string' && !this.acked.has(ack.eventId)) {
                    this.acked.set(ack.eventId, ack);
                    saw = true;
                }
            } catch (e) { /* skip corrupt line */ }
        }
        return saw;
    }

    // Write a notification event durably. Returns the event. Throws if
    // the event cannot be persisted (fail-closed: never pretend the
    // owner was notified).
    write(type, fields) {
        const eventId = 'ev_' + crypto.randomBytes(8).toString('hex');
        const ev = { eventId, type: String(type), at: new Date().toISOString(), atMs: Date.now(), ...(fields || {}) };
        if (this.outboxPath) this._appendLine(this.outboxPath, ev); // throws on failure
        this.events.set(eventId, ev);
        return { ...ev };
    }

    // Record an ACK for a known event. Unknown eventId -> null. Already
    // acked -> the original ack record (idempotent). Persists the ack
    // before updating memory; a persistence failure throws (fail-closed).
    ack(eventId, by) {
        if (typeof eventId !== 'string' || !this.events.has(eventId)) return null;
        if (this.acked.has(eventId)) return { ...this.acked.get(eventId) };
        const ack = { eventId, by: by == null ? null : String(by), at: new Date().toISOString(), atMs: Date.now() };
        if (this.acksPath) this._appendLine(this.acksPath, ack); // throws on failure
        this.acked.set(eventId, ack);
        this._wake(eventId);
        return { ...ack };
    }

    _wake(eventId) {
        const set = this._waiters.get(eventId);
        if (!set) return;
        for (const fn of [...set]) fn();
    }

    _closeAckWatchIfIdle() {
        if (this._waiters.size === 0 && this._ackWatch) {
            try { this._ackWatch.close(); } catch (e) { /* ignore */ }
            this._ackWatch = null;
        }
    }

    _armAckWatch() {
        if (this._ackWatch || !this.acksPath) return;
        const dir = path.dirname(this.acksPath);
        const base = path.basename(this.acksPath);
        try {
            fs.mkdirSync(dir, { recursive: true });
            this._ackWatch = fs.watch(dir, (event, filename) => {
                if (filename && filename !== base) return;
                try { this._loadAcks(false); } catch (e) { /* the poll below still reads */ }
                for (const id of [...this._waiters.keys()]) {
                    if (this.acked.has(id)) this._wake(id);
                }
            });
        } catch (e) {
            this._ackWatch = null;
        }
    }

    _waitAckSignal(eventId, ms) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                const set = this._waiters.get(eventId);
                if (set) {
                    set.delete(finish);
                    if (set.size === 0) this._waiters.delete(eventId);
                }
                if (this._waiters.size === 0) this._closeAckWatchIfIdle();
                resolve();
            };
            const timer = setTimeout(finish, ms);
            let set = this._waiters.get(eventId);
            if (!set) {
                set = new Set();
                this._waiters.set(eventId, set);
            }
            set.add(finish);
            if (this.acked.has(eventId)) finish();
        });
    }

    // Wait until the event is ACKed or the timeout expires. Returns true
    // only on a real ACK record, false on timeout. Never fabricates
    // success. ack() wakes a same-process waiter. A directory watch wakes
    // a waiter when another process appends the acks file. The poll remains
    // the fallback if the watch misses. A late ACK never rewrites a wait
    // that already returned false.
    async waitAck(eventId, { timeoutMs = 75000, pollMs = 2000 } = {}) {
        const timeout = Math.max(0, Number(timeoutMs) || 0);
        const poll = Math.min(Math.max(10, Number(pollMs) || 2000), 60000);
        const deadline = Date.now() + timeout;
        this._armAckWatch();
        for (;;) {
            if (this.acked.has(eventId)) { this._closeAckWatchIfIdle(); return true; }
            this._loadAcks(false);
            if (this.acked.has(eventId)) { this._closeAckWatchIfIdle(); return true; }
            const remaining = deadline - Date.now();
            if (remaining <= 0) { this._closeAckWatchIfIdle(); return false; }
            await this._waitAckSignal(eventId, Math.min(poll, remaining));
        }
    }

    // Events written but not yet ACKed (copies, oldest first).
    pending() {
        const out = [];
        for (const [id, ev] of this.events) {
            if (!this.acked.has(id)) out.push({ ...ev });
        }
        return out;
    }
}

module.exports = { Outbox };
