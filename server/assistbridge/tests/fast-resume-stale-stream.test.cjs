'use strict';
// Field symptom: after a stream ended (page reload / app switch) the next
// stream subscribed to the SAME fast session object but never received a
// frame — "residual/reused old session" black screen. The resumed lane must
// deliver a fresh complete frame, and a second end must not resurrect it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { Bridge } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { KvmSession } = require('../src/kvm');
const { claimFromProState, mintTicket } = require('../src/fast-lane-gate');

const NODE = 'node//TESTNODE12345678';
const SECRET = 'test-secret-not-production';
function jpeg(w, h) {
    const sof = Buffer.alloc(19);
    sof[0] = 0xff; sof[1] = 0xc0; sof.writeUInt16BE(17, 2); sof[4] = 8;
    sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7); sof[9] = 3;
    sof[10] = 1; sof[11] = 0x11; sof[12] = 0;
    sof[13] = 2; sof[14] = 0x11; sof[15] = 0;
    sof[16] = 3; sof[17] = 0x11; sof[18] = 0;
    return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9]), Buffer.alloc(400)]);
}
function cmd3(body, x, y) {
    const size = 8 + body.length, frame = Buffer.alloc(size);
    frame.writeUInt16BE(3, 0); frame.writeUInt16BE(size, 2);
    frame.writeUInt16BE(x, 4); frame.writeUInt16BE(y, 6); body.copy(frame, 8);
    return frame;
}
function mockRes() {
    return { status: 0, headers: null, raw: null, body: null,
        writeHead(c, h) { this.status = c; this.headers = h || {}; },
        end(raw) { this.raw = raw; } };
}
function mockReq(method, url, headers, body) {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = Readable.from([Buffer.from(raw)]);
    req.method = method; req.url = url; req.headers = headers || {};
    return req;
}
function streamRes() {
    const res = new EventEmitter();
    res.status = 0; res.records = []; res.destroyed = false;
    res.writeHead = (c) => { res.status = c; };
    res.write = (line) => { res.records.push(JSON.parse(line)); return true; };
    res.flushHeaders = () => {};
    res.end = () => { res.ended = true; };
    res.destroy = () => { res.destroyed = true; };
    return res;
}
function boot(ttlMs = 120000) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-resume-'));
    const bridge = new Bridge({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox'), acksPath: path.join(dir, 'acks'),
        sockPath: path.join(dir, 'sock'), tcpPort: 0, whitelist: [NODE],
        coolingPath: path.join(dir, 'cooling'), disabledPath: path.join(dir, 'disabled'),
        replayDir: path.join(dir, 'replay'), configPath: path.join(dir, 'cfg.json'),
        entitlementSecret: SECRET,
    });
    const issued = TokenStore.generate('assistant', { idPrefix: 'ai', boundNodeId: NODE, expiresAt: Date.now() + 3600000 });
    bridge.tokens.add(issued.record);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 1920; kvm.screenH = 1080; kvm.setSessionGeneration(1); kvm.initSent = true;
    bridge.session = {
        id: 'sess_ai', nodeId: NODE, tokenId: issued.record.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: Number(process.hrtime.bigint() / 1000000n),
        lastEffectiveActivityMono: Number(process.hrtime.bigint() / 1000000n),
        openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null,
    };
    bridge.fastAuthority = () => true;
    bridge.hostReceiptFor = (op) => ({ host: true, accepted: true, opId: op.opId, status: 'executed' });
    const now = Date.now();
    const ticket = mintTicket(claimFromProState({ permanent: true }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1', ttlMs }), SECRET);
    return { bridge, kvm, auth: { authorization: 'Bearer ' + issued.plaintext, 'x-qfr-entitlement': ticket } };
}

test('a stream re-subscribed after the old one ended still delivers a fresh complete frame', async () => {
    const { bridge, kvm, auth } = boot();
    const open = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', auth, { channel: 'video' }), open);
    assert.equal(open.status, 200);

    const first = streamRes();
    const firstReq = mockReq('GET', '/session/sess_ai/fast/stream', auth);
    await bridge._handle(firstReq, first);
    assert.equal(first.status, 200);
    kvm._feedBinary(cmd3(jpeg(1920, 1088), 0, 0));
    assert.equal(first.records.filter((r) => r.type === 'frame').length, 1);

    // The client vanishes (reload). The server must mark the lane resumable.
    firstReq.emit('close');
    assert.equal(bridge.session.fastStreamEnd, null, 'old stream must be released');
    assert.equal(bridge.session.fastLaneResumable, true);

    // A new stream (same pinned ticket) must get a fresh frame, not a dead
    // subscription to the disconnected session object.
    const second = streamRes();
    const secondReq = mockReq('GET', '/session/sess_ai/fast/stream', auth);
    await bridge._handle(secondReq, second);
    assert.equal(second.status, 200, 're-subscribe must be accepted');
    kvm._feedBinary(cmd3(jpeg(1920, 1088), 0, 0));
    const frames = second.records.filter((r) => r.type === 'frame');
    assert.equal(frames.length, 1, 'resumed stream must deliver the new frame');
    assert.equal(frames[0].frame.complete, true);
    assert.equal(frames[0].frame.current, true);
    secondReq.emit('close');

    // A third end must not leave a stale handler that revokes a later stream.
    assert.equal(bridge.session.fastStreamEnd, null);
});

test('a replaced stream cannot resurrect an ended one (no duplicate frames, no stale end)', async () => {
    const { bridge, kvm, auth } = boot();
    const open = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', auth, { channel: 'video' }), open);
    const a = streamRes();
    const aReq = mockReq('GET', '/session/sess_ai/fast/stream', auth);
    await bridge._handle(aReq, a);
    kvm._feedBinary(cmd3(jpeg(1920, 1088), 0, 0));
    const aCount = a.records.filter((r) => r.type === 'frame').length;
    // Start a second stream while the first still believes it is open: the
    // server replaces the stale one instead of answering STREAM_ALREADY_OPEN.
    const b = streamRes();
    const bReq = mockReq('GET', '/session/sess_ai/fast/stream', auth);
    await bridge._handle(bReq, b);
    assert.equal(b.status, 200, 'stale stream is replaced, not refused');
    assert.ok(a.ended === true || a.destroyed === true, 'replaced stream must be closed');
    kvm._feedBinary(cmd3(jpeg(1920, 1088), 0, 0));
    assert.equal(b.records.filter((r) => r.type === 'frame').length, 1, 'new stream gets exactly one frame');
    assert.equal(a.records.filter((r) => r.type === 'frame').length, aCount, 'old stream must not receive more frames');
    bReq.emit('close');
});

test('continuous sequential frames are paced at the configured maximum FPS', async () => {
    const { bridge, kvm, auth } = boot();
    bridge.cfg.fastStreamMaxFps = 20;
    const open = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', auth, { channel: 'video' }), open);
    const stream = streamRes();
    const req = mockReq('GET', '/session/sess_ai/fast/stream', auth);
    await bridge._handle(req, stream);
    kvm._feedBinary(cmd3(jpeg(1920, 1088), 0, 0));
    assert.equal(stream.records.filter((r) => r.type === 'frame').length, 1);
    const skipsBefore = bridge.session.fastMetrics.pacedSkips;
    // Deliberately burst consecutive seqs in one tick. Every one is a valid
    // newer complete keyframe; the old seq === sentSeq + 1 exemption let all
    // of these bypass fastStreamMaxFps (measured over 6000 fps).
    for (let i = 0; i < 199; i++) kvm._feedBinary(cmd3(jpeg(1920, 1088), 0, 0));
    const frames = stream.records.filter((r) => r.type === 'frame');
    assert.equal(frames.length, 1, 'burst frames inside one pacing window must be skipped, never queued');
    assert.equal(bridge.session.fastMetrics.pacedSkips - skipsBefore, 199);
    await new Promise((resolve) => setTimeout(resolve, 65));
    kvm._feedBinary(cmd3(jpeg(1920, 1088), 0, 0));
    assert.equal(stream.records.filter((r) => r.type === 'frame').length, 2, 'the newest frame is delivered after the pacing window');
    const metrics = mockRes();
    await bridge._handle(mockReq('GET', '/session/sess_ai/fast/metrics', auth), metrics);
    assert.equal(metrics.status, 200);
    const fps = JSON.parse(metrics.raw).stream.deliveredFps;
    assert.ok(fps > 0 && fps <= 20, 'reported FPS is actually bounded by the configured pace: ' + fps);
    req.emit('close');
    clearInterval(bridge.session.fastAuthorityTimer);
});

test('a stream with no first frame fails closed at the one-second deadline', async () => {
    const { bridge, auth } = boot();
    bridge._requestSharedRefresh = async () => ({ ok: false });
    const open = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', auth, { channel: 'video' }), open);
    // A late GET must not restart the clock: the target is one second from
    // /fast/open, otherwise a failed lane stays open longer than advertised.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const stream = streamRes();
    const req = mockReq('GET', '/session/sess_ai/fast/stream', auth);
    await bridge._handle(req, stream);
    const lateStartedAt = Date.now();
    while (!stream.ended && Date.now() - lateStartedAt < 1000) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(Date.now() - lateStartedAt < 800, 'deadline is anchored to /fast/open, not to the later stream GET');
    assert.equal(stream.ended, true);
    assert.equal(stream.records.at(-1).code, 'FIRST_FRAME_TIMEOUT');
    assert.equal(bridge.session.fastStreamEnd, null);
    assert.equal(bridge.session.fastMetrics.streamEnds.FIRST_FRAME_TIMEOUT, 1);
    assert.equal(bridge.session.fastLaneResumable, true);
    clearInterval(bridge.session.fastAuthorityTimer);
});
