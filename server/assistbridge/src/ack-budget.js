'use strict';

// Auto-confirm polling for a bridge session open.
// A lightweight poll is not an agent run. The daily agent cap must not
// skip it, or the open stays at "opening" with nobody to ACK.
// An agent turn that is over the cap is skipped and does not ACK.
// This module never reads a token, a mailbox, or a live host.

const LIGHTWEIGHT_ACK = 'lightweight-ack-poll';
const AGENT_TURN = 'agent-turn';

function decideAckPoll({ kind, agentRunsToday = 0, dailyLimit = 0 } = {}) {
    const runs = Number.isFinite(agentRunsToday) && agentRunsToday > 0 ? Math.floor(agentRunsToday) : 0;
    const limit = Number.isFinite(dailyLimit) && dailyLimit > 0 ? Math.floor(dailyLimit) : 0;
    if (kind === LIGHTWEIGHT_ACK) {
        return {
            allow: true,
            consumesAgentRun: false,
            agentRunsToday: runs,
            kind,
            reason: 'lightweight-poll-is-not-an-agent-run',
        };
    }
    if (kind !== AGENT_TURN) {
        return { allow: false, consumesAgentRun: false, agentRunsToday: runs, kind: kind || '', code: 'UNKNOWN_POLL_KIND' };
    }
    if (runs >= limit) {
        return {
            allow: false,
            consumesAgentRun: false,
            agentRunsToday: runs,
            kind,
            code: 'DAILY_RUN_LIMIT',
            reason: 'agent-run-skipped',
        };
    }
    return { allow: true, consumesAgentRun: true, agentRunsToday: runs + 1, kind, reason: 'agent-run-counted' };
}

// ACK pending session-request events only. Other event types stay pending.
// Returns stuckRisk=true only when this call itself refused to ACK.
function confirmSessionRequests(outbox, { kind, agentRunsToday = 0, dailyLimit = 0, by } = {}) {
    const decision = decideAckPoll({ kind, agentRunsToday, dailyLimit });
    if (!outbox || typeof outbox.pending !== 'function' || typeof outbox.ack !== 'function') {
        return { ...decision, allow: false, acked: [], stuckRisk: true, code: decision.code || 'NO_OUTBOX' };
    }
    if (!decision.allow) return { ...decision, acked: [], stuckRisk: true };
    const acked = [];
    for (const ev of outbox.pending()) {
        if (!ev || ev.type !== 'session-request' || typeof ev.eventId !== 'string') continue;
        const rec = outbox.ack(ev.eventId, by || kind);
        if (rec) acked.push(ev.eventId);
    }
    return { ...decision, acked, stuckRisk: false };
}

module.exports = { LIGHTWEIGHT_ACK, AGENT_TURN, decideAckPoll, confirmSessionRequests };
