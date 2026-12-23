'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { Outbox } = require('../src/notify');
const { InputChannel } = require('../src/kvm');
const { Bridge } = require('../src/bridge');
const { createDirectLane, resumeLiveTransport, fpsForRtt } = require('../src/direct-lane');
const { observeFrame } = require('../src/stream-bridge');

const NODE = 'node//SPEEDNODE12345678';

function plant(bridge, send) {
    const input = new InputChannel(send, { throttleMs: 10, screenW: 1920, screenH: 1080 });
    const kvm = {
        screenW: 1920, screenH: 1080, closed: false, relay: { closed: false },
        input, inputLocked: false, sessionGeneration: 1, source: 'direct',
        snapshot() {
            return {
                jpeg: Buffer.from('jpeg'), hash: 'ab'.repeat(32), source: 'direct',
                frameComplete: true, frameFresh: true, stale: false, width: 1920, height: 1080,
                desktopHealth: 'HEALTHY', sessionGeneration: 1, reportedOk: true,
            };
        },
        screenState: () => 'desktop',
    };
    const now = Number(process.hrtime.bigint() / 1000000n);
    bridge.cfg.controlEnabled = true;
    bridge.session = {
        id: 'sess_speed', nodeId: NODE, tokenId: 'tok_speed', state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'HEALTHY', desktopHealth: 'HEALTHY',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null,
    };
    return kvm;
}

test('an ack appended during the poll wakes the waiter without waiting out the poll', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-speed-ack-'));
    const acks = path.join(dir, 'acks.jsonl');
    const outbox = new Outbox(path.join(dir, 'outbox.jsonl'), acks);
    const ev = outbox.write('session-request', { sessionId: 'sess-speed', nodeId: NODE });
    const t0 = performance.now();
    const pending = outbox.waitAck(ev.eventId, { timeoutMs: 4000, pollMs: 2000 });
    setTimeout(() => {
        fs.appendFileSync(acks, JSON.stringify({ eventId: ev.eventId, by: 'owner', at: new Date().toISOString(), atMs: Date.now() }) + '\n');
    }, 15);
    assert.equal(await pending, true);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, 'ack wait ' + ms);
});

test('a second click and a second key are not held for the old trial floor, and a failed send is not retried', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-speed-input-'));
    const bridge = new Bridge({
        tokensPath: path.join(dir, 'tokens.json'),
        auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox.jsonl'),
        acksPath: path.join(dir, 'acks.jsonl'),
        sockPath: path.join(dir, 'bridge.sock'),
        tcpPort: 0,
        whitelist: [NODE],
        coolingPath: path.join(dir, 'COOLING'),
        disabledPath: path.join(dir, 'DISABLED'),
        replayDir: path.join(dir, 'replay'),
        configPath: path.join(dir, 'bridge-config.json'),
    });
    const marks = [];
    const kvm = plant(bridge, () => {
        marks.push(performance.now());
        return { sendResult: 'SENT_ACCEPTED' };
    });
    const click = { kind: 'click', x: 4, y: 4, button: 'left', counter: 'mouse' };
    const first = await bridge._enqueueInput(bridge.session, [click], kvm);
    const t0 = performance.now();
    const second = await bridge._enqueueInput(bridge.session, [click], kvm);
    assert.equal(first.outcome, 'OK');
    assert.equal(second.outcome, 'OK');
    assert.ok(performance.now() - t0 < 80, 'second click ' + (performance.now() - t0));
    const at = marks.length;
    const keyed = await bridge._enqueueInput(bridge.session, [
        { kind: 'tap', vk: 65, counter: 'key' },
        { kind: 'tap', vk: 66, counter: 'key' },
    ], kvm);
    const got = marks.slice(at);
    assert.equal(keyed.outcome, 'OK');
    assert.ok(got.length >= 4);
    assert.ok(got[2] - got[1] < 15, 'key gap ' + (got[2] - got[1]));

    let calls = 0;
    const bad = plant(bridge, () => {
        calls += 1;
        return { sendResult: 'SEND_FAILED' };
    });
    const failed = await bridge._enqueueInput(bridge.session, [{ kind: 'tap', vk: 67, counter: 'key' }], bad);
    assert.equal(calls, 1);
    assert.equal(failed.outcome, 'UNKNOWN_OUTCOME');
});

test('the direct lane drops an old frame, runs input first, and refuses a screenshot', () => {
    const lane = createDirectLane();
    assert.equal(lane.pushFrame({ source: 'screenshot', seq: 1 }).code, 'SCREENSHOT_NOT_DIRECT');
    assert.equal(observeFrame(null, { source: 'screenshot', sha256: 'aa' }, 1, 1000).code, 'SCREENSHOT_NOT_DIRECT');
    lane.pushFrame({ seq: 1, sha256: 'one' });
    const second = lane.pushFrame({ seq: 2, sha256: 'two' });
    assert.equal(second.dropped, 1);
    const order = [];
    lane.pushInput(() => order.push('input'));
    const drained = lane.drain();
    assert.deepEqual(order, ['input']);
    assert.equal(drained.inputs.length, 1);
    assert.equal(drained.frame.seq, 2);
    assert.equal(fpsForRtt(20).fps, 30);
    assert.ok(fpsForRtt(400).fps < fpsForRtt(20).fps);
    const live = { state: 'live', nodeId: NODE };
    const reused = resumeLiveTransport({ session: live, event: 'network-recovery', userStopped: false, transportAlive: true });
    assert.equal(reused.handshake, false);
    assert.equal(reused.reused, true);
    assert.equal(reused.deviceId, NODE);
    const stopped = resumeLiveTransport({ session: live, event: 'user-disconnect', userStopped: true, transportAlive: true });
    assert.equal(stopped.action, 'stay-disconnected');
    assert.equal(stopped.autoReconnect, false);
    assert.equal(stopped.handshake, false);
    const dead = resumeLiveTransport({ session: live, event: 'network-recovery', userStopped: false, transportAlive: false });
    assert.equal(dead.handshake, true);
    assert.equal(dead.reused, false);
});
