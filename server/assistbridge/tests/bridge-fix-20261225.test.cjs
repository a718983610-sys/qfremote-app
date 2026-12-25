'use strict';

// Regression coverage for the 2026-12-25 bridge-fix batch.
// All transports here are local fakes; nothing dials Tokyo or a real device.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { Bridge } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { KvmSession } = require('../src/kvm');
const { createFastSession, judgeReceipt } = require('../src/fast-session');
const { createSessionQueue } = require('../src/session-queue');
const { classifyOpenFailure, openingTimings } = require('../src/open-failure');
const { encodeFastAuthority, claimFromProState, mintTicket, verifyTicket } = require('../src/fast-lane-gate');
const { authorityAllows, authorityState } = require('../src/ai-fast-routes');
const { DEFAULTS } = require('../src/config');

const NODE = 'node//TESTNODE12345678';
const OTHER = 'node//OTHERNODE12345678';
const SECRET = 'fixture-secret-not-production';
const mono = () => Number(process.hrtime.bigint() / 1000000n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-bridge-fix-')); }
function mockRes() {
    return {
        status: 0, body: null, raw: null,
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
function makeBridge(dir, extra = {}) {
    return new Bridge({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox.jsonl'), acksPath: path.join(dir, 'acks.jsonl'),
        sockPath: path.join(dir, 'bridge.sock'), tcpPort: 0, whitelist: [NODE, OTHER],
        coolingPath: path.join(dir, 'COOLING'), disabledPath: path.join(dir, 'DISABLED'),
        replayDir: path.join(dir, 'replay'), configPath: path.join(dir, 'bridge-config.json'),
        secretStorePath: path.join(dir, 'secret.json'), entitlementSecret: SECRET,
        ...extra,
    });
}
function issue(bridge, role = 'assistant', node = NODE) {
    const made = TokenStore.generate(role, { boundNodeId: node, expiresAt: Date.now() + 3600000 });
    bridge.tokens.add(made.record);
    return { rec: made.record, token: made.plaintext };
}
function plantLive(bridge, rec, nodeId = NODE, kvmExtra = {}) {
    const kvm = Object.assign({
        screenW: 100, screenH: 100,
        close: async () => {},
        snapshot: () => ({ jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), hash: 'a'.repeat(64), frameComplete: true, frameFresh: true, stale: false, width: 100, height: 100, desktopHealth: 'HEALTHY', sessionGeneration: 1, consecutiveRefreshFailures: 0 }),
        screenState: () => 'desktop', healthSnapshot: () => ({ rttMisses: 0, ctrlConnected: true, relayConnected: true, rttDeathEnabled: false, inputPausedByHealth: false }),
        isTransportDestroyed: () => true,
    }, kvmExtra);
    const now = mono();
    bridge.session = {
        id: 'sess_fix_live', nodeId, tokenId: rec.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'HEALTHY', desktopHealth: 'HEALTHY',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null, _timeline: { T01: now },
    };
    return bridge.session;
}

test('opening failures are classified, bounded and leave no opening placeholder behind', async () => {
    assert.equal(classifyOpenFailure(new Error('RELAY_TIMEOUT: agent never paired (device offline?)'), 'connect').code, 'agent-not-paired');
    assert.equal(classifyOpenFailure(Object.assign(new Error('OPEN_TIMEOUT: x'), { code: 'OPEN_TIMEOUT' }), 'connect').code, 'open-timeout');
    assert.equal(classifyOpenFailure(new Error('NODE_NOT_VISIBLE: x'), 'connect').retryable, false);
    assert.deepEqual(openingTimings({ T01: 100, T02: 150, T15: 250, T16: 400 }, 500), {
        ackMs: 50, connectMs: 100, firstFrameMs: 150, totalMs: 400, stage: 'first-frame', terminal: null,
    });

    {
        const dir = tmpDir();
        fs.writeFileSync(path.join(dir, 'secret.json'), JSON.stringify({ user: 'fixture', pass: 'fixture-pass' }));
        const bridge = makeBridge(dir);
        const a = issue(bridge);
        bridge.outbox.waitAck = async () => true;
        bridge.kvmFactory = () => ({
            setSessionGeneration(n) { this.sessionGeneration = n; },
            connect: async () => { const e = new Error('RELAY_TIMEOUT: agent never paired (device offline?)'); throw e; },
            close: async () => {}, isTransportDestroyed: () => true,
        });
        const res = mockRes();
        await bridge._handle(mockReq('POST', '/session/open', { authorization: 'Bearer ' + a.token }, { nodeId: NODE }), res);
        assert.equal(res.status, 502);
        assert.equal(res.body.error, 'kvm-connect-failed'); // existing wire error is preserved
        assert.equal(res.body.reason, 'agent-not-paired');
        assert.equal(res.body.stage, 'connect');
        assert.equal(res.body.retryable, true);
        assert.ok(res.body.retryAfterMs > 0);
        assert.equal(bridge.session, null, 'failed opening must not leave an opening placeholder');
        const status = mockRes();
        bridge._routeStatus(mockReq('GET', '/status', { authorization: 'Bearer ' + a.token }), status);
        assert.equal(status.status, 200);
        assert.equal(status.body.state, 'idle');
        assert.equal(status.body.lastOpenFailure.stage, 'connect');
        assert.equal(status.body.lastOpenFailure.code, 'agent-not-paired');
        assert.equal(status.body.lastOpenFailure.retryable, true);
        const lines = fs.readdirSync(path.join(dir, 'audit')).map((f) => fs.readFileSync(path.join(dir, 'audit', f), 'utf8')).join('\n');
        assert.match(lines, /"type":"session-open-failed"/);
        assert.match(lines, /"reason":"agent-not-paired"/);
    }

    {
        const dir = tmpDir();
        fs.writeFileSync(path.join(dir, 'secret.json'), JSON.stringify({ user: 'fixture', pass: 'fixture-pass' }));
        const bridge = makeBridge(dir, { openHardTimeoutMs: 50 });
        const a = issue(bridge);
        bridge.outbox.waitAck = async () => true;
        bridge.kvmFactory = () => ({
            setSessionGeneration(n) { this.sessionGeneration = n; },
            connect: () => new Promise(() => {}), // ignores abort, like the T27b worst case
            close: async () => {}, isTransportDestroyed: () => true,
        });
        const res = mockRes();
        const started = Date.now();
        await bridge._handle(mockReq('POST', '/session/open', { authorization: 'Bearer ' + a.token }, { nodeId: NODE }), res);
        assert.equal(res.status, 504);
        assert.equal(res.body.error, 'open-timeout');
        assert.equal(res.body.reason, 'open-timeout');
        assert.equal(res.body.retryable, true);
        assert.ok(res.body.retryAfterMs > 0);
        assert.ok(Date.now() - started < 2000, 'deadline must settle quickly in this local timeout fixture');
        assert.equal(bridge.session, null);
        await sleep(30);
        assert.equal(bridge.session, null);
    }

    {
        const dir = tmpDir();
        const bridge = makeBridge(dir, { ackTimeoutMs: 20, requireOpenAck: true });
        const a = issue(bridge);
        bridge.outbox.waitAck = async () => false; // same outcome as ackTimeoutMs expiring
        bridge.kvmFactory = () => { throw new Error('must not connect before ACK'); };
        const res = mockRes();
        await bridge._handle(mockReq('POST', '/session/open', { authorization: 'Bearer ' + a.token }, { nodeId: NODE }), res);
        assert.equal(res.status, 503);
        assert.equal(res.body.error, 'notify-ack-required');
        assert.equal(res.body.stage, 'notify-ack');
        assert.equal(bridge.session, null);
        assert.equal(bridge._closeInFlight, null);
        assert.equal(bridge._lastOpenFailure.code, 'notify-ack-timeout');
        assert.equal(bridge._lastOpenFailure.stage, 'notify-ack');
        const status = mockRes();
        bridge._routeStatus(mockReq('GET', '/status', { authorization: 'Bearer ' + a.token }), status);
        assert.equal(status.body.state, 'idle');
    }
});

test('orphan cleanup is allowed only by its own token/owner or after a server-side expiry; active sessions cannot be taken over', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir);
    const a = issue(bridge);
    const b = issue(bridge);
    plantLive(bridge, a.rec);
    const id = bridge.session.id;
    const target = '/session/' + id + '/cleanup';

    const other = mockRes();
    await bridge._handle(mockReq('POST', target, { authorization: 'Bearer ' + b.token }, {}), other);
    assert.equal(other.status, 409);
    assert.equal(other.body.error, 'session-active');
    assert.ok(bridge.session, 'other assistant must not remove an active session');

    const closeOther = mockRes();
    await bridge._handle(mockReq('POST', '/session/' + id + '/close', { authorization: 'Bearer ' + b.token }, {}), closeOther);
    assert.equal(closeOther.status, 403);
    assert.equal(closeOther.body.error, 'session-owned-by-other-token');

    const killOther = mockRes();
    await bridge._handle(mockReq('POST', '/kill', { authorization: 'Bearer ' + b.token }, {}), killOther);
    assert.equal(killOther.status, 403, '/kill must not let another assistant evict a holder');
    assert.equal(killOther.body.error, 'session-owned-by-other-token');
    assert.ok(bridge.session);

    bridge.session.lastEffectiveActivityMono -= bridge.cfg.idleTimeoutMs + 1000;
    const reap = mockRes();
    await bridge._handle(mockReq('POST', target, { authorization: 'Bearer ' + b.token }, {}), reap);
    assert.equal(reap.status, 200);
    assert.equal(reap.body.reclaimed, true);
    assert.equal(reap.body.reason, 'orphan-cleanup');
    assert.equal(bridge.session, null);

    // RESTful stop for the owner token and the queue hint for the next waiter.
    plantLive(bridge, a.rec);
    const busy = mockRes();
    await bridge._handle(mockReq('POST', '/session/open', { authorization: 'Bearer ' + b.token }, { nodeId: NODE }), busy);
    assert.equal(busy.status, 409);
    assert.equal(busy.body.error, 'session-exists');
    assert.equal(busy.body.holder.state, 'live');
    assert.equal(busy.body.queue.queued, true);
    assert.equal(busy.body.queue.position, 1);
    const deleted = mockRes();
    await bridge._handle(mockReq('DELETE', '/session/' + id, { authorization: 'Bearer ' + a.token }), deleted);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.closed, true);
    assert.equal(bridge.session, null);
    const admitted = bridge._openQueue.admit({ tokenId: b.rec.id, nodeId: NODE, now: mono() });
    assert.equal(admitted.own, true, 'the waiter gets the first retry after cleanup settles');

    const queue = createSessionQueue({ ttlMs: 1000 });
    const q1 = queue.notice({ tokenId: 'a', nodeId: NODE, now: 1 });
    const q2 = queue.notice({ tokenId: 'b', nodeId: NODE, now: 1 });
    assert.equal(q1.position, 1); assert.equal(q2.position, 2); assert.equal(q2.ahead, 1);
    assert.equal(queue.release(NODE, 2).granted, true);
    assert.equal(queue.admit({ tokenId: 'b', nodeId: NODE, now: 3 }).own, false);
    assert.equal(queue.admit({ tokenId: 'a', nodeId: NODE, now: 3 }).own, true);
    queue.served({ tokenId: 'a', nodeId: NODE });
    assert.equal(queue.release(NODE, 4).granted, true);
    assert.equal(queue.admit({ tokenId: 'b', nodeId: NODE, now: 5 }).own, true);
});

test('a stale or unreadable signed authority snapshot gets a short grace, but a fresh omission or bad signature is a real revocation', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'authority');
    const bridge = { cfg: { fastAuthorityFile: file, entitlementSecret: SECRET, fastAuthorityGraceMs: 60, fastAuthorityStrict: true }, tokens: { findById: () => ({ boundNodeId: NODE, expiresAt: Date.now() + 60000 }) }, audit: { append() {} } };
    const sess = { id: 's', generation: 1, tokenId: 'tok', nodeId: NODE };
    const claim = { account: 'acct', deviceId: 'devhash', keyId: 'key1' };
    const binding = { ...claim, nodeId: NODE, tokenId: 'tok' };
    fs.writeFileSync(file, encodeFastAuthority([binding], SECRET, Date.now()));
    assert.equal(authorityState(bridge, sess, claim).state, 'allow');
    assert.equal(authorityAllows(bridge, sess, claim), true);

    fs.writeFileSync(file, encodeFastAuthority([binding], SECRET, Date.now() - 5000));
    assert.equal(authorityState(bridge, sess, claim).state, 'stale');
    assert.equal(authorityAllows(bridge, sess, claim), true, 'a late publisher must not immediately revoke an already-good lane');

    fs.writeFileSync(file, encodeFastAuthority([], SECRET, Date.now()));
    assert.equal(authorityState(bridge, sess, claim).state, 'revoked');
    assert.equal(authorityAllows(bridge, sess, claim), false, 'fresh signed omission is a real revocation with no grace');

    fs.writeFileSync(file, encodeFastAuthority([binding], SECRET, Date.now()));
    assert.equal(authorityAllows(bridge, sess, claim), true);
    const good = fs.readFileSync(file, 'utf8');
    const tampered = good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A');
    fs.writeFileSync(file, tampered);
    assert.equal(authorityState(bridge, sess, claim).state, 'revoked');
    assert.equal(authorityAllows(bridge, sess, claim), false, 'a bad signature is a real revocation');

    fs.writeFileSync(file, encodeFastAuthority([binding], SECRET, Date.now()));
    assert.equal(authorityAllows(bridge, sess, claim), true);
    fs.unlinkSync(file);
    assert.equal(authorityAllows(bridge, sess, claim), true, 'one transient missing read inside grace is tolerated');
    await sleep(80);
    assert.equal(authorityAllows(bridge, sess, claim), false, 'after the grace window it still fails closed');
});

test('receipt classification stays distinct: executed is the only success, timeouts are not host ACKs', async () => {
    assert.equal(judgeReceipt(null, 'op').code, 'RECEIPT_NOT_HOST');
    assert.deepEqual(
        ['timeout', 'rejected', 'takeover', 'interrupted'].map((s) => judgeReceipt({ status: s }, 'op').code),
        ['TIMEOUT', 'HOST_REJECTED', 'USER_TAKEOVER', 'USER_DISCONNECT']);
    const timeout = judgeReceipt({ status: 'timeout' }, 'op');
    assert.equal(timeout.ok, false);
    assert.equal(timeout.hostAck, false);
    assert.equal(timeout.transport, 'SENT_UNCONFIRMED');
    assert.equal(judgeReceipt({ status: 'executed', host: true, accepted: true, opId: 'wrong' }, 'op').ok, false);
    assert.equal(judgeReceipt({ status: 'executed', host: true, accepted: true, opId: 'op' }, 'op').ok, true);

    const now = Date.now();
    const fast = createFastSession({
        claim: claimFromProState({ permanent: true }, now), now: () => now,
        deviceId: NODE, sessionId: 'sess', tier: 'fast',
        sendInput: async () => {},
        hostReceipt: () => new Promise((resolve) => setTimeout(() => resolve({ status: 'timeout' }), 10)),
    });
    fast.open();
    const r = await fast.runOp({ opId: 'one', kind: 'click', x: 1, y: 1, space: 'screen', screenW: 100, screenH: 100 });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'TIMEOUT');
    assert.equal(r.receiptStatus, 'timeout');
    assert.equal(r.hostAck, false);
    assert.equal(r.effectVerified, false);
    assert.equal(r.transport, 'SENT_UNCONFIRMED');

    const k = new KvmSession({ nodeid: NODE });
    k.relay = { sendText: async () => ({ status: 'BACKPRESSURED' }) };
    assert.equal(await k.requestHostOp({ opId: 'x', kind: 'click' }), false);
    k.relay = { sendText: async () => ({ status: 'SENT_ACCEPTED' }) };
    assert.equal(await k.requestHostOp({ opId: 'x', kind: 'click' }), true);
});

test('a busy snapshot queue answers fast, and a wedged shared refresh has its own deadline', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, { refreshDeadlineMs: 40 });
    const a = issue(bridge);
    plantLive(bridge, a.rec);
    bridge._snapshotPending = 2;
    const busy = mockRes();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/snapshot', { authorization: 'Bearer ' + a.token }), busy);
    assert.equal(busy.status, 429);
    assert.equal(busy.body.error, 'snapshot-busy');
    assert.ok(busy.body.retryAfterMs > 0);
    bridge._snapshotPending = 0;

    const sess = plantLive(bridge, a.rec, NODE, { refresh: () => new Promise(() => {}) });
    const started = Date.now();
    const r = await bridge._requestSharedRefresh(sess, 'fixture-deadline');
    assert.equal(r.ok, false);
    assert.equal(r.cause, 'REFRESH_DEADLINE');
    assert.ok(Date.now() - started < 1000);
    assert.equal(sess._sharedRefresh, null, 'a deadline must release the shared slot');
});

test('fast stream resumes after an app-switch socket loss and requests a fresh keyframe', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir);
    const a = issue(bridge);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 100; kvm.screenH = 100; kvm.setSessionGeneration(1);
    const now = mono();
    bridge.session = {
        id: 'sess_fix_live', nodeId: NODE, tokenId: a.rec.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null, _timeline: { T01: now },
    };
    bridge.fastAuthority = ({ account, deviceId, nodeId }) => account === 'acct' && deviceId === 'devhash' && nodeId === NODE;
    const ticket = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account: 'acct', deviceId: 'devhash' }), SECRET);
    const headers = { authorization: 'Bearer ' + a.token, 'x-qfr-entitlement': ticket };
    const mockStream = () => {
        const r = new EventEmitter();
        r.status = 0; r.records = [];
        r.writeHead = (code, h) => { r.status = code; r.headers = h; };
        r.write = (line) => { r.records.push(JSON.parse(line)); return true; };
        r.end = () => {};
        return r;
    };
    const opened = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_fix_live/fast/open', headers, {}), opened);
    assert.equal(opened.status, 200);

    const first = mockStream();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), first);
    assert.equal(first.status, 200);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.equal(first.records.filter((x) => x.type === 'frame').length, 1);
    first.emit('close'); // app goes to background: socket closes, lane becomes resumable
    assert.equal(bridge.session.fastOpened, false);
    assert.equal(bridge.session.fastLaneResumable, true);

    const second = mockStream();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), second);
    assert.equal(second.status, 200, 'GET stream with the still-valid ticket resumes without a new authority grant');
    assert.equal(bridge.session.fastOpened, true);
    assert.equal(bridge.session.fastLaneResumable, false);
    const awaiting = bridge.session.framePlane.latest();
    assert.equal(awaiting.ok, false);
    assert.equal(awaiting.awaitingKeyframe, true, 'resume must invalidate the old recipe and ask for a keyframe');
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.ok(second.records.some((x) => x.type === 'frame'), 'a fresh keyframe repaints the returning client');
    second.emit('close');
});

test('2026-12-25 default-open: opening auto-ACKs, whitelist and recovery gates are opt-in, settings default usable', async () => {
    assert.equal(DEFAULTS.controlEnabled, true);
    assert.equal(DEFAULTS.textEnabled, true);
    assert.equal(DEFAULTS.requireOpenAck, false);
    assert.equal(DEFAULTS.enforceWhitelist, false);
    assert.equal(DEFAULTS.enforceRecoveryGate, false);
    assert.equal(DEFAULTS.fastAuthorityStrict, false);
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'secret.json'), JSON.stringify({ user: 'fixture', pass: 'fixture-pass' }));
    // The helper whitelist is [NODE, OTHER]; pass only [NODE] so OTHER is
    // outside it. Default-open must still allow the user's own bound device.
    const bridge = makeBridge(dir, { whitelist: [NODE] });
    const a = issue(bridge, 'assistant', OTHER);
    let waitAckCalls = 0;
    bridge.outbox.waitAck = async () => { waitAckCalls++; return false; };
    bridge.kvmFactory = () => {
        let bound = null;
        return {
            screenW: 100, screenH: 100, input: { beforeFlush: null },
            setSessionGeneration(n) { bound = n; this.sessionGeneration = n; },
            connect: async () => {},
            settleInitialFrame: async () => {},
            snapshot: () => ({ jpeg: null, hash: null, width: 100, height: 100, frameComplete: true, frameFresh: true, stale: false, sessionGeneration: bound, desktopHealth: 'HEALTHY', consecutiveRefreshFailures: 0 }),
            screenState: () => 'desktop',
            healthSnapshot: () => ({ rttMisses: 0, ctrlConnected: true, relayConnected: true, rttDeathEnabled: false, inputPausedByHealth: false, rttQualification: 'VERIFIED' }),
            close: async () => {}, isTransportDestroyed: () => true,
        };
    };
    const res = mockRes();
    const t0 = Date.now();
    await bridge._handle(mockReq('POST', '/session/open', { authorization: 'Bearer ' + a.token }, { nodeId: OTHER }), res);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(bridge.session.state, 'live');
    assert.ok(Date.now() - t0 < 1000, 'default open must not wait for manual ACK');
    assert.equal(waitAckCalls, 0, 'waitAck must not be awaited in default-open');
    assert.equal(bridge.outbox.pending().some((ev) => ev.type === 'session-request'), false, 'request notice was auto-ACKed');
    const auditText = fs.readdirSync(path.join(dir, 'audit')).map((f) => fs.readFileSync(path.join(dir, 'audit', f), 'utf8')).join('\n');
    assert.match(auditText, /session-request-auto-acked/);
    await bridge._closeSession('test-teardown', bridge.session);
});

test('2026-12-25 default-open authority is advisory for stale/unreadable/reissued keys, but a fresh omission is still revocation', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'authority');
    const bridge = { cfg: { fastAuthorityFile: file, entitlementSecret: SECRET }, tokens: { findById: () => ({ boundNodeId: NODE, expiresAt: Date.now() + 60000 }) }, audit: { append() {} } };
    const sess = { id: 's', generation: 1, tokenId: 'tok', nodeId: NODE };
    const claim = { account: 'acct', deviceId: 'devhash', keyId: 'key1' };
    const binding = { ...claim, nodeId: NODE, tokenId: 'tok' };

    fs.writeFileSync(file, encodeFastAuthority([{ ...binding, keyId: 'reissued-key' }], SECRET, Date.now()));
    assert.equal(authorityState(bridge, sess, claim).state, 'drift');
    assert.equal(authorityAllows(bridge, sess, claim), true, 'account+device+node ownership still matches after a key/token reissue');
    fs.writeFileSync(file, encodeFastAuthority([binding], SECRET, Date.now() - 5000));
    assert.equal(authorityState(bridge, sess, claim).state, 'stale');
    assert.equal(authorityAllows(bridge, sess, claim), true, 'stale authority is advisory by default');
    fs.unlinkSync(file);
    assert.equal(authorityState(bridge, sess, claim).state, 'unavailable');
    assert.equal(authorityAllows(bridge, sess, claim), true, 'missing authority file does not block a valid ticket');
    fs.writeFileSync(file, encodeFastAuthority([], SECRET, Date.now()));
    assert.equal(authorityState(bridge, sess, claim).state, 'revoked');
    assert.equal(authorityAllows(bridge, sess, claim), false, 'fresh signed omission still revokes');

    const strict = { ...bridge, cfg: { ...bridge.cfg, fastAuthorityStrict: true } };
    fs.writeFileSync(file, encodeFastAuthority([{ ...binding, keyId: 'reissued-key' }], SECRET, Date.now()));
    assert.equal(authorityAllows(strict, { ...sess }, claim), false, 'strict opt-in still requires exact key/token binding');
});

test('2026-12-25 default-open: a valid signed Pro ticket is not 403 when the authority sidecar is missing', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir);
    const a = issue(bridge);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 100; kvm.screenH = 100; kvm.setSessionGeneration(1);
    const now = mono();
    bridge.session = {
        id: 'sess_fix_live', nodeId: NODE, tokenId: a.rec.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null, _timeline: { T01: now },
    };
    bridge.fastAuthority = undefined;
    bridge.cfg.fastAuthorityFile = path.join(dir, 'missing-authority'); // no authority publisher sidecar
    const ticket = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account: 'acct', deviceId: 'devhash' }), SECRET);
    const headers = { authorization: 'Bearer ' + a.token, 'x-qfr-entitlement': ticket };
    const opened = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_fix_live/fast/open', headers, {}), opened);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.fast, true);
    const stream = new EventEmitter();
    stream.status = 0;
    stream.writeHead = (c) => { stream.status = c; };
    stream.write = () => true;
    stream.end = () => {};
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), stream);
    assert.equal(stream.status, 200, 'fast/stream passes the same advisory authority gate');
    await bridge._closeSession('test-teardown', bridge.session);
});

test('backpressure drops old frames, resets a stalled stream and a returning/new GET resumes with a fresh keyframe', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, { fastBackpressureResetMs: 60 });
    const a = issue(bridge);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 100; kvm.screenH = 100; kvm.setSessionGeneration(1);
    const now = mono();
    bridge.session = {
        id: 'sess_fix_live', nodeId: NODE, tokenId: a.rec.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null, _timeline: { T01: now },
    };
    bridge.fastAuthority = ({ account, deviceId, nodeId }) => account === 'acct' && deviceId === 'devhash' && nodeId === NODE;
    const ticket = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account: 'acct', deviceId: 'devhash' }), SECRET);
    const headers = { authorization: 'Bearer ' + a.token, 'x-qfr-entitlement': ticket };
    const mkStream = () => {
        const r = new EventEmitter();
        r.status = 0; r.records = []; r.dropWrites = false; r.destroyed = false; r.ended = false;
        r.writeHead = (code, h) => { r.status = code; r.headers = h; };
        r.write = (line) => { r.records.push(JSON.parse(line)); return !r.dropWrites; };
        r.end = () => { r.ended = true; };
        r.destroy = () => { r.destroyed = true; };
        return r;
    };
    const opened = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_fix_live/fast/open', headers, {}), opened);
    assert.equal(opened.status, 200);
    const first = mkStream();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), first);
    assert.equal(first.status, 200);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.equal(first.records.filter((x) => x.type === 'frame').length, 1);

    first.dropWrites = true;
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0)); // write returns false → backpressured
    assert.equal(bridge.session.fastStreamBlocked, true);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0)); // skipped while blocked; plane keeps latest only
    await sleep(120);
    assert.equal(first.destroyed, true, 'stalled old stream is reset instead of flushing its backlog');
    assert.equal(bridge.session.fastOpened, false);
    assert.equal(bridge.session.fastLaneResumable, true);

    const second = mkStream();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), second);
    assert.equal(second.status, 200);
    assert.equal(bridge.session.framePlane.latest().awaitingKeyframe, true);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.ok(second.records.some((x) => x.type === 'frame'));

    // Half-open old socket: a new GET replaces it instead of 409 forever.
    const third = mkStream();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), third);
    assert.equal(third.status, 200);
    assert.equal(second.ended, true, 'old stream is ended/replaced');
    assert.equal(bridge.session.framePlane.latest().awaitingKeyframe, true);
    await bridge._closeSession('test-teardown', bridge.session);
});

test('long stream: fresh signed authority keeps an existing lane past ticket expiry and resumes with the expired ticket', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, { fastBackpressureResetMs: 1500 });
    const a = issue(bridge);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 100; kvm.screenH = 100; kvm.setSessionGeneration(1);
    const now = mono();
    bridge.session = {
        id: 'sess_fix_live', nodeId: NODE, tokenId: a.rec.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null, _timeline: { T01: now },
    };
    let allow = true;
    bridge.fastAuthority = ({ account, deviceId, nodeId }) => allow && account === 'acct' && deviceId === 'devhash' && nodeId === NODE;
    const ticket = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account: 'acct', deviceId: 'devhash', ttlMs: 90 }), SECRET);
    const headers = { authorization: 'Bearer ' + a.token, 'x-qfr-entitlement': ticket };
    const mkStream = () => {
        const r = new EventEmitter();
        r.status = 0; r.records = [];
        r.writeHead = (code) => { r.status = code; };
        r.write = (line) => { r.records.push(JSON.parse(line)); return true; };
        r.end = () => {};
        return r;
    };
    const opened = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_fix_live/fast/open', headers, {}), opened);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const first = mkStream();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), first);
    assert.equal(first.status, 200);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.equal(first.records.filter((x) => x.type === 'frame').length, 1);
    await sleep(140);
    assert.equal(verifyTicket(ticket, SECRET, Date.now()).ok, false, 'the admission ticket is expired');
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.equal(first.records.filter((x) => x.type === 'frame').length, 2, 'fresh signed authority keeps the live lane (no false revoke)');

    // return from background after the ticket expired: the same lane resumes
    // only because the fresh signed authority still binds it.
    first.emit('close');
    assert.equal(bridge.session.fastLaneResumable, true);
    const second = mkStream();
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), second);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(bridge.session.framePlane.latest().awaitingKeyframe, true);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.ok(second.records.some((x) => x.type === 'frame'));

    allow = false; // real authority revocation: stop fast only, session/snapshot stays live
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.ok(second.records.some((x) => x.type === 'end' && x.code === 'FAST_LANE_REVOKED'));
    assert.equal(bridge.session.fastOpened, false);
    assert.equal(bridge.session.state, 'live', 'revocation must not kill the ordinary session');
    await bridge._closeSession('test-teardown', bridge.session);
});

test('long stream: with authority missing/stale the ticket expiry still bounds the lane (safe degrade, not allow-all)', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir);
    const a = issue(bridge);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 100; kvm.screenH = 100; kvm.setSessionGeneration(1);
    const now = mono();
    bridge.session = {
        id: 'sess_fix_live', nodeId: NODE, tokenId: a.rec.id, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null, _timeline: { T01: now },
    };
    bridge.fastAuthority = undefined;
    bridge.cfg.fastAuthorityFile = path.join(dir, 'missing-authority');
    const ticket = mintTicket(claimFromProState({ permanent: true }, Date.now(), { account: 'acct', deviceId: 'devhash', ttlMs: 70 }), SECRET);
    const headers = { authorization: 'Bearer ' + a.token, 'x-qfr-entitlement': ticket };
    const stream = new EventEmitter();
    stream.status = 0; stream.records = [];
    stream.writeHead = (code) => { stream.status = code; };
    stream.write = (line) => { stream.records.push(JSON.parse(line)); return true; };
    stream.end = () => {};
    const opened = mockRes();
    await bridge._handle(mockReq('POST', '/session/sess_fix_live/fast/open', headers, {}), opened);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), stream);
    assert.equal(stream.status, 200);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.equal(stream.records.filter((x) => x.type === 'frame').length, 1);
    await sleep(120);
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    assert.ok(stream.records.some((x) => x.type === 'end' && x.code === 'FAST_LANE_REVOKED'));
    assert.equal(bridge.session.fastOpened, false);
    assert.equal(bridge.session.fastLaneResumable, false);
    const retry = new EventEmitter();
    retry.status = 0; retry.writeHead = (c) => { retry.status = c; }; retry.write = () => true; retry.end = () => {};
    await bridge._handle(mockReq('GET', '/session/sess_fix_live/fast/stream', headers), retry);
    assert.equal(retry.status, 403, 'expired ticket cannot resume when authority is unavailable');
    await bridge._closeSession('test-teardown', bridge.session);
});

test('an active or resumable fast stream is not reaped by idle/max-duration timers; clearing it restores normal deadlines', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir);
    const a = issue(bridge);
    plantLive(bridge, a.rec);
    const sess = bridge.session;
    const calls = [];
    const realClose = bridge._closeSession.bind(bridge);
    bridge._closeSession = async (reason, ...rest) => { calls.push(reason); return {}; };
    try {
        const now = mono();
        sess.openedAtMono = now - bridge.cfg.maxSessionMs - 1000;
        sess.lastEffectiveActivityMono = now;
        sess.fastStreamEnd = () => {};
        bridge._tick();
        assert.deepEqual(calls, [], 'active stream outlives the absolute deadline');
        sess.fastStreamEnd = null;
        bridge._tick();
        assert.deepEqual(calls, ['max-duration'], 'after the stream is gone the normal deadline applies');

        calls.length = 0;
        sess.openedAtMono = mono();
        sess.lastEffectiveActivityMono = mono() - bridge.cfg.idleTimeoutMs - 1000;
        sess.fastLaneResumable = true;
        bridge._tick();
        assert.deepEqual(calls, [], 'resumable lane survives app background/waiting for the same client');
        sess.fastLaneResumable = false;
        bridge._tick();
        assert.deepEqual(calls, ['idle-timeout'], 'explicit close clears the lane and idle timer resumes');
    } finally {
        bridge._closeSession = realClose;
        if (bridge.session) { try { await bridge._closeSession('test-teardown', bridge.session); } catch (e) {} }
    }
});

test('fast input and batch results carry end-to-end elapsedMs timing without changing receipt semantics', async () => {
    const claim = claimFromProState({ permanent: true }, Date.now(), { account: 'acct', deviceId: 'devhash', keyId: 'key1' });
    const hostReceipt = (q) => ({ qfHostReceipt: true, opId: q.opId, status: 'executed', host: true, accepted: true });
    const session = createFastSession({
        claim, deviceId: NODE, sessionId: 's_timing',
        hostReceipt, sendInput: async () => {}, releaseInput: () => {},
    });
    assert.equal(session.open().ok, true);
    const one = await session.runOp({ opId: 't1', kind: 'move', x: 1, y: 1, space: 'screen', screenW: 100, screenH: 100 });
    assert.equal(one.ok, true);
    assert.equal(one.hostReceipt, true);
    assert.equal(typeof one.elapsedMs, 'number');
    assert.ok(one.elapsedMs >= 0);
    const many = await session.batch([
        { opId: 't2', kind: 'move', x: 1, y: 1, space: 'screen', screenW: 100, screenH: 100 },
        { opId: 't3', kind: 'key-down', code: 65 },
    ]);
    assert.equal(many.ok, true);
    assert.equal(typeof many.elapsedMs, 'number');
    assert.ok(many.elapsedMs >= 0);
    assert.equal(many.actions.length, 2);
});
