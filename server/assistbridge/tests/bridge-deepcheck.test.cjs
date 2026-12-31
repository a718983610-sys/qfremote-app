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
const { decideOpenGrant, issueDeviceToken, downloadManual, migrateIssuedToken } = require('../src/bridge-grant');
const { InputChannel } = require('../src/kvm');
const { ClipboardChannel, publicClipboardView } = require('../src/session-channels');
const crypto = require('node:crypto');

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
        requireOpenAck: true, enforceWhitelist: true, enforceRecoveryGate: true,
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

    const unbound = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + plain.plaintext }, { nodeId: NODE }), unbound);
    assert.equal(unbound.status, 403);
    assert.equal(unbound.body.error, 'token-unbound');
    assert.equal(bridge.session, null);
    assert.equal(decideOpenGrant(plain.record, { nodeId: NODE }).code, 'token-unbound');

    const moved = migrateIssuedToken(bridge.tokens, { id: plain.record.id, nodeId: NODE });
    assert.equal(moved.ok, true);
    assert.equal(moved.migrated, true);
    assert.equal(migrateIssuedToken(bridge.tokens, { id: plain.record.id, nodeId: OTHER }).code, 'already-bound-elsewhere');
    assert.equal(decideOpenGrant(bridge.tokens.findById(plain.record.id), { nodeId: NODE }).allow, true);
    assert.equal(migrateIssuedToken(bridge.tokens, { id: 'missing', nodeId: NODE }).code, 'NOT_FOUND');

    const boundOther = TokenStore.generate('assistant', { boundNodeId: OTHER, expiresAt: Date.now() + 60_000 });
    bridge.tokens.add(boundOther.record);
    const outsider = mockRes();
    await bridge._routeOpen(mockReq({ authorization: 'Bearer ' + boundOther.plaintext }, { nodeId: OTHER }), outsider);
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

function plantLive(bridge, tokenId) {
    const sent = [];
    const input = new InputChannel((buf) => {
        sent.push(Buffer.from(buf));
        return { sendResult: 'SENT_ACCEPTED' };
    }, { throttleMs: 10, screenW: 1920, screenH: 1080 });
    const kvm = {
        screenW: 1920, screenH: 1080, closed: false, relay: { closed: false },
        input, inputLocked: false, sessionGeneration: 1,
        hash: 'ab'.repeat(32),
        source: 'direct',
        snapshot() {
            return {
                jpeg: Buffer.from('jpeg'), hash: this.hash, source: this.source,
                frameComplete: true, frameFresh: true, stale: false, width: 1920, height: 1080,
                desktopHealth: 'HEALTHY', consecutiveRefreshFailures: 0, sessionGeneration: 1,
                reportedOk: true,
            };
        },
        screenState: () => 'desktop',
        waitChange: async () => null,
    };
    const now = Number(process.hrtime.bigint() / 1000000n);
    const savedMax = bridge.cfg.maxSessionMs;
    const savedIdle = bridge.cfg.idleTimeoutMs;
    bridge.cfg.controlEnabled = true;
    bridge.session = {
        id: 'sess_plant', nodeId: NODE, tokenId, state: 'live', kvm, generation: 1,
        cancelled: false, inputCancelled: false, inputEpoch: 1,
        openedAtMono: now, lastEffectiveActivityMono: now, openedAt: Date.now(), lastActivityAt: Date.now(),
        transportHealth: 'HEALTHY', desktopHealth: 'HEALTHY', inputAvailable: false,
        counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
        clipboardChannel: new ClipboardChannel(),
        inputQueue: Promise.resolve(), inputQueueJobs: [],
        inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 },
        lease: null,
    };
    return { kvm, sent, savedMax, savedIdle };
}

test('per-key text and file frames reach the real send only after the integrity check', async () => {
    const bridge = makeBridge(tmpDir());
    const issued = issueDeviceToken(bridge.tokens, { role: 'assistant', nodeId: NODE, ttlMs: 60_000, now: Date.now() });
    const planted = plantLive(bridge, issued.id);
    const text = 'hi';
    const textHash = crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
    const badText = mockRes();
    await bridge._routeText(mockReq({ authorization: 'Bearer ' + issued.secret }, { text, sha256: '00'.repeat(32) }), badText, 'sess_plant');
    assert.equal(badText.status, 400);
    assert.equal(badText.body.error, 'HASH_MISMATCH');
    assert.equal(planted.sent.length, 0);
    const goodText = mockRes();
    await bridge._routeText(mockReq({ authorization: 'Bearer ' + issued.secret }, { text, sha256: textHash }), goodText, 'sess_plant');
    assert.equal(goodText.status, 200);
    assert.equal(goodText.body.scalars, 2);
    assert.equal(goodText.body.bodyIncluded, false);
    assert.equal(JSON.stringify(goodText.body).includes(text), false);
    assert.ok(planted.sent.length >= 2);
    const beforeFile = planted.sent.length;
    const payload = Buffer.from('file-bytes');
    const fileHash = crypto.createHash('sha256').update(payload).digest('hex');
    const badFile = mockRes();
    await bridge._routeFile(mockReq({ authorization: 'Bearer ' + issued.secret }, {
        seq: 1, bytes: payload.length, sha256: '11'.repeat(32), payloadBase64: payload.toString('base64'),
    }), badFile, 'sess_plant');
    assert.equal(badFile.status, 400);
    assert.equal(badFile.body.error, 'HASH_MISMATCH');
    assert.equal(planted.sent.length, beforeFile);
    const goodFile = mockRes();
    await bridge._routeFile(mockReq({ authorization: 'Bearer ' + issued.secret }, {
        seq: 1, bytes: payload.length, sha256: fileHash, payloadBase64: payload.toString('base64'),
    }), goodFile, 'sess_plant');
    assert.equal(goodFile.status, 200);
    assert.equal(goodFile.body.bodyIncluded, false);
    assert.equal(goodFile.body.sha256, fileHash);
    assert.ok(planted.sent.length > beforeFile);
    assert.equal(bridge.cfg.maxSessionMs, planted.savedMax);
    assert.equal(bridge.cfg.idleTimeoutMs, planted.savedIdle);
});

test('clipboard GET returns length and hash, never the body', async () => {
    const bridge = makeBridge(tmpDir());
    const issued = issueDeviceToken(bridge.tokens, { role: 'assistant', nodeId: NODE, ttlMs: 60_000, now: Date.now() });
    const planted = plantLive(bridge, issued.id);
    const phrase = 'clipboard-secret-phrase';
    planted.kvm; // session owns the channel
    bridge.session.clipboardChannel.localChanged(phrase);
    const view = publicClipboardView(bridge.session.clipboardChannel);
    assert.equal(view.bodyIncluded, false);
    assert.equal(Object.hasOwn(view, 'text'), false);
    assert.equal(JSON.stringify(view).includes(phrase), false);
    assert.equal(view.clipboard.bytes, Buffer.byteLength(phrase));
    const req = mockReq({ authorization: 'Bearer ' + issued.secret }, undefined, '/session/sess_plant/clipboard');
    req.method = 'GET';
    const res = mockRes();
    await bridge._routeClipboard(req, res, 'sess_plant');
    assert.equal(res.status, 200);
    assert.equal(Object.hasOwn(res.body, 'text'), false);
    assert.equal(res.body.bodyIncluded, false);
    assert.equal(res.body.compat, 'text-field-removed');
    assert.equal(res.body.clipboard.sha256, view.clipboard.sha256);
    assert.equal(res.body.clipboard.bytes, view.clipboard.bytes);
    assert.equal(JSON.stringify(res.body).includes(phrase), false);
});

test('health beat records freeze and silent permission loss without changing session duration', () => {
    const bridge = makeBridge(tmpDir());
    const planted = plantLive(bridge, 'tok_plant');
    const maxBefore = bridge.cfg.maxSessionMs;
    const idleBefore = bridge.cfg.idleTimeoutMs;
    bridge.session.permissionWatch = { allowed: true, silent: false, code: 'PERMISSION_OK' };
    bridge.session.frameWatch = { hash: planted.kvm.hash, changedAt: Date.now() - 60000, frozen: false };
    planted.kvm.inputLocked = true;
    bridge._tick();
    assert.equal(bridge.session.state, 'live');
    assert.equal(bridge.session.frameWatch.code, 'FRAME_FROZEN');
    assert.equal(bridge.session.frameWatch.frozen, true);
    assert.equal(bridge.session.permissionWatch.code, 'PERMISSION_SILENT_FAILURE');
    assert.equal(bridge.session.permissionWatch.silent, true);
    assert.equal(bridge.cfg.maxSessionMs, maxBefore);
    assert.equal(bridge.cfg.idleTimeoutMs, idleBefore);
    planted.kvm.source = 'screenshot';
    bridge.session.frameWatch = null;
    bridge._tick();
    assert.equal(bridge.session.state, 'live');
    assert.equal(bridge.session.frameWatch.code, 'SCREENSHOT_NOT_DIRECT');
    assert.equal(bridge.cfg.maxSessionMs, maxBefore);
});

test('issued-token migration stays bound after reload and a failed write does not open', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'tokens.json');
    const store = new TokenStore(file);
    const plain = TokenStore.generate('assistant');
    store.add(plain.record);
    assert.equal(decideOpenGrant(store.findById(plain.record.id), { nodeId: NODE }).code, 'token-unbound');
    const moved = migrateIssuedToken(store, { id: plain.record.id, nodeId: NODE });
    assert.equal(moved.ok, true);
    assert.equal(moved.migrated, true);
    assert.equal(JSON.stringify(moved).includes(plain.plaintext), false);
    const raw = fs.readFileSync(file, 'utf8');
    assert.equal(raw.includes(plain.plaintext), false);
    assert.equal(raw.includes(NODE), true);
    const reloaded = new TokenStore(file);
    const seen = reloaded.verify(plain.plaintext);
    assert.equal(seen && seen.boundNodeId, NODE);
    assert.equal(decideOpenGrant(seen, { nodeId: NODE }).allow, true);
    assert.equal(decideOpenGrant(reloaded.findById(plain.record.id), { nodeId: OTHER }).code, 'token-device-mismatch');
    const again = migrateIssuedToken(reloaded, { id: plain.record.id, nodeId: NODE });
    assert.equal(again.ok, true);
    assert.equal(again.already, true);

    const memory = new TokenStore(null);
    const mem = TokenStore.generate('assistant');
    memory.add(mem.record);
    const memMoved = migrateIssuedToken(memory, { id: mem.record.id, nodeId: NODE });
    assert.equal(memMoved.ok, false);
    assert.equal(memMoved.code, 'persist-failed');
    assert.equal(JSON.stringify(memMoved).includes(mem.plaintext), false);
    assert.equal(memory.findById(mem.record.id).boundNodeId, undefined);
    assert.equal(decideOpenGrant(memory.findById(mem.record.id), { nodeId: NODE }).allow, false);
    assert.equal(decideOpenGrant(memory.findById(mem.record.id), { nodeId: NODE }).code, 'token-unbound');

    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'not-a-directory');
    // Issue durably first, then make the migration destination unavailable.
    // A failed initial issuance is no longer a valid in-memory credential.
    const bad = new TokenStore(path.join(dir, 'issued-before-fault.json'));
    const loose = TokenStore.generate('assistant');
    bad.add(loose.record);
    bad.filePath = path.join(blocker, 'tokens.json');
    const failed = migrateIssuedToken(bad, { id: loose.record.id, nodeId: NODE });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'persist-failed');
    assert.equal(JSON.stringify(failed).includes(loose.plaintext), false);
    const after = bad.findById(loose.record.id);
    assert.equal(after.boundNodeId, undefined);
    assert.equal(decideOpenGrant(after, { nodeId: NODE }).allow, false);
    assert.equal(decideOpenGrant(after, { nodeId: NODE }).code, 'token-unbound');
});
