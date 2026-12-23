'use strict';

// Local direct lane. Screenshot polling is not a picture.
// A live transport is reused and does not handshake again.
// An explicit disconnect does not reconnect.
// Input drains before a queued frame. An older frame is dropped
// when a newer one is already waiting. Nothing here dials Tokyo.

function resumeLiveTransport({ session, event, userStopped, transportAlive } = {}) {
    const deviceId = session && (typeof session.nodeId === 'string' && session.nodeId
        ? session.nodeId
        : (typeof session.deviceId === 'string' ? session.deviceId : '')) || '';
    if (userStopped === true || event === 'user-disconnect') {
        return { action: 'stay-disconnected', reused: false, handshake: false, autoReconnect: false, deviceId: '' };
    }
    const resume = event === 'network-recovery' || event === 'still-connected'
        || event === 'background' || event === 'app-switch' || event === 'idle';
    if (session && session.state === 'live' && transportAlive === true && resume) {
        return { action: 'reuse', reused: true, handshake: false, autoReconnect: true, deviceId };
    }
    return { action: 'full-open', reused: false, handshake: true, autoReconnect: event !== 'user-disconnect', deviceId };
}

function fpsForRtt(rttMs) {
    const rtt = Number(rttMs);
    if (!Number.isFinite(rtt) || rtt < 0) return { fps: 30, reason: 'unknown-rtt' };
    if (rtt < 40) return { fps: 30, reason: 'fast' };
    if (rtt < 80) return { fps: 20, reason: 'ok' };
    if (rtt < 150) return { fps: 12, reason: 'slow' };
    if (rtt < 300) return { fps: 8, reason: 'congested' };
    return { fps: 4, reason: 'very-congested' };
}

function createDirectLane() {
    let latest = null;
    let dropped = 0;
    const inputs = [];
    function pushFrame(frame) {
        if (!frame || frame.source === 'screenshot') {
            return { ok: false, code: 'SCREENSHOT_NOT_DIRECT', dropped };
        }
        if (latest) dropped += 1;
        latest = frame;
        return { ok: true, dropped };
    }
    function pushInput(job) {
        inputs.push(job);
        return { ok: true, queued: inputs.length };
    }
    function drain() {
        const ran = [];
        while (inputs.length) ran.push(inputs.shift()());
        const frame = latest;
        latest = null;
        return { inputs: ran, frame, dropped };
    }
    return {
        pushFrame,
        pushInput,
        drain,
        snapshot: () => ({ dropped, pendingFrame: latest !== null, pendingInput: inputs.length }),
    };
}

module.exports = { resumeLiveTransport, fpsForRtt, createDirectLane };
