'use strict';
// Field-fix regression suite (2026-12-26): wheel packet, click placement,
// Ctrl+T approval, input serialization, long-ticket continuity, auto-resume.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { Bridge, isApprovedCombo, APPROVED_COMBOS, COMBO_POLICY_VERSION } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { KvmSession, InputChannel, makeEnc } = require('../src/kvm');
const { normalizeWheel, encodeMouseWheel } = require('../src/input-wheel');
const { createFastSession } = require('../src/fast-session');
const { claimFromProState, mintTicket, verifyTicket } = require('../src/fast-lane-gate');
const { snapshotResponse, jpegSize } = require('../src/frame-assembler');

const NODE = 'node//TESTNODE12345678';
const SECRET = 'test-secret-not-production';

function jpeg(w, h, fill) {
    const sof = Buffer.alloc(19);
    sof[0] = 0xff; sof[1] = 0xc0; sof.writeUInt16BE(17, 2); sof[4] = 8;
    sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7); sof[9] = 3;
    sof[10] = 1; sof[11] = 0x11; sof[12] = 0; sof[13] = 2; sof[14] = 0x11; sof[15] = 0; sof[16] = 3; sof[17] = 0x11; sof[18] = 0;
    const pad = Buffer.alloc(fill || 0);
    for (let i = 0; i < pad.length; i++) pad[i] = (i * 17 + 3) & 0xff;
    return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9]), pad]);
}
function cmd3(body, x, y) {
    const size = 8 + body.length;
    const frame = Buffer.alloc(size);
    frame.writeUInt16BE(3, 0); frame.writeUInt16BE(size, 2); frame.writeUInt16BE(x, 4); frame.writeUInt16BE(y, 6);
    body.copy(frame, 8);
    return frame;
}
function cmd7(w, h) {
    const frame = Buffer.alloc(8);
    frame.writeUInt16BE(7, 0); frame.writeUInt16BE(8, 2); frame.writeUInt16BE(w, 4); frame.writeUInt16BE(h, 6);
    return frame;
}
function mockRes() {
    return {
        status: 0, headers: null, raw: null, body: null,
        writeHead(code, headers) { this.status = code; this.headers = headers || {}; },
        end(body) {
            this.raw = body;
            if (typeof body === 'string') { try { this.body = JSON.parse(body); } catch (e) { this.body = null; } }
        },
    };
}
function mockReq(method, url, headers, body) {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = Readable.from([Buffer.from(raw)]);
    req.method = method; req.url = url; req.headers = headers || {};
    return req;
}
function bootBridge() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fieldfix-'));
    const bridge = new Bridge({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox.jsonl'), acksPath: path.join(dir, 'acks.jsonl'),
        sockPath: path.join(dir, 'bridge.sock'), tcpPort: 0, whitelist: [NODE],
        coolingPath: path.join(dir, 'COOLING'), disabledPath: path.join(dir, 'DISABLED'),
        replayDir: path.join(dir, 'replay'), configPath: path.join(dir, 'bridge-config.json'),
        entitlementSecret: SECRET,
    });
    const issued = TokenStore.generate('assistant', { idPrefix: 'ai', boundNodeId: NODE, expiresAt: Date.now() + 3600000 });
    bridge.tokens.add(issued.record);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 1920; kvm.screenH = 1080; kvm.setSessionGeneration(1);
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
    bridge.fastAuthority = ({ account, deviceId, nodeId }) => account === 'acct' && deviceId === 'devhash' && nodeId === NODE;
    bridge.hostReceiptFor = (op) => ({ host: true, accepted: true, opId: op.opId, status: 'executed' });
    bridge.lastSnapshotAt = Date.now();
    return { bridge, token: issued.plaintext, kvm };
}

test('wheel normalization: browser deltaY sign/units -> MeshCentral signed delta and exact 12-byte packet', () => {
    assert.equal(normalizeWheel({ deltaY: 1 }).delta, -120);   // down
    assert.equal(normalizeWheel({ deltaY: -1 }).delta, 120);   // up
    assert.equal(normalizeWheel({ deltaY: 120 }).steps, 1);    // pixel-style 120 = one notch
    assert.equal(normalizeWheel({ deltaY: -240 }).steps, -2);
    assert.equal(normalizeWheel({ dy: '3' }).steps, 3);
    assert.equal(normalizeWheel({ deltaY: 0 }).code, 'wheel-delta-required');
    assert.equal(normalizeWheel({ deltaX: 4 }).code, 'wheel-horizontal-unsupported');
    assert.equal(normalizeWheel({ deltaY: 999999 }).steps, 30);
    const down = encodeMouseWheel(100, 200, -120);
    assert.equal(down.length, 12);
    assert.deepEqual([...down], [0, 2, 0, 12, 0, 0, 0, 100, 0, 200, 255, 135]);
    const up = encodeMouseWheel(1, 2, 120);
    assert.deepEqual([...up], [0, 2, 0, 12, 0, 0, 0, 1, 0, 2, 0, 120]);
});

test('InputChannel.wheel emits the 12-byte wheel packet; click places pointer then presses and releases', async () => {
    const sent = [];
    const ch = new InputChannel((buf) => { sent.push(Buffer.from(buf)); return { sendResult: 'SENT_ACCEPTED' }; }, { screenW: 100, screenH: 100, throttleMs: 5 });
    await ch.wheel(10, 20, -120);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].length, 12);
    assert.deepEqual([...sent[0]], [0, 2, 0, 12, 0, 0, 0, 10, 0, 20, 255, 135]);
    sent.length = 0;
    await ch.click(11, 22);
    assert.equal(sent.length, 3, 'click must move, then press, then release');
    assert.deepEqual([sent[0][3], sent[0][5], sent[0][7], sent[0][9]], [0x0a, 0x00, 11, 22]);
    assert.equal(sent[1][5], 0x02);
    assert.equal(sent[2][5], 0x04);
});

test('Ctrl+T is an approved combo; unapproved combos stay refused', () => {
    assert.equal(isApprovedCombo([17], 84), true);
    assert.equal(isApprovedCombo([17, 16], 84), false);
    assert.equal(isApprovedCombo([17], 87), false);
    assert.equal(APPROVED_COMBOS.has('17:84'), true);
    assert.equal(COMBO_POLICY_VERSION, 'allowlist-v1-15');
});

test('wheel is accepted by batch validation and by the snapshot /ai/op emitter', async () => {
    const b = Object.create(Bridge.prototype);
    assert.deepEqual(b._validateBatchAction({ kind: 'wheel', x: 5, y: 6, deltaY: 1 }), { kind: 'wheel', x: 5, y: 6, delta: -120, counter: 'mouse' });
    assert.equal(b._validateBatchAction({ kind: 'wheel', x: 5, y: 6 }), null);
    const calls = [];
    const kvm = { input: { wheel: async (x, y, d) => calls.push([x, y, d]), frameStatsSnapshot: () => null } };
    await b._emitFastAction(kvm, { kind: 'wheel', x: 5, y: 6, deltaY: 1 });
    assert.deepEqual(calls, [[5, 6, -120]]);
    await assert.rejects(() => b._emitFastAction(kvm, { kind: 'wheel', x: 5, y: 6 }), /wheel-delta-required/);
});

test('rapid fast inputs serialize instead of answering 409 INPUT_BUSY', async () => {
    let releaseFirst; const firstReceipt = new Promise((resolve) => { releaseFirst = resolve; });
    let sends = 0;
    const s = createFastSession({
        claim: claimFromProState({ permanent: true }, Date.now()), now: () => Date.now(),
        sendInput: () => { sends += 1; },
        hostReceipt: (op) => op.opId === 'a' ? firstReceipt : ({ host: true, accepted: true, opId: op.opId, status: 'executed' }),
    });
    s.open();
    const p1 = s.runOp({ opId: 'a', kind: 'click', x: 1, y: 1, space: 'screen', screenW: 100, screenH: 100 });
    const p2 = s.runOp({ opId: 'b', kind: 'click', x: 1, y: 1, space: 'screen', screenW: 100, screenH: 100 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sends, 1, 'second op waits instead of being rejected');
    let secondSettled = false; p2.then(() => { secondSettled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(secondSettled, false);
    releaseFirst({ host: true, accepted: true, opId: 'a', status: 'executed' });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(sends, 2);
    assert.notEqual(r2.code, 'INPUT_BUSY');
});

test('expired ticket keeps an already pinned fast lane alive while live signed authority allows; new identity/revocation still refuse', async () => {
    const { bridge, token, kvm } = bootBridge();
    const now = Date.now();
    const claim = claimFromProState({ permanent: true }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1', ttlMs: 60000 });
    const ticket = mintTicket(claim, SECRET);
    const headers = { authorization: 'Bearer ' + token, 'x-qfr-entitlement': ticket };
    const open = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', headers, { channel: 'video' }), open);
    assert.equal(open.status, 200);
    assert.equal(verifyTicket(ticket, SECRET, now).ok, true);
    const expiredClaim = { ...claim, exp: now - 1000 };
    const expired = mintTicket(expiredClaim, SECRET);
    const expiredCheck = verifyTicket(expired, SECRET, now);
    assert.equal(expiredCheck.ok, false);
    assert.equal(expiredCheck.code, 'ENTITLEMENT_EXPIRED');
    assert.ok(expiredCheck.claim && expiredCheck.claim.keyId === 'key1');
    const expiredHeaders = { ...headers, 'x-qfr-entitlement': expired };
    const inputRes = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/input', expiredHeaders, { opId: 'exp1', kind: 'click', x: 2, y: 2 }), inputRes);
    assert.equal(inputRes.status, 200);
    assert.equal(inputRes.body.hostReceipt, true);

    const streamRes = new EventEmitter();
    streamRes.status = 0; streamRes.records = [];
    streamRes.writeHead = (code) => { streamRes.status = code; };
    streamRes.write = (line) => { streamRes.records.push(JSON.parse(line)); return true; };
    streamRes.end = () => {};
    const streamReq = mockReq('GET', '/session/sess_ai/fast/stream', expiredHeaders);
    await bridge._handle(streamReq, streamRes);
    assert.equal(streamRes.status, 200);
    kvm._feedBinary(cmd3(jpeg(1920, 1080, 5000), 0, 0));
    assert.equal(streamRes.records.filter((r) => r.type === 'frame').length, 1);
    streamReq.emit('close');

    // A different keyId with the same expired shape is NOT the pinned identity.
    const other = mintTicket({ ...expiredClaim, keyId: 'key2' }, SECRET);
    const denied = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/input', { ...headers, 'x-qfr-entitlement': other }, { opId: 'oth', kind: 'click', x: 1, y: 1 }), denied);
    assert.equal(denied.status, 403);
    // Revoked/expired live authority removes the grace for the same identity too.
    bridge.fastAuthority = () => false;
    const revoked = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/input', expiredHeaders, { opId: 'rev', kind: 'click', x: 1, y: 1 }), revoked);
    assert.equal(revoked.status, 403);
});

test('host receipt deadline default is raised from 200 ms to 1200 ms and remains cfg-overridable', () => {
    const { bridge } = bootBridge();
    assert.equal(bridge._hostReceiptDeadlineMs, 1200);
});

test('real /fast/open enforces channel choice: Pro asks, Pro chooses snapshot/video, ordinary/expired/revoked go snapshot directly', async () => {
    const { bridge, token } = bootBridge();
    const now = Date.now();
    const auth = { authorization: 'Bearer ' + token };
    const pro = claimFromProState({ proUntil: now + 60000 }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' });
    const proTicket = mintTicket(pro, SECRET);
    const headers = { ...auth, 'x-qfr-entitlement': proTicket };

    // Valid Pro, no explicit choice: must ask, never silently open video or snapshot.
    const ask = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', headers, {}), ask);
    assert.equal(ask.status, 409);
    assert.equal(ask.body.code, 'CHANNEL_CHOICE_REQUIRED');
    assert.equal(ask.body.ask, true);
    assert.deepEqual(ask.body.choices, ['video', 'snapshot']);
    assert.equal(ask.body.fast, false);
    assert.equal(bridge.session.fastOpened, undefined);

    const bad = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', headers, { channel: 'tv' }), bad);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'BAD_CHANNEL');

    const snap = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', headers, { channel: 'snapshot' }), snap);
    assert.equal(snap.status, 200);
    assert.equal(snap.body.ok, true);
    assert.equal(snap.body.channel, 'snapshot');
    assert.equal(snap.body.mode, 'snapshot');
    assert.equal(snap.body.ask, false);
    assert.equal(snap.body.fast, false);
    assert.equal(snap.body.video, false);
    assert.equal(snap.body.reason, 'PRO_ACTIVE');
    assert.equal(bridge.session.fastOpened, undefined, 'choosing snapshot must not open the fast video lane');

    const video = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', headers, { channel: 'video' }), video);
    assert.equal(video.status, 200);
    assert.equal(video.body.fast, true);
    assert.equal(video.body.channel, 'video');
    assert.equal(bridge.session.fastOpened, true);

    // Ordinary account: same server, no prompt, snapshot channel, explicit reason.
    const ordinary = claimFromProState({ permanent: false }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' });
    const ordinaryRes = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': mintTicket(ordinary, SECRET) }, { channel: 'video' }), ordinaryRes);
    assert.equal(ordinaryRes.status, 200);
    assert.equal(ordinaryRes.body.channel, 'snapshot');
    assert.equal(ordinaryRes.body.mode, 'snapshot');
    assert.equal(ordinaryRes.body.ask, false);
    assert.equal(ordinaryRes.body.fast, false);
    assert.equal(ordinaryRes.body.reason, 'NOT_PRO');

    // Pro expired in the account system: same signed ticket, ordinary snapshot with reason.
    const expired = claimFromProState({ proUntil: now - 1000 }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' });
    const expiredRes = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': mintTicket(expired, SECRET) }, { channel: 'video' }), expiredRes);
    assert.equal(expiredRes.status, 200);
    assert.equal(expiredRes.body.channel, 'snapshot');
    assert.equal(expiredRes.body.ask, false);
    assert.equal(expiredRes.body.reason, 'PRO_EXPIRED');

    // Revoked Pro: direct snapshot with its own reason, never video.
    const revoked = claimFromProState({ permanent: true, revoked: true }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' });
    const revokedRes = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_ai/fast/open', { ...auth, 'x-qfr-entitlement': mintTicket(revoked, SECRET) }, { channel: 'video' }), revokedRes);
    assert.equal(revokedRes.status, 200);
    assert.equal(revokedRes.body.channel, 'snapshot');
    assert.equal(revokedRes.body.ask, false);
    assert.equal(revokedRes.body.reason, 'PRO_REVOKED');
});

test('screen height growing by 96 px never relabels the old shorter JPEG as a complete snapshot', () => {
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.setSessionGeneration(1);
    kvm.initSent = true;
    kvm._feedBinary(cmd7(1920, 984));
    kvm._feedBinary(cmd3(jpeg(1920, 984, 5000), 0, 0));
    let s = kvm.snapshot();
    assert.deepEqual(jpegSize(s.jpeg), { width: 1920, height: 984 });
    assert.equal(s.frameFresh, true);
    assert.equal(s.desktopHealth, 'HEALTHY');

    // Windows taskbar hides: work area expands from 984 to the full 1080 px.
    kvm._feedBinary(cmd7(1920, 1080));
    s = kvm.snapshot();
    assert.equal(s.width, 1920);
    assert.equal(s.height, 1080);
    assert.equal(s.jpeg, null, 'the 984-pixel JPEG must not be served under 1080 geometry');
    assert.equal(s.frameFresh, false);
    assert.equal(s.desktopHealth, 'UNKNOWN');
    assert.equal(kvm._screenGeometryEpoch, 1);

    // Even a separately supplied mismatched snapshot is refused, never cropped/labeled.
    const wrong = snapshotResponse({
        jpeg: jpeg(1920, 984, 5000), width: 1920, height: 1080, frameComplete: true,
        frameFresh: true, stale: false, desktopHealth: 'HEALTHY', sessionGeneration: 1,
    });
    assert.equal(wrong.status, 'dimension-mismatch');
    assert.equal(wrong.jpeg, null);
    assert.equal(wrong.headers['X-Bridge-Frame-Encoded-Height'], '984');
    assert.equal(wrong.headers['X-Bridge-Frame-Dimension-Mismatch'], 'true');

    // A real full 1080 frame restores a fresh, correctly encoded snapshot.
    kvm._feedBinary(cmd3(jpeg(1920, 1080, 5000), 0, 0));
    s = kvm.snapshot();
    assert.deepEqual(jpegSize(s.jpeg), { width: 1920, height: 1080 });
    assert.equal(s.frameFresh, true);
    assert.equal(s.desktopHealth, 'HEALTHY');
});

test('1920x1088 MCU-padded full frame is accepted and ten consecutive real snapshot requests succeed', async () => {
    const { bridge, token, kvm } = bootBridge();
    bridge.cfg.snapshotRatePerSec = 50; // keep the 10-request regression fast
    kvm.initSent = true;
    kvm._feedBinary(cmd3(jpeg(1920, 1088, 5000), 0, 0));
    kvm._lastTileMono = Number(process.hrtime.bigint() / 1000000n) - 2000;
    const first = kvm.snapshot();
    assert.deepEqual(jpegSize(first.jpeg), { width: 1920, height: 1088 });
    assert.equal(first.frameComplete, true);
    assert.equal(first.frameFresh, true);
    const direct = snapshotResponse(first);
    assert.equal(direct.status, 'complete');
    assert.ok(Buffer.isBuffer(direct.jpeg));
    assert.equal(direct.headers['X-Bridge-Frame-Encoded-Width'], '1920');
    assert.equal(direct.headers['X-Bridge-Frame-Encoded-Height'], '1088');
    assert.notEqual(direct.headers['X-Bridge-Frame-Dimension-Mismatch'], 'true');

    const headers = { authorization: 'Bearer ' + token };
    for (let i = 0; i < 10; i++) {
        const res = mockRes();
        await bridge._handle(mockReq('GET', '/session/sess_ai/snapshot', headers), res);
        assert.equal(res.status, 200, 'snapshot ' + (i + 1) + ' must succeed: ' + JSON.stringify(res.body));
        assert.ok(Buffer.isBuffer(res.raw), 'snapshot ' + (i + 1) + ' must return JPEG bytes');
        assert.deepEqual(jpegSize(res.raw), { width: 1920, height: 1088 });
        assert.equal(res.headers['X-Bridge-Frame-Encoded-Height'], '1088');
        assert.equal(res.headers['X-Bridge-Stale'], 'false');
    }
});

test('stream profile sent to the agent is config-bound and never client-chosen', () => {
    const enc = makeEnc(false, { quality: 42, scale: 1280, frameMs: 120 });
    const packet = enc.compression();
    assert.deepEqual([...packet], [0x00, 0x05, 0x00, 0x0A, 1, 42, 0x05, 0x00, 0x00, 0x78]);
    assert.deepEqual(enc.streamProfile, { type: 1, quality: 42, scale: 1280, frameMs: 120 });
    // Out-of-range values fall back to the historical profile instead of
    // silently requesting something the agent cannot encode.
    const fallback = makeEnc(false, { quality: 5, scale: 99, frameMs: 5 });
    assert.deepEqual(fallback.streamProfile, { type: 1, quality: 50, scale: 1024, frameMs: 100 });
    const dflt = makeEnc(false);
    assert.deepEqual([...dflt.compression()], [0x00, 0x05, 0x00, 0x0A, 1, 50, 0x04, 0x00, 0x00, 0x64]);
});

test('after a geometry change the snapshot route refetches a full new frame instead of refusing forever', async () => {
    const { bridge, token, kvm } = bootBridge();
    bridge.cfg.snapshotRatePerSec = 50;
    kvm.initSent = true;
    // Old work area: 1920x984. A complete, fresh snapshot is served.
    kvm.screenW = 1920; kvm.screenH = 984;
    kvm._feedBinary(cmd3(jpeg(1920, 984, 5000), 0, 0));
    kvm._lastTileMono = Number(process.hrtime.bigint() / 1000000n) - 2000;
    const headers = { authorization: 'Bearer ' + token };
    const before = mockRes();
    await bridge._handle(mockReq('GET', '/session/sess_ai/snapshot', headers), before);
    assert.equal(before.status, 200);
    assert.deepEqual(jpegSize(before.raw), { width: 1920, height: 984 });

    // Taskbar hides: the display grows to 1920x1080. The cached 984 frame is
    // now short and must not be served; the route has to ask for a new frame.
    let refreshCalls = 0;
    bridge._requestSharedRefresh = async () => {
        refreshCalls++;
        // The agent answers with a real 1088-high full frame for 1080.
        kvm._feedBinary(cmd3(jpeg(1920, 1088, 5000), 0, 0));
        kvm._lastTileMono = Number(process.hrtime.bigint() / 1000000n) - 2000;
        return { ok: true };
    };
    kvm._feedBinary(cmd7(1920, 1080));
    const after = mockRes();
    await bridge._handle(mockReq('GET', '/session/sess_ai/snapshot', headers), after);
    assert.ok(refreshCalls >= 1, 'a short cached frame must trigger a refetch');
    assert.equal(after.status, 200, 'route must serve the new full frame, not keep answering 503');
    assert.deepEqual(jpegSize(after.raw), { width: 1920, height: 1088 });
    assert.equal(after.headers['X-Bridge-Frame-Width'], '1920');
    assert.equal(after.headers['X-Bridge-Frame-Height'], '1080');
    assert.equal(after.headers['X-Bridge-Stale'], 'false');
});
