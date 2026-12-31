'use strict';

// 2026-12-25 16:10 station-master addendum:
// server-side Pro isolation, bounded authority degradation and stream metrics.
// All transports here are local fakes. This is a local regression, not a real
// host / production acceptance.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { Bridge } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { KvmSession, InputChannel } = require('../src/kvm');
const { claimFromProState, mintTicket, verifyTicket, encodeFastAuthority, decideFastLane } = require('../src/fast-lane-gate');
const { authorityState, authorityAllows } = require('../src/ai-fast-routes');
const { issueEntitlement } = require('../../product-session/ai-guide.cjs');

const NODE = 'node//ISOLATIONPROA12345678';
const OTHER = 'node//ISOLATIONPROB12345678';
const SECRET = 'isolation-fixture-secret-not-production';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mono = () => Number(process.hrtime.bigint() / 1000000n);

function jpeg(w, h) {
    const sof = Buffer.alloc(19);
    sof.writeUInt16BE(0xffc0, 0); sof.writeUInt16BE(17, 2); sof[4] = 8;
    sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7); sof[9] = 3;
    return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])]);
}
function cmd3(body, x, y) {
    const frame = Buffer.alloc(8 + body.length);
    frame.writeUInt16BE(3, 0); frame.writeUInt16BE(frame.length, 2); frame.writeUInt16BE(x, 4); frame.writeUInt16BE(y, 6);
    body.copy(frame, 8);
    return frame;
}
function feed(kvm, width = 100, height = 100) { kvm._feedBinary(cmd3(jpeg(width, height), 0, 0)); }
function mockRes() {
    return {
        status: 0, headers: null, raw: null, body: null,
        writeHead(code, headers) { this.status = code; this.headers = headers || {}; },
        end(raw) {
            this.raw = raw;
            if (typeof raw === 'string') { try { this.body = JSON.parse(raw); } catch (e) { this.body = null; } }
        },
    };
}
function mockReq(method, url, headers, body) {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = Readable.from([Buffer.from(raw)]);
    req.method = method; req.url = url; req.headers = headers || {};
    return req;
}
function mockStream() {
    const res = new EventEmitter();
    res.status = 0; res.records = []; res.ended = false; res.destroyed = false; res.dropWrites = false;
    res.writeHead = (code, headers) => { res.status = code; res.headers = headers || {}; };
    res.write = (line) => { res.records.push(JSON.parse(line)); return !res.dropWrites; };
    res.end = () => { res.ended = true; };
    res.destroy = () => { res.destroyed = true; };
    return res;
}
function makeBridge(dir) {
    return new Bridge({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox.jsonl'), acksPath: path.join(dir, 'acks.jsonl'),
        sockPath: path.join(dir, 'bridge.sock'), tcpPort: 0,
        coolingPath: path.join(dir, 'COOLING'), disabledPath: path.join(dir, 'DISABLED'),
        replayDir: path.join(dir, 'replay'), configPath: path.join(dir, 'bridge-config.json'),
        entitlementSecret: SECRET,
    });
}
function addProIdentity(bridge, { account = 'acctA', device = 'devA', keyId = 'keyA', node = NODE } = {}) {
    const made = TokenStore.generate('assistant', { boundNodeId: node, expiresAt: Date.now() + 3600000 });
    bridge.tokens.add(made.record);
    const kvm = new KvmSession({ nodeid: node });
    kvm.screenW = 100; kvm.screenH = 100; kvm.setSessionGeneration(1);
    const now = mono();
    const sess = bridge.session = {
        id: account + '-session', nodeId: node, tokenId: made.record.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null, _timeline: { T01: now },
    };
    bridge.fastSendInput = async () => ({ transport: 'fixture' });
    bridge.hostReceiptFor = (op) => ({ status: 'executed', host: true, accepted: true, opId: op.opId });
    const ticket = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account, deviceId: device, keyId }), SECRET);
    bridge.fastAuthority = (wanted) => wanted.account === account && wanted.deviceId === device && wanted.keyId === keyId && wanted.nodeId === node && wanted.tokenId === made.record.id;
    return { token: made.plaintext, rec: made.record, ticket, kvm, sess, account, device, keyId, auth: { authorization: 'Bearer ' + made.plaintext, 'x-qfr-entitlement': ticket } };
}

test('ordinary members keep snapshot and basic input; local flags, headers or body claims never open fast', async () => {
    const now = Date.now();
    const ordinaryIssue = issueEntitlement({ account: 'ordinary', deviceId: 'dev', keyId: 'key', pro: { permanent: false, proUntil: null }, now, secret: SECRET });
    assert.equal(ordinaryIssue.fast, false);
    assert.equal(ordinaryIssue.ticket, null);
    const expiredIssue = issueEntitlement({ account: 'ordinary', deviceId: 'dev', keyId: 'key', pro: { permanent: false, proUntil: now - 1 }, now, secret: SECRET });
    assert.equal(expiredIssue.fast, false);
    assert.equal(expiredIssue.ticket, null);
    assert.equal(decideFastLane({ source: 'client', permanent: true }, now).allow, false, 'a local state cannot become a license claim');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fast-isolation-'));
    const bridge = makeBridge(dir);
    const a = addProIdentity(bridge);
    const auth = { authorization: 'Bearer ' + a.token };
    try {
        // First request installs the frame-plane hook; feed after that.
        const prime = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + a.sess.id + '/frame/latest', auth), prime);
        feed(a.kvm);
        const latest = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + a.sess.id + '/frame/latest', auth), latest);
        assert.equal(latest.status, 200);
        assert.equal(latest.body.video, false, 'ordinary frame stays a snapshot, not continuous video');
        const op = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + a.sess.id + '/ai/op', auth, { opId: 'ordinary-1', kind: 'click', x: 2, y: 2, space: 'screen' }), op);
        assert.equal(op.status, 200);
        assert.equal(op.body.ok, true);
        assert.equal(op.body.fast, false);
        assert.equal(op.body.mode, 'snapshot');
        assert.equal(op.body.hostReceipt, true);
        for (const headers of [auth, { ...auth, 'x-pro': '1', 'x-qfr-fast': 'pro' }]) {
            const denied = mockRes();
            await bridge._handle(mockReq('POST', '/session/' + a.sess.id + '/fast/open', headers, {
                proActive: true, fast: true, tier: 'pro', claim: claimFromProState({ permanent: true }, now, { account: 'acctA', deviceId: 'devA', keyId: 'keyA' }),
            }), denied);
            assert.equal(denied.status, 403);
            assert.equal(denied.body.code, 'FAST_LANE_PRO_REQUIRED');
            assert.equal(denied.body.fast, false);
            assert.equal(denied.body.fallback, 'snapshot');
        }
        assert.equal(bridge.session.fastOpened === true, false, 'no client body/header may open the fast lane');
        const opened = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + a.sess.id + '/fast/open', a.auth, { channel: 'video' }), opened);
        assert.equal(opened.status, 200);
        assert.equal(opened.body.fast, true);
    } finally {
        if (bridge.session && bridge.session.fastAuthorityTimer) clearInterval(bridge.session.fastAuthorityTimer);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('authority matrix: token/device/account mismatch, revocation, bad signature and expiry refuse; bounded source outage only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fast-matrix-'));
    const file = path.join(dir, 'authority');
    const now = Date.now();
    const make = (token = { boundNodeId: NODE, expiresAt: now + 60000 }) => ({
        cfg: { fastAuthorityFile: file, entitlementSecret: SECRET, fastAuthorityGraceMs: 10000 },
        tokens: { findById: () => token }, audit: { append() {} },
    });
    const sess = { id: 's', generation: 1, tokenId: 'tok', nodeId: NODE };
    const claim = { account: 'acct', deviceId: 'devhash', keyId: 'key1' };
    const binding = { ...claim, nodeId: NODE, tokenId: 'tok' };
    const write = (rows, at = now) => fs.writeFileSync(file, encodeFastAuthority(rows, SECRET, at));
    try {
        let bridge = make(); let s = { ...sess };
        write([binding]);
        assert.equal(authorityState(bridge, s, claim).state, 'allow');
        assert.equal(authorityAllows(bridge, s, claim), true);

        write([{ ...binding, keyId: 'reissued-key' }]);
        assert.equal(authorityState(bridge, s, claim).state, 'drift');
        assert.equal(authorityAllows(bridge, s, claim), true, 'same account+device+node+session token may rotate keyId');

        write([{ ...binding, tokenId: 'someone-else-token' }]);
        assert.equal(authorityState(bridge, s, claim).state, 'revoked');
        assert.equal(authorityAllows(bridge, s, claim), false, 'a different session token cannot borrow a Pro ticket');

        write([{ ...binding, account: 'other-account' }]);
        assert.equal(authorityAllows(bridge, s, claim), false, 'cross-account authority is rejected');
        write([{ ...binding, deviceId: 'other-device' }]);
        assert.equal(authorityAllows(bridge, s, claim), false, 'wrong device authority is rejected');
        write([{ ...binding, nodeId: OTHER }]);
        assert.equal(authorityAllows(bridge, s, claim), false, 'wrong bridge node is rejected');

        write([binding]);
        assert.equal(authorityAllows(bridge, s, claim), true);
        const good = fs.readFileSync(file, 'utf8');
        fs.writeFileSync(file, good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A'));
        assert.equal(authorityState(bridge, s, claim).state, 'revoked');
        assert.equal(authorityAllows(bridge, s, claim), false, 'bad signature is refused even without strict opt-in');

        write([]);
        assert.equal(authorityState(bridge, s, claim).state, 'revoked');
        assert.equal(authorityAllows(bridge, s, claim), false, 'fresh signed omission is a real revocation');

        write([binding]);
        assert.equal(authorityAllows(bridge, s, claim), true);
        fs.unlinkSync(file);
        assert.equal(authorityState(bridge, s, claim).state, 'unavailable');
        assert.equal(authorityAllows(bridge, s, claim), true, 'a previously good lane may survive a short publisher outage');
        s.fastAuthorityGoodMono -= 10001;
        assert.equal(authorityAllows(bridge, s, claim), false, 'the grace is bounded; missing authority never fails open forever');

        const fresh = { ...sess };
        write([binding], now - 5000);
        assert.equal(authorityState(bridge, fresh, claim).state, 'allow');
        assert.equal(authorityAllows(bridge, fresh, claim), true, 'matched recent signed-stale snapshot within grace is tolerated');
        write([binding], now - 20000);
        assert.equal(authorityAllows(bridge, { ...sess }, claim), true, 'age beyond the old grace is diagnostic for an exact signed binding');

        const wrongNode = make({ boundNodeId: OTHER, expiresAt: now + 60000 });
        write([binding]);
        assert.equal(authorityState(wrongNode, s, claim).state, 'revoked', 'token rebound to another node is rejected even for fresh authority');
        assert.equal(authorityState(bridge, s, { account: 'acct', deviceId: 'devhash' }).code, 'FAST_AUTHORITY_IDENTITY_MISSING');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }

    const base = claimFromProState({ permanent: true }, now, { account: 'acct', deviceId: 'devhash', keyId: 'key1' });
    assert.equal(verifyTicket(mintTicket(base, SECRET), SECRET, now).ok, true);
    assert.equal(verifyTicket(mintTicket({ ...base, revoked: true }, SECRET), SECRET, now).code, 'FAST_LANE_REVOKED');
    assert.equal(verifyTicket(mintTicket({ ...base, proUntil: now - 1, permanent: false }, SECRET), SECRET, now).ok, false);
    assert.equal(verifyTicket(mintTicket({ ...base, exp: now - 1 }, SECRET), SECRET, now).code, 'ENTITLEMENT_EXPIRED');
    const noExpiry = { ...base }; delete noExpiry.exp;
    assert.equal(verifyTicket(mintTicket(noExpiry, SECRET), SECRET, now).code, 'ENTITLEMENT_EXPIRED');
    assert.equal(verifyTicket(mintTicket({ ...base, exp: now + 600000 }, SECRET), SECRET, now).code, 'ENTITLEMENT_EXPIRED');
});

test('cross-account/device tickets are refused without kicking an active Pro lane; expiry of its own ticket stops and releases keys', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-cross-kick-'));
    const bridge = makeBridge(dir);
    const a = addProIdentity(bridge);
    const id = a.sess.id;
    try {
        const open = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/open', a.auth, { channel: 'video' }), open);
        assert.equal(open.status, 200);
        const stream = mockStream();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/stream', a.auth), stream);
        assert.equal(stream.status, 200);
        feed(a.kvm);
        const down = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/input', a.auth, { opId: 'own-key', kind: 'key-down', code: 'KeyA' }), down);
        assert.equal(down.status, 200);
        assert.equal(a.sess.fastSession.held.size(), 1);
        const foreign = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account: 'acctB', deviceId: 'devA', keyId: 'keyA' }), SECRET);
        const foreignRes = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/input', { ...a.auth, 'x-qfr-entitlement': foreign }, { opId: 'foreign', kind: 'click', x: 2, y: 2, space: 'screen' }), foreignRes);
        assert.equal(foreignRes.status, 403);
        assert.equal(a.sess.fastSession.held.size(), 1, 'a foreign ticket must not release the owner keys');
        assert.equal(a.sess.fastOpened, true);
        assert.equal(stream.ended, false, 'a foreign ticket must not kill the owner stream');
        feed(a.kvm);
        assert.ok(stream.records.some((x) => x.type === 'frame'));
        const wrongDevice = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account: 'acctA', deviceId: 'devB', keyId: 'keyA' }), SECRET);
        const wrongDeviceRes = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/open', { ...a.auth, 'x-qfr-entitlement': wrongDevice }, { channel: 'video' }), wrongDeviceRes);
        assert.equal(wrongDeviceRes.status, 403);
        assert.equal(a.sess.fastOpened, true, 'a wrong-device ticket must not kick the valid owner');
        const expiredOwn = mintTicket({ ...claimFromProState({ proUntil: Date.now() - 1 }, Date.now(), { account: 'acctA', deviceId: 'devA', keyId: 'keyA' }), exp: Date.now() + 1000 }, SECRET);
        const expiredRes = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/status', { ...a.auth, 'x-qfr-entitlement': expiredOwn }), expiredRes);
        assert.equal(expiredRes.status, 403);
        assert.equal(a.sess.fastSession.held.size(), 0, 'own expired ticket stops fast and releases held keys');
    } finally {
        if (bridge.session && bridge.session.fastAuthorityTimer) clearInterval(bridge.session.fastAuthorityTimer);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('local stream metrics: open, first frame, intervals/jitter, input echo, recovery, backpressure and explicit disconnect distinction', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fast-metrics-'));
    const bridge = makeBridge(dir);
    const a = addProIdentity(bridge);
    const id = a.sess.id;
    try {
        const open = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/open', a.auth, { channel: 'video' }), open);
        assert.equal(open.status, 200);
        const first = mockStream();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/stream', a.auth), first);
        assert.equal(first.status, 200);
        const {solidJpeg}=require('./helpers.cjs');let paint=0;
        const pictures=[solidJpeg(100,100,[20,60,100]),solidJpeg(100,100,[200,80,40])];
        const change=()=>a.kvm._feedBinary(cmd3(pictures[paint++%2],0,0));
        change(); await sleep(6); change(); await sleep(6);
        // Make one input cause an observable frame echo before its receipt returns.
        bridge.hostReceiptFor = (op) => { change(); return { status: 'executed', host: true, accepted: true, opId: op.opId }; };
        const input = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/input', a.auth, { opId: 'echo-1', kind: 'key-down', code: 'KeyB' }), input);
        assert.equal(input.status, 200);
        assert.equal(input.body.hostReceipt, true);
        const mid = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/metrics', a.auth), mid);
        assert.equal(mid.status, 200);
        assert.equal(mid.body.open.count, 1);
        assert.ok(mid.body.open.lastMs >= 0);
        assert.equal(mid.body.stream.active, true);
        assert.ok(mid.body.stream.firstFrameMs.samples >= 1);
        assert.ok(mid.body.stream.firstFrameMs.meanMs >= 0);
        assert.ok(mid.body.stream.frameCount >= 3);
        assert.ok(mid.body.stream.intervalMs.samples >= 1);
        assert.ok(mid.body.stream.intervalMs.p95Ms >= 0);
        assert.ok(mid.body.stream.intervalMs.jitterMs >= 0);
        assert.ok(mid.body.stream.encodeMs.samples >= 1 && mid.body.stream.encodeMs.meanMs >= 0);
        assert.ok(mid.body.stream.serverDeliveryMs.samples >= 1 && mid.body.stream.serverDeliveryMs.meanMs >= 0);
        assert.equal(mid.body.stream.unexpectedEnds, 0);
        assert.equal(mid.body.authority.drops, 0);
        assert.ok(mid.body.input.ops >= 1);
        assert.ok(mid.body.input.ok >= 1);
        assert.ok(mid.body.input.frameChanged >= 1, 'input receipt includes an observed frame echo');
        assert.ok(mid.body.input.receiptMs.samples >= 1);
        assert.ok(mid.body.gate.requests >= 4);
        assert.ok(mid.body.gate.ms.samples >= 4 && mid.body.gate.ms.meanMs >= 0);
        assert.ok(mid.body.open.lastPhases && mid.body.open.lastPhases.gateMs >= 0);
        assert.ok(mid.body.open.lastPhases.bodyMs >= 0 && mid.body.open.lastPhases.execMs >= 0 && mid.body.open.lastPhases.totalMs >= 0);
        assert.ok(mid.body.input.sendMs.samples >= 1 && mid.body.input.hostReceiptWaitMs.samples >= 1);
        assert.ok(mid.body.input.totalMs.samples >= 1);
        assert.ok(mid.body.input.lastPhases && mid.body.input.lastPhases.runMs >= 0);
        assert.ok(mid.body.input.lastPhases.totalMs >= mid.body.input.lastPhases.runMs);

        first.emit('close'); // app switch / network socket loss: resumable, not explicit disconnect
        assert.equal(a.sess.fastLaneResumable, true);
        assert.equal(a.sess.fastSession.held.size(), 0, 'network loss releases held keys');
        const second = mockStream();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/stream', a.auth), second);
        assert.equal(second.status, 200);
        assert.equal(a.sess.framePlane.latest().awaitingKeyframe, true);
        feed(a.kvm);
        assert.ok(second.records.some((x) => x.type === 'frame'));
        const afterResume = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/metrics', a.auth), afterResume);
        assert.ok(afterResume.body.stream.resumes >= 1);
        assert.ok(afterResume.body.stream.starts >= 2);
        assert.ok(afterResume.body.stream.ends.CLIENT_CLOSE >= 1);
        assert.ok(afterResume.body.recovery.count >= 1);
        assert.ok(afterResume.body.recovery.lastMs >= 0);
        assert.equal(afterResume.body.authority.drops, 0, 'network/app-switch loss is not an authority revocation false positive');
        console.log('FAST_ISOLATION_METRICS ' + JSON.stringify({ beforeAppSwitch: mid.body, afterAppSwitchResume: afterResume.body }));

        const batch = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/batch', a.auth, {
            timeoutMs: 500,
            actions: [
                { opId: 'batch-click', kind: 'click', x: 2, y: 2, space: 'screen' },
                { opId: 'batch-key-down', kind: 'key-down', code: 'KeyC' },
            ],
        }), batch);
        assert.equal(batch.status, 200, JSON.stringify(batch.body));
        assert.equal(batch.body.ok, true);
        assert.equal(batch.body.actions.length, 2);
        const batchMetrics = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/metrics', a.auth), batchMetrics);
        assert.equal(batchMetrics.body.batch.count, 1);
        assert.equal(batchMetrics.body.batch.ok, 1);
        assert.equal(batchMetrics.body.batch.actions, 2);
        assert.equal(batchMetrics.body.batch.lastCode, 'ok');
        assert.ok(batchMetrics.body.batch.runMs.samples >= 1 && batchMetrics.body.batch.runMs.meanMs >= 0);
        assert.ok(batchMetrics.body.batch.totalMs.samples >= 1 && batchMetrics.body.batch.lastPhases.totalMs >= batchMetrics.body.batch.lastPhases.runMs);
        assert.ok(batchMetrics.body.batch.lastPhases.bodyMs >= 0 && batchMetrics.body.batch.lastPhases.gateMs >= 0);
        console.log('FAST_BATCH_METRICS ' + JSON.stringify(batchMetrics.body.batch));

        second.dropWrites = true;
        change();
        change();
        const backpressureMetrics = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/metrics', a.auth), backpressureMetrics);
        assert.equal(backpressureMetrics.status, 200);
        assert.ok(backpressureMetrics.body.stream.droppedOldFrames >= 1, 'blocked client drops old tiles instead of queueing them');
        assert.equal(a.sess.fastStreamBlocked, true);
        assert.equal(backpressureMetrics.body.stream.backpressureResets, 0, 'reset only after the bounded backpressure timer');

        const close = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/close', a.auth, {}), close);
        assert.equal(close.status, 200);
        assert.equal(a.sess.fastOpened, false);
        assert.equal(a.sess.fastLaneResumable, false);
        const auto = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/stream', a.auth), auto);
        assert.equal(auto.status, 409);
        assert.equal(auto.body.code, 'FAST_CLOSED');
        await sleep(300);
        assert.equal(a.sess.fastOpened, false, 'explicit fast/close is never auto-revived');
        const closedMetrics = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + id + '/fast/metrics', a.auth), closedMetrics);
        assert.ok(closedMetrics.body.stream.ends.USER_DISCONNECT >= 1);
    } finally {
        if (bridge.session && bridge.session.fastAuthorityTimer) clearInterval(bridge.session.fastAuthorityTimer);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('text echo waiter is registered before enqueue so a fast renderer does not pay the 800ms fallback', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-text-timing-'));
    const bridge = makeBridge(dir);
    const a = addProIdentity(bridge);
    try {
        a.sess.transportHealth = 'HEALTHY';
        a.sess.desktopHealth = 'HEALTHY';
        a.kvm.inputLocked = false;
        a.kvm.screenState = () => 'desktop';
        a.kvm.snapshot = () => ({
            desktopHealth: 'HEALTHY', frameComplete: true, frameFresh: true, stale: false,
            width: 100, height: 100,
        });
        a.kvm.input = new InputChannel(() => ({ sendResult: 'SENT_ACCEPTED' }), {
            throttleMs: 0, screenW: 100, screenH: 100,
        });
        let resolveChange;
        a.kvm.waitChange = (_region, timeoutMs) => new Promise((resolve) => {
            resolveChange = resolve;
            const timer = setTimeout(() => resolve(null), timeoutMs);
            if (timer.unref) timer.unref();
        });
        // Simulate the real frame-change notification arriving while the
        // queued text is still being delivered (the common fast path).
        a.kvm.input.keyUnicodeChar = async () => {
            await sleep(4);
            if (resolveChange) resolveChange({ t: Date.now(), x: 1, y: 1 });
        };
        const text = 'hi';
        const hash = crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
        const started = mono();
        const textRes = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + a.sess.id + '/text', a.auth, { text, sha256: hash }), textRes);
        const elapsed = mono() - started;
        assert.equal(textRes.status, 200, JSON.stringify(textRes.body));
        assert.equal(textRes.body.ok, true);
        assert.equal(textRes.body.changed, true);
        assert.equal(textRes.body.scalars, 2);
        assert.ok(elapsed < 300, 'echo registered during enqueue must not wait the full 800ms fallback: ' + elapsed);
        const metrics = mockRes();
        await bridge._handle(mockReq('GET', '/session/' + a.sess.id + '/fast/metrics', a.auth), metrics);
        assert.equal(metrics.status, 200);
        assert.equal(metrics.body.text.ops, 1);
        assert.equal(metrics.body.text.changed, 1);
        assert.equal(metrics.body.text.last.changed, true);
        assert.ok(metrics.body.text.last.totalMs < 300);
        assert.ok(metrics.body.text.last.echoWaitMs >= 0 && metrics.body.text.last.echoWaitMs < 300);
        assert.ok(metrics.body.text.totalMs.samples >= 1 && metrics.body.text.queueMs.samples >= 1);
        assert.ok(metrics.body.text.echoWaitMs.samples >= 1);
        console.log('FAST_TEXT_METRICS ' + JSON.stringify(metrics.body.text));
    } finally {
        if (bridge.session && bridge.session.fastAuthorityTimer) clearInterval(bridge.session.fastAuthorityTimer);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('two independent Pro accounts/devices stream concurrently without cross frames or cross tickets', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fast-two-'));
    const bridgeA = makeBridge(path.join(dir, 'a')); const bridgeB = makeBridge(path.join(dir, 'b'));
    const a = addProIdentity(bridgeA, { account: 'acctA', device: 'devA', keyId: 'keyA', node: NODE });
    const b = addProIdentity(bridgeB, { account: 'acctB', device: 'devB', keyId: 'keyB', node: OTHER });
    try {
        a.kvm.screenW = 100; a.kvm.screenH = 100;
        b.kvm.screenW = 200; b.kvm.screenH = 200;
        for (const [bridge, id, auth] of [[bridgeA, a.sess.id, a.auth], [bridgeB, b.sess.id, b.auth]]) {
            const opened = mockRes();
        await bridge._handle(mockReq('POST', '/session/' + id + '/fast/open', auth, { channel: 'video' }), opened);
            assert.equal(opened.status, 200);
        }
        const streamA = mockStream(); const streamB = mockStream();
        await bridgeA._handle(mockReq('GET', '/session/' + a.sess.id + '/fast/stream', a.auth), streamA);
        await bridgeB._handle(mockReq('GET', '/session/' + b.sess.id + '/fast/stream', b.auth), streamB);
        feed(a.kvm, 100, 100); feed(b.kvm, 200, 200);
        assert.equal(streamA.records.at(-1).frame.width, 100);
        assert.equal(streamB.records.at(-1).frame.width, 200);
        const cross = mockRes();
        await bridgeA._handle(mockReq('POST', '/session/' + a.sess.id + '/fast/input', { ...a.auth, 'x-qfr-entitlement': b.ticket }, { opId: 'cross', kind: 'click', x: 2, y: 2, space: 'screen' }), cross);
        assert.equal(cross.status, 403);
        assert.equal(streamA.ended, false);
        assert.equal(streamB.ended, false);
        feed(a.kvm, 100, 100); feed(b.kvm, 200, 200);
        assert.equal(streamA.records.at(-1).frame.width, 100);
        assert.equal(streamB.records.at(-1).frame.width, 200);
    } finally {
        for (const bridge of [bridgeA, bridgeB]) if (bridge.session && bridge.session.fastAuthorityTimer) clearInterval(bridge.session.fastAuthorityTimer);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
