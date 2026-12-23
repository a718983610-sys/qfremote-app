'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Bridge } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { Outbox } = require('../src/notify');
const { lightweightConfirm, agentConfirm } = require('../poller/notify-poller');
const {
    FRONTEND_QFR, chooseControl, finishBridgeStep, acceptChunk, segmentLatencies,
    observeFrame, observePermission,
} = require('../src/stream-bridge');
const { decideOpenGrant, issueDeviceToken, downloadManual } = require('../src/bridge-grant');

const NODE = 'node//TESTNODE12345678';
const OTHER = 'node//OTHERNODE12345678';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-bridge-deep-')); }

function mockRes() {
    return {
        status: 0,
        body: null,
        writeHead(code) { this.status = code; },
        end(raw) { this.body = JSON.parse(raw); },
    };
}

function mockReq(headers, body, url = '/session/open') {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = Readable.from([Buffer.from(raw)]);
    req.method = 'POST';
    req.url = url;
    req.headers = headers || {};
    return req;
}

function makeBridge(dir, extra = {}) {
    return new Bridge({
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
        ...extra,
    });
}

test('lightweight ack does not consume an agent run and unblocks opening', async () => {
    const dir = tmpDir();
    const outbox = new Outbox(path.join(dir, 'outbox.jsonl'), path.join(dir, 'acks.jsonl'));
    const ev = outbox.write('session-request', { sessionId: 'sess-1', nodeId: NODE });
    outbox.write('other-event', { sessionId: 'sess-1' });
    const skipped = agentConfirm(outbox, { agentRunsToday: 4, dailyLimit: 4 });
    assert.equal(skipped.allow, false);
    assert.equal(skipped.code, 'DAILY_RUN_LIMIT');
    assert.equal(skipped.consumesAgentRun, false);
    assert.equal(skipped.agentRunsToday, 4);
    assert.deepEqual(skipped.acked, []);
    assert.equal(skipped.stuckRisk, true);
    assert.equal(await outbox.waitAck(ev.eventId, { timeoutMs: 40, pollMs: 10 }), false);
    const light = lightweightConfirm(outbox, { agentRunsToday: 4, dailyLimit: 4 });
    assert.equal(light.allow, true);
    assert.equal(light.consumesAgentRun, false);
    assert.equal(light.agentRunsToday, 4);
    assert.equal(light.stuckRisk, false);
    assert.deepEqual(light.acked, [ev.eventId]);
    assert.equal(outbox.pending().some((row) => row.type === 'other-event'), true);
    assert.equal(await outbox.waitAck(ev.eventId, { timeoutMs: 40, pollMs: 10 }), true);
});

test('open refuses a missing token, a bad node, another device, and a non-whitelist node', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir);
    const missing = mockRes();
    await bridge._routeOpen(mockReq({}, { nodeId: NODE }), missing);
    assert.equal(missing.status, 401);
    assert.equal(missing.body.error, 'missing-token');
    assert.equal(bridge.session, null);

    const plain = TokenStore.generate('assistant');
    bridge.tokens.add(plain.record);
    const badNode = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + plain.plaintext }, { nodeId: 'not-a-node' }), badNode);
    assert.equal(badNode.status, 400);
    assert.equal(badNode.body.error, 'bad-nodeId');
    assert.equal(bridge.session, null);

    const foreign = TokenStore.generate('assistant', { boundNodeId: OTHER, expiresAt: Date.now() + 60_000 });
    bridge.tokens.add(foreign.record);
    const mismatch = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + foreign.plaintext }, { nodeId: NODE }), mismatch);
    assert.equal(mismatch.status, 403);
    assert.equal(mismatch.body.error, 'token-device-mismatch');
    assert.equal(bridge.session, null);

    const outsider = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + plain.plaintext }, { nodeId: OTHER }), outsider);
    assert.equal(outsider.status, 403);
    assert.equal(outsider.body.error, 'node-not-whitelisted');
    assert.equal(bridge.session, null);
});

test('expired, revoked, and wrong-role tokens cannot open or widen privilege', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir);
    const expired = TokenStore.generate('assistant', { boundNodeId: NODE, expiresAt: Date.now() - 1000 });
    bridge.tokens.add(expired.record);
    assert.equal(bridge.tokens.verify(expired.plaintext), null);
    const expiredRes = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + expired.plaintext }, { nodeId: NODE }), expiredRes);
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.body.error, 'bad-token');
    assert.equal(decideOpenGrant(expired.record, { nodeId: NODE, now: Date.now() }).code, 'token-expired');

    const live = TokenStore.generate('assistant', { boundNodeId: NODE, expiresAt: Date.now() + 60_000 });
    bridge.tokens.add(live.record);
    assert.equal(bridge.tokens.revoke(live.record.id), true);
    assert.equal(bridge.tokens.verify(live.plaintext), null);
    const revoked = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + live.plaintext }, { nodeId: NODE }), revoked);
    assert.equal(revoked.status, 401);

    const view = TokenStore.generate('view', { boundNodeId: NODE, expiresAt: Date.now() + 60_000 });
    bridge.tokens.add(view.record);
    const widened = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + view.plaintext }, { nodeId: NODE }), widened);
    assert.equal(widened.status, 403);
    assert.equal(widened.body.error, 'role-forbidden');
    const add = mockRes();
    await bridge._routeWhitelistAdd(mockReq({ authorization: 'Bearer ' + view.plaintext }, { nodeId: OTHER }, '/whitelist'), add);
    assert.equal(add.status, 403);
    assert.equal(add.body.error, 'role-forbidden');
});

test('manual is delivered with the secret once and the manual does not contain it', () => {
    const store = new TokenStore(null);
    const issued = issueDeviceToken(store, { role: 'assistant', nodeId: NODE, ttlMs: 60_000, now: Date.now() });
    assert.equal(issued.ok, true);
    assert.equal(issued.shownOnce, true);
    assert.equal(issued.containsSecret, false);
    assert.equal(issued.manual.includes(issued.secret), false);
    assert.equal(issued.manual.includes('只放行这一台设备'), true);
    const again = downloadManual(store, issued.secret);
    assert.equal(again.ok, true);
    assert.equal(again.containsSecret, false);
    assert.equal(again.manual.includes(issued.secret), false);
    store.revoke(issued.id);
    assert.equal(downloadManual(store, issued.secret).code, 'NOT_FOUND');
    assert.equal(issueDeviceToken(store, { role: 'owner', nodeId: NODE, ttlMs: 60_000 }).code, 'role-forbidden');
    const reloaded = new TokenStore(null);
    const kept = TokenStore.generate('assistant', { boundNodeId: NODE, expiresAt: Date.now() + 60_000 });
    const disk = new TokenStore(path.join(tmpDir(), 'tokens.json'));
    disk.add(kept.record);
    const againStore = new TokenStore(disk.filePath);
    const seen = againStore.verify(kept.plaintext);
    assert.equal(seen.boundNodeId, NODE);
    assert.equal(reloaded.verify('missing'), null);
});

test('explicit disconnect and revocation do not reconnect; a network drop stays on the same device', () => {
    const bridge = makeBridge(tmpDir());
    for (const reason of ['assistant-close', 'user-disconnect', 'local-kill', 'owner-remote-kill', 'bridge-stop']) {
        const advice = bridge._reconnectAdvice(NODE, reason);
        assert.equal(advice.autoReconnect, false, reason);
        assert.equal(advice.action, 'stay-disconnected', reason);
    }
    const revoked = bridge._reconnectAdvice(NODE, 'authorization-revoked');
    assert.equal(revoked.autoReconnect, false);
    assert.match(revoked.note, /does not reconnect/);
    const network = bridge._reconnectAdvice(NODE, 'relay-closed');
    assert.equal(network.autoReconnect, true);
    assert.equal(network.action, 'reconnect-same-device');
    assert.equal(network.sameDevice, true);
    bridge._recordHealthFailure(NODE, 'relay-closed');
    bridge._recordHealthFailure(NODE, 'relay-closed');
    bridge._recordHealthFailure(NODE, 'relay-closed');
    const review = bridge._reconnectAdvice(NODE, 'relay-closed');
    assert.equal(review.needsReview, true);
    assert.equal(review.autoReconnect, false);
    assert.equal(review.action, 'manual-review');
});

test('backend stream keeps per-segment integrity and the browser stays auxiliary', () => {
    assert.equal(FRONTEND_QFR.role, 'auxiliary');
    assert.equal(FRONTEND_QFR.primary, 'backend-stream');
    const builtin = chooseControl({ builtinAvailable: true, approval: { approved: true, used: false } });
    assert.equal(builtin.channel, 'builtin');
    assert.equal(builtin.bridge, false);
    const blocked = chooseControl({ builtinAvailable: false, approval: null });
    assert.equal(blocked.code, 'bridge-needs-parent-approval');
    const approval = { approved: true, used: false, id: 'parent-1' };
    const once = chooseControl({ builtinAvailable: false, approval, stepDone: false });
    assert.equal(once.channel, 'bridge');
    assert.equal(once.once, true);
    assert.equal(once.frontend, 'auxiliary');
    const spent = finishBridgeStep(approval);
    const back = chooseControl({ builtinAvailable: false, approval: spent, stepDone: true });
    assert.equal(back.report, 'switched-back');
    const again = chooseControl({ builtinAvailable: false, approval: spent, stepDone: false });
    assert.equal(again.code, 'bridge-needs-parent-approval');

    const payload = Buffer.from('frame-1');
    let state = acceptChunk(null, { segment: 'snapshot', seq: 1, bytes: payload.length, sha256: require('node:crypto').createHash('sha256').update(payload).digest('hex'), payload }).state;
    const gap = acceptChunk(state, { segment: 'mouse', seq: 3, bytes: 1, sha256: '00', payload: Buffer.from('x') });
    assert.equal(gap.code, 'SEQ_GAP');
    const hash = require('node:crypto').createHash('sha256').update(Buffer.from('a')).digest('hex');
    const key = acceptChunk(state, { segment: 'text-key', seq: 2, bytes: 1, sha256: hash, payload: 'a' });
    assert.equal(key.ok, true);
    const paste = acceptChunk(key.state, { segment: 'text-key', seq: 3, bytes: 2, sha256: hash, payload: 'ab' });
    assert.equal(paste.code, 'TEXT_NOT_PER_KEY');
    const emptyFile = acceptChunk(key.state, { segment: 'file', seq: 3, bytes: 0, sha256: require('node:crypto').createHash('sha256').update(Buffer.alloc(0)).digest('hex'), payload: Buffer.alloc(0), complete: true });
    assert.equal(emptyFile.code, 'FILE_EMPTY_COMPLETE');

    const timing = segmentLatencies([
        { segment: 'session', phase: 'start', atMs: 10 },
        { segment: 'session', phase: 'end', atMs: 25 },
        { segment: 'snapshot', phase: 'start', atMs: 25 },
        { segment: 'snapshot', phase: 'end', atMs: 40 },
    ]);
    assert.deepEqual(timing.segments, [{ segment: 'session', ms: 15 }, { segment: 'snapshot', ms: 15 }]);
    assert.equal(timing.collapsed, false);
    assert.equal(segmentLatencies([{ segment: 'key', phase: 'end', atMs: 1 }]).code, 'END_WITHOUT_START');

    const shot = observeFrame(null, { source: 'screenshot', sha256: 'abc' }, 1000, 500);
    assert.equal(shot.code, 'SCREENSHOT_NOT_DIRECT');
    assert.equal(shot.live, false);
    const moved = observeFrame(null, { sha256: 'abc' }, 1000, 500);
    const frozen = observeFrame(moved, { sha256: 'abc' }, 1600, 500);
    assert.equal(frozen.code, 'FRAME_FROZEN');
    assert.equal(frozen.live, false);

    const silent = observePermission({ allowed: true }, { allowed: false, reportedOk: true, error: '' });
    assert.equal(silent.code, 'PERMISSION_SILENT_FAILURE');
    assert.equal(silent.silent, true);
    const loud = observePermission({ allowed: true }, { allowed: false, reportedOk: false, error: 'denied' });
    assert.equal(loud.code, 'PERMISSION_DENIED');
    assert.equal(loud.silent, false);
});
