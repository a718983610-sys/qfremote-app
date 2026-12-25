'use strict';

// Fair, in-memory queue for the bridge's single-session limit.
//
// It does not grant control: authentication, device binding, whitelist, owner
// ACK and all health gates still run for the waiter after it is promoted.
// It only answers "who should be told to retry first" after the current
// session actually closes. An active session can never be removed by this
// queue; only the owner token (or its own token) may close it.

function createSessionQueue({ ttlMs = 15000, maxWaiting = 64 } = {}) {
    let waiting = [];
    const grants = new Map(); // nodeId -> { tokenId, untilMono, ticket }
    let seq = 0;

    function prune(now) {
        waiting = waiting.filter((e) => now - e.atMono < ttlMs);
        for (const [nodeId, g] of grants) {
            if (now > g.untilMono) grants.delete(nodeId);
        }
    }

    function positionOf(nodeId, ticket) {
        const list = waiting.filter((e) => e.nodeId === nodeId);
        const idx = list.findIndex((e) => e.ticket === ticket);
        return idx < 0 ? 0 : idx + 1;
    }

    // Called when an open cannot proceed because a session exists, is
    // closing, or another waiter currently holds the release grant.
    function notice({ tokenId, nodeId, now }) {
        prune(now);
        if (typeof tokenId !== 'string' || typeof nodeId !== 'string' || !nodeId) {
            return { queued: false, reason: 'not-queueable' };
        }
        let entry = waiting.find((e) => e.nodeId === nodeId && e.tokenId === tokenId);
        if (!entry) {
            if (waiting.length >= maxWaiting) return { queued: false, reason: 'queue-full' };
            entry = { ticket: 'q_' + (++seq).toString(36) + '_' + Math.random().toString(36).slice(2, 8), tokenId, nodeId, atMono: now };
            waiting.push(entry);
        }
        const position = positionOf(nodeId, entry.ticket);
        return {
            queued: true,
            ticket: entry.ticket,
            nodeId,
            position,
            ahead: Math.max(0, position - 1),
            // A hint only. The caller must still wait for 409/session-exists
            // or the granted-open path; the grant is never a permission.
            retryAfterMs: 1000,
        };
    }

    // The current session closed. Promote the oldest waiter for that node
    // only. Promotion is a retry hint, not an authority to open.
    function release(nodeId, now) {
        prune(now);
        if (grants.has(nodeId)) return { granted: false, reason: 'grant-already-outstanding' };
        const idx = waiting.findIndex((e) => e.nodeId === nodeId);
        if (idx < 0) return { granted: false };
        const [head] = waiting.splice(idx, 1);
        const grant = { tokenId: head.tokenId, nodeId, ticket: head.ticket, untilMono: now + ttlMs, atMono: now };
        grants.set(nodeId, grant);
        return { granted: true, ...grant };
    }

    // Returns null when no other token is reserved for this node. The caller
    // whose token is granted is allowed to proceed (and consumes the grant
    // once it actually opens); any other token gets a 409 hint.
    function admit({ tokenId, nodeId, now }) {
        prune(now);
        const g = grants.get(nodeId);
        if (!g) return null;
        if (g.tokenId === tokenId) return { granted: true, own: true, ticket: g.ticket, retryAfterMs: 0 };
        return { granted: false, own: false, retryAfterMs: Math.max(1, g.untilMono - now), ticket: g.ticket };
    }

    function consume({ tokenId, nodeId }) {
        const g = grants.get(nodeId);
        if (g && g.tokenId === tokenId) { grants.delete(nodeId); return true; }
        return false;
    }

    // Called on a successful open: remove the caller's own waiting entry so
    // the next close does not grant a session that is already running.
    function served({ tokenId, nodeId }) {
        waiting = waiting.filter((e) => !(e.nodeId === nodeId && e.tokenId === tokenId));
        consume({ tokenId, nodeId });
    }

    function summary(now) {
        prune(now);
        return {
            waiting: waiting.length,
            granted: [...grants.values()].map((g) => ({ nodeId: g.nodeId, expiresInMs: Math.max(0, g.untilMono - now) })),
        };
    }

    return { notice, release, admit, consume, served, summary };
}

module.exports = { createSessionQueue };
