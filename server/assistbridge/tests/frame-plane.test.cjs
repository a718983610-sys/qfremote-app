'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Bridge } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { buildAiGuide, toolsFor } = require('../../product-session/ai-guide.cjs');
const { KvmSession } = require('../src/kvm');
const { ordinarySnapshotDecision, mapPointer } = require('../src/frame-assembler');
const { createFramePlane } = require('../src/frame-plane');
const { createFastSession } = require('../src/fast-session');
const { decideFastLane, claimFromProState, mintTicket, verifyTicket } = require('../src/fast-lane-gate');

const NODE = 'node//TESTNODE12345678';
const OTHER = 'node//OTHERNODE12345678';
const SECRET = 'test-secret-not-production';

function jpeg(w, h, fill) {
    const sof = Buffer.alloc(19);
    sof[0] = 0xff; sof[1] = 0xc0;
    sof.writeUInt16BE(17, 2);
    sof[4] = 8;
    sof.writeUInt16BE(h, 5);
    sof.writeUInt16BE(w, 7);
    sof[9] = 3;
    sof[10] = 1; sof[11] = 0x11; sof[12] = 0;
    sof[13] = 2; sof[14] = 0x11; sof[15] = 0;
    sof[16] = 3; sof[17] = 0x11; sof[18] = 0;
    const pad = Buffer.alloc(fill || 0);
    for (let i = 0; i < pad.length; i++) pad[i] = (i * 17 + 3) & 0xff;
    return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9]), pad]);
}
function cmd3(body, x, y) {
    const size = 8 + body.length;
    const frame = Buffer.alloc(size);
    frame.writeUInt16BE(3, 0);
    frame.writeUInt16BE(size, 2);
    frame.writeUInt16BE(x, 4);
    frame.writeUInt16BE(y, 6);
    body.copy(frame, 8);
    return frame;
}
function hostOk(op) { return { host: true, accepted: true, opId: op.opId, status: 'executed' }; }

test('a 1920x32 or 1024x64 strip is not a full frame and does not replace a keyframe', () => {
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 1920; kvm.screenH = 1080;
    let full = 0;
    kvm.onFullFrame = () => { full += 1; };
    kvm._feedBinary(cmd3(jpeg(1920, 32), 0, 0));
    assert.equal(full, 0);
    assert.equal(kvm.snapshot().jpeg, null);
    assert.equal(kvm.lastRegion.strip, true);
    assert.equal(kvm.lastRegion.w, 1920);
    assert.equal(kvm.lastRegion.h, 32);
    const refused = ordinarySnapshotDecision(kvm.snapshot(), kvm);
    assert.equal(refused.action, 'refuse');
    assert.equal(refused.code, 'strip-not-full');
    assert.equal(refused.waited, false);
    assert.equal(refused.impersonatesFull, false);
    kvm._feedBinary(cmd3(jpeg(1024, 64), 0, 0));
    assert.equal(full, 0);
    assert.equal(kvm.lastRegion.h, 64);
    kvm._feedBinary(cmd3(jpeg(1920, 1080, 5000), 0, 0));
    assert.equal(full, 1);
    assert.ok(kvm.snapshot().jpeg);
    assert.equal(kvm.lastRegion, null);
    kvm._feedBinary(cmd3(jpeg(1920, 32), 0, 0));
    assert.equal(full, 1);
    assert.ok(kvm.snapshot().jpeg);
    assert.equal(ordinarySnapshotDecision(kvm.snapshot(), kvm).action, 'legacy');
});

test('rectangles compose by coordinate and a narrow strip never becomes the picture', () => {
    const plane = createFramePlane({ screenW: 1920, screenH: 1080 });
    const strip = plane.ingest({ jpeg: jpeg(1920, 32), x: 0, y: 0, sourceSeq: 1 });
    assert.equal(strip.ok, false);
    assert.equal(strip.code, 'STRIP_NOT_FULL');
    assert.equal(strip.impersonatesFull, false);
    assert.equal(strip.jpeg, undefined);
    assert.equal(plane.latest().ok, false);
    const small = createFramePlane({ screenW: 64, screenH: 64 });
    const top = small.ingest({ jpeg: jpeg(64, 32, 100), x: 0, y: 0, sourceSeq: 1 });
    assert.equal(top.ok, false);
    const both = small.ingest({ jpeg: jpeg(64, 32, 120), x: 0, y: 32, sourceSeq: 2 });
    assert.equal(both.ok, true);
    assert.equal(both.frame.kind, 'composite');
    assert.equal(both.frame.complete, true);
    assert.equal(both.frame.jpeg, null);
    assert.equal(typeof both.frame.rects[0].jpegBase64, 'string');
    assert.equal(both.frame.rects[0].jpegBase64.length > 0, true);
    assert.equal(both.frame.video, false);
    const key = small.ingest({ jpeg: jpeg(64, 64, 5000), x: 0, y: 0, sourceSeq: 4 });
    assert.equal(key.ok, true);
    assert.equal(key.frame.kind, 'keyframe');
    assert.equal(key.frame.gap, true);
    const stale = small.ingest({ jpeg: jpeg(64, 64, 5000), x: 0, y: 0, sourceSeq: 3 });
    assert.equal(stale.code, 'STALE_SEQ');
    assert.equal(small.latest().frame.seq, key.frame.seq);
    const asked = small.bySeq(key.frame.seq);
    assert.equal(asked.frame.current, true);
    small.requestKeyframe();
    assert.equal(small.latest().ok, false);
    assert.equal(small.latest().awaitingKeyframe, true);
    assert.equal(small.bySeq(key.frame.seq).frame.current, false);
    const region = small.region({ x: 0, y: 0, w: 10, h: 10 });
    assert.equal(region.ok, false);
    const resized = small.setScreen(80, 80);
    assert.equal(resized.code, 'RESOLUTION_CHANGED');
    assert.equal(small.latest().ok, false);
    const again = createFramePlane({ screenW: 32, screenH: 32 });
    const black = again.ingest({ jpeg: jpeg(32, 32), x: 0, y: 0, sourceSeq: 1 });
    assert.equal(black.frame.black, true);
    const recovered = again.ingest({ jpeg: jpeg(32, 32, 5000), x: 0, y: 0, sourceSeq: 2 });
    assert.equal(recovered.frame.black, false);
    assert.equal(again.adapt(20).fps >= 1, true);
    again.ingest({ jpeg: jpeg(32, 32, 5000), x: 0, y: 0, sourceSeq: 3 });
    again.ingest({ jpeg: jpeg(32, 32, 5000), x: 0, y: 0, sourceSeq: 4 });
    assert.equal(again.adapt(20).reason, 'static');
});

test('malformed JPEG invalidates the old image and returns FRAME_UNREADABLE', () => {
    const plane = createFramePlane({ screenW: 100, screenH: 100 });
    assert.equal(plane.ingest({ jpeg: jpeg(100, 100), x: 0, y: 0, sourceSeq: 1 }).ok, true);
    const bad = plane.ingest({ jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), x: 0, y: 0, sourceSeq: 2 });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'FRAME_UNREADABLE');
    assert.equal(plane.latest().ok, false, 'a corrupt frame must not leave stale pixels current');
});

test('pointer mapping respects client scale and a second display', () => {
    const scaled = mapPointer({ x: 50, y: 25, space: 'client', clientW: 100, clientH: 50, screenW: 200, screenH: 100 });
    assert.deepEqual({ x: scaled.x, y: scaled.y }, { x: 100, y: 50 });
    const next = mapPointer({ x: 10, y: 10, space: 'screen', screenW: 3840, screenH: 1080, display: { x: 1920, y: 0, w: 1920, h: 1080 } });
    assert.equal(next.x, 1930);
    assert.equal(next.y, 10);
    assert.equal(mapPointer({ x: 9999, y: 10, space: 'screen', screenW: 1920, screenH: 1080 }).code, 'pointer-outside');
});

test('ordinary control stays on the snapshot path and cannot open the fast lane', async () => {
    const now = 1_700_000_000_000;
    assert.equal(decideFastLane({ proActive: true, permanent: true, headers: { 'x-pro': '1' } }, now).code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal(decideFastLane({ source: 'license', proActive: true }, now).code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal(decideFastLane(claimFromProState({ proUntil: now - 1 }, now), now).code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal(decideFastLane(claimFromProState({ revoked: true, permanent: true }, now), now).code, 'FAST_LANE_REVOKED');
    assert.equal(verifyTicket('old-token', SECRET, now).code, 'FAST_LANE_PRO_REQUIRED');
    const plane = createFramePlane({ screenW: 32, screenH: 32 });
    plane.ingest({ jpeg: jpeg(32, 32, 5000), x: 0, y: 0, sourceSeq: 1 });
    const ordinary = createFastSession({
        tier: 'snapshot', claim: claimFromProState({}, now), now: () => now, deviceId: NODE, sessionId: 's',
        plane, hostReceipt: hostOk,
    });
    assert.equal(ordinary.open().fast, false);
    assert.equal(ordinary.open().code, 'SNAPSHOT_NOT_VIDEO');
    assert.equal(ordinary.subscribe(() => {}).code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal((await ordinary.batch([{ opId: 'a', kind: 'click' }])).code, 'FAST_LANE_PRO_REQUIRED');
    const op = await ordinary.runOp({ opId: 'op-1', kind: 'click', x: 1, y: 1, space: 'screen', screenW: 32, screenH: 32 });
    assert.equal(op.ok, true);
    assert.equal(op.hostReceipt, true);
    assert.equal(op.fast, false);
    assert.equal(op.frameChanged, false);
    const forged = await ordinary.runOp({ opId: 'op-2', kind: 'click' });
    assert.equal(forged.ok, true);
    assert.equal(forged.fast, false);
});

test('a tile without a readable SOF stays on the legacy full-frame path', () => {
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 1920; kvm.screenH = 1080;
    let full = 0;
    kvm.onFullFrame = () => { full += 1; };
    kvm._feedBinary(cmd3(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 0, 0));
    assert.equal(full, 1);
    assert.ok(kvm.snapshot().jpeg);
    assert.equal(ordinarySnapshotDecision(kvm.snapshot(), kvm).action, 'legacy');
    const unset = new KvmSession({ nodeid: NODE });
    let early = 0;
    unset.onFullFrame = () => { early += 1; };
    unset._feedBinary(cmd3(jpeg(1920, 32), 0, 0));
    assert.equal(early, 1);
    assert.equal(unset.screenW, 0);
});

test('a forged receipt is not success, and disconnect releases keys without replay', async () => {
    const now = 1_700_000_000_000;
    const plane = createFramePlane({ screenW: 32, screenH: 32 });
    plane.ingest({ jpeg: jpeg(32, 32, 5000), x: 0, y: 0, sourceSeq: 1 });
    const session = createFastSession({
        claim: claimFromProState({ proUntil: now + 10000 }, now), now: () => now, deviceId: NODE, sessionId: 's',
        plane, hostReceipt: (op) => ({ ok: true, opId: op.opId }),
    });
    assert.equal(session.open().fast, true);
    const fake = await session.runOp({ opId: 'k1', kind: 'key-down', code: 'KeyA' });
    assert.equal(fake.ok, false);
    assert.equal(fake.code, 'RECEIPT_NOT_HOST');
    assert.equal(session.held.size(), 0);
    const lifted = [];
    const honest = createFastSession({
        claim: claimFromProState({ proUntil: now + 10000 }, now), now: () => now, deviceId: NODE, sessionId: 's2',
        plane, hostReceipt: hostOk, sendInput: (sent) => { lifted.push(sent.kind + ':' + (sent.code || sent.opId)); },
    });
    honest.open();
    const down = await honest.runOp({ opId: 'k9', kind: 'key-down', code: 'KeyB' });
    assert.equal(down.ok, true);
    assert.equal(honest.held.size(), 1);
    const released = honest.disconnect();
    assert.deepEqual(released.releasedKeys, ['KeyB']);
    assert.equal(released.replayed, 0);
    assert.equal(lifted.includes('key-up:KeyB'), true);
});

test('pro fast lane gives a receipt, then expiry drops it and releases keys', async () => {
    const now = 1_700_000_000_000;
    let clock = now;
    const plane = createFramePlane({ screenW: 32, screenH: 32 });
    plane.ingest({ jpeg: jpeg(32, 32, 5000), x: 0, y: 0, sourceSeq: 1 });
    const session = createFastSession({
        claim: claimFromProState({ proUntil: now + 5000 }, now), now: () => clock, deviceId: NODE, sessionId: 's',
        plane, hostReceipt: hostOk, transport: 'frames',
    });
    assert.equal(session.open().code, 'pro');
    assert.equal(session.open().video, false);
    assert.equal(session.open().continuousFrames, true);
    const compat = createFastSession({
        claim: claimFromProState({ permanent: true }, now), now: () => clock, deviceId: NODE, sessionId: 's2',
        plane, hostReceipt: hostOk, transport: 'snapshot', tier: 'fast',
    });
    assert.equal(compat.open().code, 'SNAPSHOT_NOT_VIDEO');
    assert.equal(compat.open().video, false);
    const down = await session.runOp({ opId: 'k1', kind: 'key-down', code: 'KeyA' });
    assert.equal(down.ok, true);
    assert.equal(session.held.size(), 1);
    await session.userTakeover();
    const paused = await session.runOp({ opId: 'k2', kind: 'click', auto: true }, true);
    assert.equal(paused.code, 'USER_TAKEOVER');
    const expired = await session.runOp({ opId: 'k3', kind: 'click', expired: true });
    assert.equal(expired.code, 'EXPIRED_ACTION');
    assert.equal(expired.replayed, false);
    const gone = session.review(claimFromProState({ proUntil: now - 1 }, now));
    assert.equal(gone.fast, false);
    assert.equal(gone.fallback, 'snapshot');
    assert.deepEqual(gone.releasedKeys, []); // takeover already released KeyA
    assert.equal(session.held.size(), 0);
    const again = session.review(claimFromProState({ permanent: true }, now));
    assert.equal(again.fast, true);
    assert.equal(session.reconnect({ deviceId: OTHER, sessionId: 's' }).code, 'WRONG_DEVICE');
    session.disconnect();
    const stopped = session.reconnect({ deviceId: NODE, sessionId: 's' });
    assert.equal(stopped.code, 'USER_DISCONNECT');
    assert.equal(stopped.replayed, 0);
    const ticket = mintTicket(claimFromProState({ proUntil: now + 1000 }, now, { account: 'a', deviceId: 'd' }), SECRET);
    assert.equal(verifyTicket(ticket, SECRET, now).ok, true);
    assert.equal(verifyTicket(ticket.slice(0, -2) + 'aa', SECRET, now).ok, false);
    assert.equal(verifyTicket(ticket, SECRET, now + 120001).code, 'ENTITLEMENT_EXPIRED');
    clock = now;
});

test('guides follow the live entitlement and the two gate files stay identical', () => {
    const now = 1_700_000_000_000;
    const ordinary = buildAiGuide({ account: 'acct', deviceId: 'dev', pro: { proActive: true }, now, base: '/license/api' });
    assert.equal(ordinary.fast, false);
    assert.equal(ordinary.guide.includes('/fast/open'), false);
    assert.equal(ordinary.guide.includes('/fast/input'), false);
    assert.equal(ordinary.guide.includes('/fast/batch'), false);
    assert.equal(ordinary.guide.includes(SECRET), false);
    assert.equal(ordinary.guide.includes('普通快照'), true);
    const pro = buildAiGuide({ account: 'acct', deviceId: 'dev', pro: { permanent: true }, now, base: '/license/api' });
    assert.equal(pro.fast, true);
    assert.equal(pro.guide.includes('/fast/open'), true);
    assert.equal(pro.guide.includes('SNAPSHOT_NOT_VIDEO'), true);
    assert.equal(pro.guide.includes(SECRET), false);
    const ordinaryTools = toolsFor({ proActive: true, headers: { 'x-pro': '1' } }, now);
    assert.equal(ordinaryTools.fast, false);
    assert.equal(ordinaryTools.tools.some((tool) => tool.name === 'fast_open'), false);
    const proTools = toolsFor({ permanent: true }, now);
    assert.equal(proTools.fast, true);
    assert.equal(proTools.tools.some((tool) => tool.name === 'fast_open'), true);
    const a = fs.readFileSync(path.join(__dirname, '../src/fast-lane-gate.js'));
    const b = fs.readFileSync(path.join(__dirname, '../../product-session/fast-lane-gate.js'));
    assert.deepEqual(a, b);
});

function mockRes() {
    return {
        status: 0, headers: null, raw: null, body: null,
        writeHead(code, headers) { this.status = code; this.headers = headers || {}; },
        end(body) {
            this.raw = body;
            if (typeof body === 'string') {
                try { this.body = JSON.parse(body); } catch (e) { this.body = null; }
            }
        },
    };
}
function mockReq(method, url, headers, body) {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = Readable.from([Buffer.from(raw)]);
    req.method = method;
    req.url = url;
    req.headers = headers || {};
    return req;
}
function bootBridge() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fast-'));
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
        entitlementSecret: SECRET,
    });
    const issued = TokenStore.generate('assistant', { idPrefix: 'ai', boundNodeId: NODE, expiresAt: Date.now() + 3600000 });
    bridge.tokens.add(issued.record);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 1920;
    kvm.screenH = 1080;
    kvm.setSessionGeneration(1);
    const nowMono = Number(process.hrtime.bigint() / 1000000n);
    bridge.session = {
        id: 'sess_ai', nodeId: NODE, tokenId: issued.record.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: nowMono, lastEffectiveActivityMono: nowMono, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null,
    };
    bridge.fastAuthority = ({account,deviceId,nodeId}) => account === "acct" && deviceId === "devhash" && nodeId === NODE;
    bridge.hostReceiptFor = (op) => ({ host: true, accepted: true, opId: op.opId, status: 'executed' });
    bridge.lastSnapshotAt = Date.now();
    return { bridge, token: issued.plaintext, kvm };
}

test('ordinary routes refuse a strip immediately and cannot open the fast lane', async () => {
    const { bridge, token, kvm } = bootBridge();
    const auth = { authorization: 'Bearer ' + token };
    kvm._feedBinary(cmd3(jpeg(1920, 32), 0, 0));
    const t0 = performance.now();
    const strip = mockRes();
    await bridge._handle(mockReq('GET', '/session/sess_ai/snapshot', auth), strip);
    assert.ok(performance.now() - t0 < 200, 'strip wait ' + (performance.now() - t0));
    assert.equal(strip.status, 409);
    assert.equal(strip.body.error, 'strip-not-full');
    assert.equal(strip.body.waited, false);
    assert.equal(strip.body.impersonatesFull, false);
    assert.equal(strip.body.encodedWidth, 1920);
    assert.equal(strip.body.encodedHeight, 32);
    const op = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/ai/op', auth, {
        opId: 'c1', kind: 'click', x: 10, y: 10, space: 'screen',
    }), op);
    assert.equal(op.status, 200);
    assert.equal(op.body.ok, true);
    assert.equal(op.body.fast, false);
    assert.equal(op.body.video, false);
    assert.equal(op.body.mode, 'snapshot');
    assert.equal(op.body.hostReceipt, true);
    bridge.hostReceiptFor = () => ({ ok: true, host: true });
    const fake = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/ai/op', auth, { opId: 'c2', kind: 'click', x: 1, y: 1, space: 'screen' }), fake);
    assert.equal(fake.status, 409);
    assert.equal(fake.body.code, 'RECEIPT_NOT_HOST');
    assert.equal(fake.body.fast, false);
    const denied = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-pro': '1' }, { proActive: true }), denied);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal(denied.body.fallback, 'snapshot');
    assert.equal(denied.body.fast, false);
    bridge.cfg.entitlementSecret = 'too-short';
    const unavailable = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', auth, {}), unavailable);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.code, 'ENTITLEMENT_UNAVAILABLE');
    assert.equal(unavailable.body.fallback, 'snapshot');
});

test('a valid pro ticket opens the fast lane and expiry releases keys', async () => {
    const { bridge, token } = bootBridge();
    const auth = { authorization: 'Bearer ' + token };
    const now = Date.now();
    const ticket = mintTicket(claimFromProState({ proUntil: now + 60000 }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' }), SECRET);
    const opened = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': ticket }, { channel: 'video' }), opened);
    assert.equal(opened.status, 200);
    assert.equal(opened.body.fast, true);
    assert.equal(opened.body.video, false);
    assert.equal(opened.body.continuousFrames,true);
    assert.equal(opened.body.code, 'pro');
    const compat = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': ticket }, { transport: 'snapshot' }), compat);
    assert.equal(compat.body.code, 'SNAPSHOT_NOT_VIDEO');
    assert.equal(compat.body.video, false);
    assert.equal(compat.body.compatibility, true);
    assert.equal(compat.body.fast, true);
    const frames = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': ticket }, { transport: 'frames' }), frames);
    assert.equal(frames.body.code, 'pro');
    assert.equal(frames.body.video, false);
    assert.equal(frames.body.continuousFrames,true);
    const down = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/input', { ...auth, 'x-qfr-entitlement': ticket }, { opId: 'k1', kind: 'key-down', code: 'KeyA' }), down);
    assert.equal(down.status, 200);
    assert.equal(down.body.fast, true);
    assert.equal(down.body.hostReceipt, true);
    assert.equal(bridge.session.fastSession.held.size(), 1);
    const other = mintTicket(claimFromProState({ permanent: true }, now, { account: 'acct', deviceId: 'other-dev', keyId: 'key1' }), SECRET);
    const wrong = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/input', { ...auth, 'x-qfr-entitlement': other }, { opId: 'k2', kind: 'click', x: 1, y: 1, space: 'screen' }), wrong);
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.code, 'FAST_LANE_REVOKED');
    assert.equal(bridge.session.fastSession.held.size(), 1);
    const expired = mintTicket(claimFromProState({ proUntil: now - 1 }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' }), SECRET);
    const gone = mockRes();
    await bridge._handle(mockReq('GET', '/session/sess_ai/fast/status', { ...auth, 'x-qfr-entitlement': expired }), gone);
    assert.equal(gone.status, 403);
    assert.equal(gone.body.fallback, 'snapshot');
    assert.equal(gone.body.fast, false);
    assert.deepEqual(gone.body.releasedKeys, ['KeyA']);
    assert.equal(bridge.session.fastSession.held.size(), 0);
    const restored = mintTicket(claimFromProState({ permanent: true }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' }), SECRET);
    const again = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': restored }, { channel: 'video' }), again);
    assert.equal(again.status, 200);
    assert.equal(again.body.fast, true);
    assert.equal(again.body.code, 'pro');
});

test('fast lane timings are measured locally and do not invent a device speedup', async () => {
    const plane = createFramePlane({ screenW: 32, screenH: 32 });
    const samples = [];
    let failed = 0;
    for (let i = 0; i < 31; i++) {
        const t0 = performance.now();
        const view = plane.ingest({ jpeg: jpeg(32, 32, 5000), x: 0, y: 0, sourceSeq: i + 1 });
        const latest = plane.latest();
        samples.push(performance.now() - t0);
        if (!view.ok || !latest.ok || latest.frame.jpeg == null) failed += 1;
    }
    samples.sort((a, b) => a - b);
    const median = samples[15];
    const p95 = samples[29];
    assert.equal(failed, 0);
    assert.ok(median >= 0);
    const session = createFastSession({
        claim: claimFromProState({ permanent: true }, Date.now()), deviceId: NODE, sessionId: 's',
        plane, hostReceipt: hostOk,
    });
    session.open();
    const ops = [];
    for (let i = 0; i < 31; i++) {
        const t0 = performance.now();
        const op = await session.runOp({ opId: 'c' + i, kind: 'click', x: 1, y: 1, space: 'screen', screenW: 32, screenH: 32 });
        ops.push(performance.now() - t0);
        if (!op.ok || op.hostReceipt !== true) failed += 1;
    }
    ops.sort((a, b) => a - b);
    const batchTimes = [];
    for (let i = 0; i < 11; i++) {
        const actions = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ({ opId: 'b' + i + '-' + n, kind: 'click', x: 1, y: 1, space: 'screen', screenW: 32, screenH: 32 }));
        const t0 = performance.now();
        const result = await session.batch(actions);
        batchTimes.push(performance.now() - t0);
        if (!result.ok) failed += 1;
    }
    batchTimes.sort((a, b) => a - b);
    const recover = [];
    for (let i = 0; i < 31; i++) {
        const t0 = performance.now();
        const again = session.reconnect({ deviceId: NODE, sessionId: 's' });
        recover.push(performance.now() - t0);
        if (!again.ok || again.handshake !== false) failed += 1;
    }
    recover.sort((a, b) => a - b);
    assert.equal(failed, 0);
    console.log(JSON.stringify({
        latestCompleteMs: { median, p95, n: 31, fail: 0 },
        receiptMs: { median: ops[15], p95: ops[29], n: 31, fail: 0 },
        batch8Ms: { median: batchTimes[5], p95: batchTimes[10], n: 11, fail: 0 },
        recoverMs: { median: recover[15], p95: recover[29], n: 31, fail: 0 },
    }));
});

function cmd17(text) {
    const body = Buffer.from(String(text), 'utf8');
    const frame = Buffer.alloc(4 + body.length);
    frame.writeUInt16BE(17, 0);
    frame.writeUInt16BE(frame.length, 2);
    body.copy(frame, 4);
    return frame;
}

test('production host receipt is not a transport accept', async () => {
    const { bridge, token, kvm } = bootBridge();
    delete bridge.hostReceiptFor;
    bridge._hostReceiptDeadlineMs = 50;
    const auth = { authorization: 'Bearer ' + token };
    const t0 = performance.now();
    const ordinary = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/ai/op', auth, {
        opId: 'ord-1', kind: 'click', x: 10, y: 10, space: 'screen',
    }), ordinary);
    assert.ok(performance.now() - t0 < 80, 'ordinary receipt wait ' + (performance.now() - t0));
    assert.equal(ordinary.status, 409);
    assert.equal(ordinary.body.fast, false);
    assert.equal(ordinary.body.receiptStatus, 'rejected');
    assert.equal(ordinary.body.code, 'HOST_REJECTED');
    const now = Date.now();
    const ticket = mintTicket(claimFromProState({ permanent: true }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' }), SECRET);
    const opened = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': ticket }, { channel: 'video' }), opened);
    assert.equal(opened.status, 200);
    const t1 = performance.now();
    const blocked = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/input', { ...auth, 'x-qfr-entitlement': ticket }, {
        opId: 'fast-gate', kind: 'click', x: 1, y: 1, space: 'screen',
    }), blocked);
    assert.ok(performance.now() - t1 < 80, 'gate refuse waited ' + (performance.now() - t1));
    assert.equal(blocked.body.receiptStatus, 'rejected');
    assert.equal(blocked.body.code, 'HOST_REJECTED');
    assert.notEqual(blocked.body.receiptStatus, 'executed');
    assert.equal((await bridge.hostReceiptFor({ opId: 'wait-1', tier: 'fast' })).status, 'timeout');
    const forged = bridge.hostReceiptFor({ opId: 'forge-1', tier: 'fast' });
    assert.equal(bridge.noteHostReceipt({ ok: true }).code, 'RECEIPT_NOT_HOST');
    assert.equal(bridge.noteHostReceipt({ host: true }).code, 'RECEIPT_NOT_HOST');
    assert.equal(bridge.noteHostReceipt('SENT_ACCEPTED').code, 'RECEIPT_NOT_HOST');
    assert.equal(bridge.noteHostReceipt({ sendResult: 'SENT_ACCEPTED', opId: 'forge-1' }).code, 'RECEIPT_NOT_HOST');
    assert.equal(bridge.noteHostReceipt({ qfHostReceipt: true, opId: 'forge-1', status: 'executed', host: true, accepted: true }).code, 'NOT_SENT');
    assert.equal((await forged).status, 'timeout');
    bridge._inputGateCheck = () => ({ ok: true });
    kvm.input = { click: async () => { throw new Error('legacy click must not run'); } };
    kvm.requestHostOp = () => true;
    const pending = bridge.hostReceiptFor({ opId: 'sent-1', tier: 'fast' });
    const sent = await bridge.fastSendInput({ opId: 'sent-1', kind: 'click', x: 2, y: 3, tier: 'fast' });
    assert.equal(sent.transport, 'SENT_UNCONFIRMED');
    assert.equal(sent.status, 'SENT_UNCONFIRMED');
    const still = await Promise.race([
        pending.then(() => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('waiting'), 15)),
    ]);
    assert.equal(still, 'waiting');
    assert.equal(bridge.noteHostReceipt({ qfHostReceipt: true, opId: 'sent-1', status: 'executed', host: true, accepted: true }).ok, true);
    const executed = await pending;
    assert.equal(executed.status, 'executed');
    assert.equal(executed.host, true);
    assert.equal(executed.accepted, true);
    kvm.onAgentText = (text) => bridge.noteHostReceipt(text);
    bridge._markHostOpSent('cmd-1');
    const fromHost = bridge.hostReceiptFor({ opId: 'cmd-1', tier: 'fast' });
    kvm._feedBinary(cmd17(JSON.stringify({ qfHostReceipt: true, opId: 'cmd-1', status: 'executed', host: true, accepted: true })));
    assert.equal((await fromHost).status, 'executed');
    bridge._markHostOpSent('cmd-bad');
    const bad = bridge.hostReceiptFor({ opId: 'cmd-bad', tier: 'fast' });
    kvm._feedBinary(cmd17(JSON.stringify({ ok: true, host: true })));
    assert.equal((await bad).status, 'timeout');
    const script = ['executed', 'rejected', 'timeout', 'takeover', 'interrupted'];
    let cursor = 0;
    const session = createFastSession({
        claim: claimFromProState({ permanent: true }, Date.now()),
        deviceId: NODE, sessionId: 'receipt-batch', tier: 'fast',
        hostReceipt: (item) => bridge.hostReceiptFor({ ...item, tier: 'fast' }),
        sendInput: async (item) => {
            bridge._markHostOpSent(item.opId);
            const status = script[cursor++];
            if (status === 'timeout') return;
            bridge.noteHostReceipt({ qfHostReceipt: true, opId: item.opId, status, host: true, accepted: status === 'executed' });
        },
    });
    session.open();
    const seen = [];
    for (const status of script) {
        const result = await session.runOp({ opId: 'step-' + status, kind: 'click', x: 1, y: 1, space: 'screen', screenW: 32, screenH: 32 });
        seen.push(result.receiptStatus);
        assert.equal(result.ok, status === 'executed');
    }
    assert.deepEqual(seen, script);
    cursor = 0;
    script.length = 0;
    script.push('executed', 'rejected');
    const batched = await session.batch([
        { opId: 'b-ok', kind: 'click', x: 1, y: 1, space: 'screen', screenW: 32, screenH: 32 },
        { opId: 'b-no', kind: 'click', x: 1, y: 1, space: 'screen', screenW: 32, screenH: 32 },
    ]);
    assert.equal(batched.actions[0].receiptStatus, 'executed');
    assert.equal(batched.actions[1].receiptStatus, 'rejected');
    assert.equal(batched.actions[1].code, 'HOST_REJECTED');
    const interrupted = bridge.hostReceiptFor({ opId: 'close-1', tier: 'fast' });
    bridge.settleHostReceipts('interrupted');
    assert.equal((await interrupted).status, 'interrupted');
    const taken = bridge.hostReceiptFor({ opId: 'take-1', tier: 'fast' });
    bridge.settleHostReceipts('takeover');
    assert.equal((await taken).status, 'takeover');
});

test('fast stream subscribes to actual tile events, not a snapshot timer; denies ordinary and wrong device', async () => {
    const { EventEmitter } = require('node:events');
    const { bridge, token, kvm } = bootBridge();
    bridge.fastAuthority = ({account,deviceId,nodeId}) =>
        account === 'acct' && deviceId === 'devhash' && nodeId === NODE;
    const auth = {authorization:'Bearer '+token};
    const denied=mockRes();
    await bridge._handle(mockReq('GET','/session/sess_ai/fast/stream',auth),denied);
    assert.equal(denied.status,403);
    const now=Date.now();
    const ticket=mintTicket(claimFromProState({proUntil:now+60000},now,{account:'acct',deviceId:'devhash',keyId:'key1'}),SECRET);
    const wrong=mintTicket(claimFromProState({permanent:true},now,{account:'acct',deviceId:'other',keyId:'key1'}),SECRET);
    const wrongRes=mockRes();
    await bridge._handle(mockReq('POST','/session/sess_ai/fast/open',{...auth,'x-qfr-entitlement':wrong},{channel:'video'}),wrongRes);
    assert.equal(wrongRes.status,403);
    const headers={...auth,'x-qfr-entitlement':ticket};
    const open=mockRes();
    await bridge._handle(mockReq('POST','/session/sess_ai/fast/open',headers,{channel:'video'}),open);
    assert.equal(open.status,200);
    const req=mockReq('GET','/session/sess_ai/fast/stream',headers);
    const response=new EventEmitter();
    const records=[];
    response.writeHead=(code,h)=>{response.status=code;response.headers=h;};
    response.write=(line)=>{records.push(JSON.parse(line));return true;};
    response.end=()=>{response.ended=true;};
    await bridge._handle(req,response);
    assert.equal(response.status,200);
    kvm._feedBinary(cmd3(jpeg(1920,1080,5000),0,0));
    assert.equal(records.filter(r=>r.type==='frame').length,1);
    await new Promise((resolve)=>setTimeout(resolve,55));
    kvm._feedBinary(cmd3(jpeg(1920,32,100),0,0));
    assert.equal(records.filter(r=>r.type==='frame').length,2);
    assert.equal(records.at(-1).frame.rects.length,2);
    bridge.fastAuthority=()=>false;
    kvm._feedBinary(cmd3(jpeg(1920,32,101),0,0));
    assert.equal(response.ended,true);
    assert.equal(records.filter(r=>r.type==='frame').length,2);
    req.emit('close');
});

test('stream socket loss releases held keys; a still-valid pinned ticket auto-resumes on input; explicit close does not', async () => {
    const {EventEmitter}=require('node:events');
    const {bridge,token}=bootBridge();
    const now=Date.now();
    const ticket=mintTicket(claimFromProState({proUntil:now+60000},now,{account:'acct',deviceId:'devhash',keyId:'key1'}),SECRET);
    const headers={authorization:'Bearer '+token,'x-qfr-entitlement':ticket};
    const open=mockRes();
        await bridge._handle(mockReq('POST','/session/sess_ai/fast/open',headers,{channel:'video'}),open);
    const down=mockRes();
    await bridge._handle(mockReq('POST','/session/sess_ai/fast/input',headers,{opId:'key',kind:'key-down',code:65}),down);
    assert.equal(bridge.session.fastSession.held.size(),1);
    const response=new EventEmitter();
    response.writeHead=()=>{}; response.write=()=>true;response.end=()=>{};
    await bridge._handle(mockReq('GET','/session/sess_ai/fast/stream',headers),response);
    response.emit('close');
    assert.equal(bridge.session.fastSession.held.size(),0);
    const again=mockRes();
    await bridge._handle(mockReq('POST','/session/sess_ai/fast/input',headers,{opId:'new',kind:'click',x:2,y:2}),again);
    // 2026-12-26 field fix: transient stream loss is resumable for the same
    // pinned identity with a valid ticket, so the next input does not 409.
    assert.equal(again.status,200);
    assert.equal(again.body.hostReceipt,true);
    // Explicit close remains a hard stop: nothing auto-resumes after it.
    await bridge._handle(mockReq('POST','/session/sess_ai/fast/close',headers,{}),mockRes());
    const closed=mockRes();
    await bridge._handle(mockReq('POST','/session/sess_ai/fast/input',headers,{opId:'after-close',kind:'click',x:1,y:1}),closed);
    assert.equal(closed.body.code,'FAST_CLOSED');
});

test('real signed authority file binds API key and exact bridge token, then revoke stops lane', async () => {
    const {encodeFastAuthority}=require('../src/fast-lane-gate');
    const {bridge,token}=bootBridge();
    bridge.fastAuthority=undefined;
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-auth-fixture-'));
    bridge.cfg.fastAuthorityFile=path.join(dir,'authority');
    bridge.cfg.fastAuthorityStrict=true; // legacy strict exact-binding contract test
    const tokenId=bridge.session.tokenId;
    assert.equal(bridge.tokens.bindNode(tokenId,NODE).ok,true);
    const now=Date.now();
    const headers={authorization:'Bearer '+token,'x-qfr-entitlement':mintTicket(claimFromProState({permanent:true},now,{account:'acct',deviceId:'devhash',keyId:'key1'}),SECRET)};
    const binding={account:'acct',deviceId:'devhash',keyId:'key1',nodeId:NODE,tokenId};
    try {
        fs.writeFileSync(bridge.cfg.fastAuthorityFile,encodeFastAuthority([{...binding,keyId:'wrong'}],SECRET,Date.now()));
        const no=mockRes();await bridge._handle(mockReq('POST','/session/sess_ai/fast/open',headers,{channel:'video'}),no);assert.equal(no.status,403);
        fs.writeFileSync(bridge.cfg.fastAuthorityFile,encodeFastAuthority([binding],SECRET,Date.now()));
        const yes=mockRes();await bridge._handle(mockReq('POST','/session/sess_ai/fast/open',headers,{channel:'video'}),yes);assert.equal(yes.status,200);
        fs.writeFileSync(bridge.cfg.fastAuthorityFile,encodeFastAuthority([],SECRET,Date.now()));
        await new Promise(r=>setTimeout(r,300));
        assert.equal(bridge.session.fastOpened,false);
        const revoked=mockRes();await bridge._handle(mockReq('POST','/session/sess_ai/fast/open',headers,{channel:'video'}),revoked);assert.equal(revoked.status,403);
    } finally {
        if(bridge.session.fastAuthorityTimer)clearInterval(bridge.session.fastAuthorityTimer);
        fs.rmSync(dir,{recursive:true,force:true});
    }
});
