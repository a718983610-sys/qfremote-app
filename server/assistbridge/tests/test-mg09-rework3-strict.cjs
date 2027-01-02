// MG-09 rework 3 — strict T10 + R3-01..R3-08 verification (REV.2 §6.1 / R3 ruling §7).
//
// NEW file (white-listed as "新增专项测试"). It proves the third-round
// contract that the second round's T10 could not: the HTTP 504 for an
// open-timeout must NOT wait for a possibly-hanging cleanup (R3-01), and
// an old resource that cannot be proven released or fenced must block a
// conflicting new opening for the same node (R3-02, fail-closed).
//
// Harness notes: config keys, token creation (TokenStore.generate),
// Bearer <redacted>, node whitelist and in-process ACK follow
// test-mg09-rework2-timeout.cjs exactly, so this suite runs the same bridge
// the frozen oracle runs. The rework2 file itself is NOT touched by this
// file (its openAfterFailure adaptation lives in that file, see
// ORACLE-CHANGE-NOTE.md in the exec dir).
//
// Coverage (R3 ruling §7; strict T10 contract A-H; B-class timing):
//   §A strict T10 (bridge-level, hang-close fake):
//     T10-A  504 not blocked by cleanup: T07-T02<=1350ms (contract
//            interval ACK->HTTP submit), client elapsed<=1650ms (includes
//            the ~150ms notify-ACK gate wait, outside the T10 contract);
//            cleanup still in flight at 504 time, settles ~5s AFTER it,
//            fence UNKNOWN.
//     T10-B  timing budget: T03-T02==1200, T04-T03<=100, T07-T05<=50,
//            T07-T02<=1350, extra cleanup wait 0ms (T07<T10, T10-T07>=4000).
//     T10-C  fence FENCED (transport destroyed on abort): later open allowed.
//     T10-D  fence UNKNOWN: later open same node refused 409 with 5 facts;
//            a different nodeId is NOT blocked (504 by connect, not 409).
//     T10-E  fence CLEANUP_FAILED (close rejects): later open refused 409.
//     T10-F  cleanup in flight: immediate reopen 409 session-closing with
//            detail; after settle, 409 resource-isolation-unproven.
//     T10-G  late close settlement upgrades UNKNOWN -> RELEASED; reopen live.
//     T10-H  re-probe: old transport dies later -> fence upgrades to FENCED
//            on the next refused open, which is then allowed through.
//   §B refresh cancellation (R3-03, kvm.js refresh(), unit-level):
//     RF01 abort mid-wait -> ABORT_ERR, waiter removed.
//     RF02 pre-aborted signal -> ABORT_ERR promptly, waiter NEVER enqueued
//            (the R3-03 regression: baseline leaves the dead waiter queued).
//     RF03 waiter resolved -> verified:true, waiter removed, slot cleared.
//     RF04 abort-vs-registration race (pre-abort form; the window is
//            synchronous, so pre-abort is the only triggerable form).
//     RF05 closed session -> SESSION_CLOSED, waiter removed.
//     RF06 shared in-flight refresh -> same promise, both resolve.
//     RF07 waiters cleared after each completion; attemptSeq increments.
//     RF08 shared refresh + opening abort -> opening signal does not kill
//            the shared attempt; settleInitialFrame with an aborted signal
//            returns ABORT_ERR promptly while the shared attempt completes.
//   §C late-result isolation (R3-05, new session live before old result):
//     LATE-A old connect succeeds late (5000ms) -> new session stays live.
//     LATE-B old connect rejects late (5000ms) -> consumed, new session live.
//     LATE-C old onTile/onEvent fire late -> new session untouched (spy 0).
//   §D real revocation (R3-06, no tokens.js change):
//     REV-A token revoked mid-open -> 403 authorization-revoked, no live,
//            no observe token, audit recorded.
//     REV-B other authorizations unaffected: a second token opens live
//            immediately (revocation is NOT counted as a health failure).
//     REV-C control: no revocation -> live 200 with observe token.
//   §E real background tick (R3-07):
//     TICK-A strict T10 with the real 10s tick running -> 504 fast, a real
//            tick fires during the run.
//     TICK-B live session survives a real tick; 3000ms recovery-backoff
//            retained (immediate reopen 503, then live after the wait).
//
// Exit: 0 all checks pass / 1 any check fails / 2 harness error.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => Date.now();
const monoMs = () => Number(process.hrtime.bigint() / 1000000n);
const NODE = 'node//TESTNODE12345678';
const NODE2 = 'node//TESTNODE287654321';

// ---------------------------------------------------------------------------
// Candidate resolution — same search as test-gap-d-crossline.cjs (A4 upward
// search, at most 12 levels), so the suite under test is always the same
// integrated candidate tree this test file lives in.
// ---------------------------------------------------------------------------
function findCandidate() {
    let dir = path.resolve(__dirname);
    for (let i = 0; i < 12; i++) {
        const c = path.join(dir, 'server', 'assistbridge', 'src');
        if (fs.existsSync(path.join(c, 'bridge.js')) && fs.existsSync(path.join(c, 'kvm.js'))) return c;
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
    }
    return null;
}
const CANDIDATE = findCandidate();
if (!CANDIDATE) { console.error('[HARNESS-ERROR] candidate src not found'); process.exit(2); }

// Real dependency modules (same list as the GAP-D cross-line suite).
// session-channels.js: bridge.js requires ./session-channels (补改线3);
// omitting it made every copied carrier fail to load (X2-R7 §3.1).
const CAND_FILES = ['connect-session.js', 'bridge.js', 'kvm.js', 'ws-client.js', 'config.js', 'frame-assembler.js', 'mc-session.js', 'session-channels.js', 'bridge-grant.js', 'stream-bridge.js', 'direct-lane.js', 'ai-fast-routes.js', 'fast-lane-gate.js', 'fast-session.js', 'frame-plane.js', 'open-failure.js', 'session-queue.js', 'input-wheel.js'];
const SUPPORT_FILES = ['tokens.js', 'audit.js', 'notify.js', 'replay.js'];

// ---------------------------------------------------------------------------
// Check accounting (same shape as the GAP-D suite).
// ---------------------------------------------------------------------------
let PASS = 0, FAIL = 0;
const FAILED = [];
function check(id, cond, detail) {
    if (cond) { PASS++; console.log(`[PASS] ${id}` + (detail ? ` — ${detail}` : '')); }
    else { FAIL++; FAILED.push(id); console.log(`[FAIL] ${id}` + (detail ? ` — ${detail}` : '')); }
    return !!cond;
}

// ---------------------------------------------------------------------------
// Harness: copy candidate src into a fresh temp dir, require the bridge.
// ---------------------------------------------------------------------------
function buildRun() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mg09r3-'));
    // Preserve ../../product-session resolution in the isolated copy.
    const run = path.join(root, 'assistbridge');
    const src = path.join(run, 'src');
    const product = path.join(root, 'product-session');
    fs.mkdirSync(product);
    for (const name of ['channel-open.cjs', 'channel-choice.cjs']) {
        fs.copyFileSync(path.resolve(CANDIDATE, '../../product-session', name), path.join(product, name));
    }
    fs.mkdirSync(src, { recursive: true });
    for (const f of [...CAND_FILES, ...SUPPORT_FILES]) fs.copyFileSync(path.join(CANDIDATE, f), path.join(src, f));
    const { Bridge } = require(path.join(src, 'bridge.js'));
    const TokenStore = require(path.join(src, 'tokens.js')).TokenStore;
    const { KvmSession, InputChannel } = require(path.join(src, 'kvm.js'));
    return { run, src, Bridge, TokenStore, KvmSession, InputChannel };
}
async function makeBridge({ keepTick = false } = {}) {
    const { run, src, Bridge, TokenStore, KvmSession, InputChannel } = buildRun();
    const tmp = path.join(run, 'work');
    fs.mkdirSync(tmp, { recursive: true });
    const secretPath = path.join(tmp, 'secret.json');
    fs.writeFileSync(secretPath, JSON.stringify({ user: 'testsvc', pass: 'testpass-not-a-real-secret' }), { mode: 0o600 });
    const cfg = {
        sockPath: process.platform === 'win32'
            ? '\\\\.\\pipe\\qfr-mg09r3-' + process.pid + '-' + Math.random().toString(36).slice(2)
            : path.join(tmp, 'bridge.sock'), tcpPort: 0,
        tokensPath: path.join(tmp, 'tokens.json'), auditDir: path.join(tmp, 'audit'),
        outboxPath: path.join(tmp, 'outbox.jsonl'), acksPath: path.join(tmp, 'acks.jsonl'),
        replayDir: path.join(tmp, 'replays'), secretStorePath: secretPath,
        disabledPath: path.join(tmp, 'DISABLED'), coolingPath: path.join(tmp, 'COOLING'),
        whitelist: [NODE, NODE2], controlEnabled: true, ackTimeoutMs: 5000, ackPollMs: 50,
        requireOpenAck: true, enforceRecoveryGate: true,
        openHardTimeoutMs: 1200, // unified absolute deadline for _routeOpen (matches T27b)
    };
    DefaultInputChannel = InputChannel; // all temp copies carry identical kvm.js
    const holder = { factory: () => makeKvm({}, DefaultInputChannel) };
    const bridge = new Bridge(cfg, { kvmFactory: (opts) => holder.factory(opts) });
    await bridge.start();
    if (!keepTick) clearInterval(bridge._timer); // deterministic: no background health tick (except §E)
    const tok = TokenStore.generate('assistant');
    bridge.tokens.add(tok.record);
    const tok2 = TokenStore.generate('assistant');
    bridge.tokens.add(tok2.record);
    const tokNode2 = TokenStore.generate('assistant');
    bridge.tokens.add(tokNode2.record);
    const { migrateIssuedToken } = require(path.join(src, 'bridge-grant.js'));
    for (const [rec, nodeId] of [[tok.record, NODE], [tok2.record, NODE], [tokNode2.record, NODE2]]) {
        const moved = migrateIssuedToken(bridge.tokens, { id: rec.id, nodeId });
        if (!moved.ok) throw new Error('fixture token was not migrated: ' + moved.code);
    }
    return { bridge, tmp, run, sock: cfg.sockPath, auditDir: cfg.auditDir, token: tok.plaintext, tokenId: tok.record.id, token2: tok2.plaintext, token2Id: tok2.record.id, tokenNode2: tokNode2.plaintext, holder, KvmSession, InputChannel };
}
async function stopBridge(b) {
    try {
        // Let an in-flight hang-cleanup settle before tearing the temp dir
        // down, so no close race is cut mid-flight by the rm.
        const t0 = Date.now();
        while (b.bridge && b.bridge._closeInFlight && Date.now() - t0 < 12000) await sleep(100);
    } catch (e) { /* ignore */ }
    try { if (b.bridge) await b.bridge.stop(); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.dirname(b.run), { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// HTTP helpers. Token goes in the Authorization Bearer <redacted> (as in the
// GAP-D suite). agent:false so sockets close promptly.
// ---------------------------------------------------------------------------
function httpReq(sock, method, p, { token, body } = {}) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const headers = {};
        if (token) headers.Authorization = 'Bearer ' + token;
        if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
        const req = http.request({ socketPath: sock, method, path: p, agent: false, headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch (e) { /* not json */ }
                resolve({ status: res.statusCode, json, text, headers: res.headers });
            });
        });
        req.on('error', reject);
        req.setTimeout(15000, () => req.destroy(new Error('httpReq timeout')));
        if (data) req.write(data);
        req.end();
    });
}
async function openAcked(b, { token, nodeId } = {}) {
    const p = httpReq(b.sock, 'POST', '/session/open', { token: token || b.token, body: { nodeId: nodeId || NODE } });
    // A slow HTTP read may enqueue the request after 150ms. Keep the
    // simulated owner polling until the response. Leave the real ACK
    // timeout, connect deadline and all timing assertions unchanged.
    const owner = setInterval(() => {
        for (const ev of b.bridge.outbox.pending()) b.bridge.outbox.ack(ev.eventId, 'test-owner');
    }, 150);
    try { return await p; } finally { clearInterval(owner); }
}
function readAudit(auditDir) {
    const lines = [];
    try {
        for (const name of fs.readdirSync(auditDir)) {
            if (!/^audit-.*\.jsonl$/.test(name)) continue;
            for (const line of fs.readFileSync(path.join(auditDir, name), 'utf8').split('\n')) {
                if (!line.trim()) continue;
                try { lines.push(JSON.parse(line)); } catch (e) { /* ignore */ }
            }
        }
    } catch (e) { /* audit dir may be absent */ }
    return lines;
}
async function waitFor(cond, ms, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
        let v = false;
        try { v = !!cond(); } catch (e) { v = false; }
        if (v) return true;
        await sleep(50);
    }
    throw new Error('test-wait-timeout: ' + label);
}
function withTimeout(promise, ms, label) {
    let timer = null;
    const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('test-wait-timeout: ' + label)), ms); });
    return Promise.race([promise.finally(() => clearTimeout(timer)), t]);
}
// The bridge's last recorded opening timeline (R3-08, bridge._lastTimeline),
// falling back to the live session's timeline. {} when the bridge does not
// record timelines yet (pre-R3-08 baseline) — checks then fail cleanly.
function getTimeline(b) {
    if (b.bridge._lastTimeline && b.bridge._lastTimeline.timeline) return b.bridge._lastTimeline.timeline;
    if (b.bridge.session && b.bridge.session._timeline) return b.bridge.session._timeline;
    return {};
}
// Reopen after a failure, R3-02 aware: 409 session-closing means the cleanup
// is still in flight — wait for it to settle, then retry; 503
// recovery-backoff means the designed 3000ms backoff — wait retryAfterMs,
// then retry; 409 resource-isolation-unproven is a terminal fence refusal
// for that nodeId — return it immediately (the caller asserts on it).
async function openAfterFailureR3(b, label, { token, nodeId } = {}) {
    let r = await withTimeout(openAcked(b, { token, nodeId }), 10000, label + ' first');
    let sawBackoff = false;
    let sawClosing = false;
    let retryAfterMs = null;
    for (let i = 0; i < 4; i++) {
        if (r.status === 409 && r.json && r.json.error === 'session-closing') {
            sawClosing = true;
            await waitFor(() => !b.bridge._closeInFlight, 12000, label + ' cleanup-settle');
            r = await withTimeout(openAcked(b, { token, nodeId }), 10000, label + ' retry-after-closing');
            continue;
        }
        if (r.status === 503 && r.json && r.json.error === 'recovery-backoff') {
            sawBackoff = true;
            retryAfterMs = r.json.retryAfterMs || 3000;
            await sleep(retryAfterMs + 250);
            r = await withTimeout(openAcked(b, { token, nodeId }), 10000, label + ' retry-after-backoff');
            continue;
        }
        break;
    }
    return { r, sawBackoff, sawClosing, retryAfterMs };
}
function isLive(r, b) {
    return r.status === 200 && r.json && r.json.ok === true && !!r.json.sessionId
        && b.bridge.session && b.bridge.session.state === 'live';
}

// ---------------------------------------------------------------------------
// Fake kvm factory. Contract-complete healthy fake (GAP-D fixture standard).
// Per-section overrides replace connect/close/settleInitialFrame as the
// scenario requires. isTransportDestroyed is added by overrides that model
// a transport that can die (R3-02 fence probe); a fake without it is
// treated as "no isolation proof" (UNKNOWN) when its close() hangs.
// ---------------------------------------------------------------------------
let DefaultInputChannel = null;
function makeKvm(overrides, InputChannel) {
    let boundGen = null;
    const sent = [];
    let input = null;
    const IC = InputChannel || DefaultInputChannel;
    if (IC) {
        input = new IC((buf) => { sent.push(Buffer.from(buf)); return { sendResult: 'SENT_ACCEPTED' }; },
            { throttleMs: 10, screenW: 1920, screenH: 1080 });
    }
    const kvm = {
        screenW: 1920, screenH: 1080, closed: false, relay: { closed: false },
        input, inputLocked: false,
        get sessionGeneration() { return boundGen; },
        setSessionGeneration(n) { boundGen = n; return boundGen; },
        connect: async () => { kvm.connected = true; },
        settleInitialFrame: async () => { kvm.settleCalls++; },
        healthSnapshot: () => ({
            rttMisses: 0, ctrlConnected: true, relayConnected: true,
            rttDeathEnabled: false, inputPausedByHealth: false, rttQualification: 'VERIFIED', closeReason: null,
        }),
        snapshot: () => ({
            jpeg: Buffer.from('fakejpeg-bytes'), hash: 'a'.repeat(64),
            frameComplete: true, frameFresh: true, stale: false, width: 1920, height: 1080,
            desktopHealth: 'HEALTHY', consecutiveRefreshFailures: 0,
            sessionGeneration: boundGen,
        }),
        refresh: async () => { kvm.refreshCalls++; return { verified: true }; },
        close: async () => { kvm.closeCalls++; kvm.closed = true; },
        screenState: () => 'desktop',
        waitChange: async () => null,
        sendText: async () => { throw new Error('text disabled'); },
        sendMouse: async () => { kvm.inputCount++; return { ok: true }; },
        connected: false, inputCount: 0, connectCalls: 0, closeCalls: 0, settleCalls: 0, refreshCalls: 0,
        _sent: sent,
    };
    if (overrides) Object.assign(kvm, overrides);
    return kvm;
}
// Drive a refresh waiter to success through the REAL tile-delivery path
// (KvmSession._resolveRefreshWaiters): a (0,0) frame with seq >= the
// waiter's seqAfter resolves it AND removes it from _refreshWaiters.
// Calling w.res() directly would bypass the removal and falsely report a
// leak — the tile handler is the only honest way to resolve a waiter.
function resolveRefreshWaiter(k, seq) {
    k._resolveRefreshWaiters(seq, monoMs(), Date.now(), 'testhash', true);
}
function hangCloseKvm(st) {
    return makeKvm({
        connect: async () => new Promise(() => {}),
        close: () => { st.closeCalled = true; return new Promise(() => {}); },
        isTransportDestroyed: () => st.transportDestroyed === true,
    });
}
// Refresh() unit fixture: a bare KvmSession prototype object with only the
// fields refresh() touches — no transport, no constructor side effects.
function makeRefreshKvm(KvmSession) {
    const k = Object.create(KvmSession.prototype);
    k.relay = { sendBinary: () => Promise.resolve({ status: 'SENT_ACCEPTED' }) };
    k.enc = { refresh: () => Buffer.from([6]) };
    k.tileSeq = 0;
    k.closed = false;
    k._refreshWaiters = [];
    k._refreshInFlight = null;
    k._refreshAttemptSeq = 0;
    k.sessionGeneration = 1;
    k.consecutiveRefreshFailures = 0;
    k.lastRefreshError = null;
    k.settle = async () => {};
    k._log = () => {};
    return k;
}

// ---------------------------------------------------------------------------
// §A — strict T10 (R3-01 + R3-02). Each section runs against its own fresh
// bridge; the bridge is stopped in finally so a failure cannot leak a
// server into the next section.
// ---------------------------------------------------------------------------
async function sectionT10A() {
    const b = await makeBridge();
    try {
        const st = { closeCalled: false, transportDestroyed: false };
        b.holder.factory = () => hangCloseKvm(st);
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 10000, 'T10-A open');
        const el = nowMs() - t0;
        check('T10-A1-timeout-504', r.status === 504 && r.json && r.json.error === 'open-timeout', `status=${r.status} error=${r.json && r.json.error} elapsed=${el}ms`);
        // Contract A, strict bound on the CONTRACT interval (ACK -> HTTP
        // submit, bridge timeline): T07-T02 <= 1350ms. The client-side
        // elapsed also includes the ~150ms notify-ACK gate wait (outside
        // the T10 contract), so its bound is 1650ms; the old code was
        // ~6359ms because the 504 waited out the 5000ms cleanup.
        const tlA = getTimeline(b);
        check('T10-A2-elapsed-strict-1350', tlA.T07 != null && tlA.T02 != null && (tlA.T07 - tlA.T02) <= 1350 && el <= 1650, `T07-T02=${tlA.T07 != null && tlA.T02 != null ? tlA.T07 - tlA.T02 : 'n/a'}ms client-elapsed=${el}ms (old code ~6359ms)`);
        // Causal proof: at the moment the 504 arrived, the cleanup was
        // STILL running (close() never settled) — the 504 did not wait
        // for it. The old code awaited the close, so _closeInFlight was
        // already null when its 504 arrived.
        check('T10-A3-cleanup-still-in-flight-at-504', b.bridge._closeInFlight !== null && st.closeCalled === true, `_closeInFlight=${b.bridge._closeInFlight ? 'set' : 'null'} closeCalled=${st.closeCalled}`);
        // The cleanup settles ~5000ms AFTER the 504 (the close bound), not
        // before it: T10 - T07 >= 4000ms.
        await waitFor(() => !b.bridge._closeInFlight, 12000, 'T10-A cleanup-settle');
        const tl = getTimeline(b);
        check('T10-A4-cleanup-settles-after-504', tl.T10 != null && tl.T07 != null && (tl.T10 - tl.T07) >= 4000, `T07=${tl.T07} T10=${tl.T10} T10-T07=${tl.T10 != null && tl.T07 != null ? tl.T10 - tl.T07 : 'n/a'}ms`);
        const fence = b.bridge._fence;
        check('T10-A5-fence-unknown', !!fence && fence.state === 'UNKNOWN', fence ? `state=${fence.state} proof=${fence.proof}` : 'no _fence on bridge (R3-02 not implemented)');
        const audit = readAudit(b.auditDir);
        check('T10-A6-fence-audit', audit.some((l) => l.type === 'resource-fence-determined' && l.state === 'UNKNOWN') && audit.some((l) => l.type === 'resource-fence-unknown'), 'resource-fence-determined UNKNOWN + resource-fence-unknown in audit');
    } finally { await stopBridge(b); }
}

async function sectionT10B() {
    const b = await makeBridge();
    try {
        const st = { closeCalled: false, transportDestroyed: false };
        b.holder.factory = () => hangCloseKvm(st);
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 10000, 'T10-B open');
        const el = nowMs() - t0;
        check('T10-B0-timeout-504', r.status === 504, `status=${r.status} elapsed=${el}ms`);
        await waitFor(() => !b.bridge._closeInFlight, 12000, 'T10-B cleanup-settle');
        const tl = getTimeline(b);
        check('T10-B1-deadline-exact-1200', tl.T03 != null && tl.T02 != null && (tl.T03 - tl.T02) === 1200, `T02=${tl.T02} T03=${tl.T03} T03-T02=${tl.T03 != null && tl.T02 != null ? tl.T03 - tl.T02 : 'n/a'}ms`);
        check('T10-B2-timer-deviation-100', tl.T04 != null && tl.T03 != null && (tl.T04 - tl.T03) <= 100, `T03=${tl.T03} T04=${tl.T04} T04-T03=${tl.T04 != null && tl.T03 != null ? tl.T04 - tl.T03 : 'n/a'}ms`);
        check('T10-B3-settle-to-submit-50', tl.T07 != null && tl.T05 != null && (tl.T07 - tl.T05) <= 50, `T05=${tl.T05} T07=${tl.T07} T07-T05=${tl.T07 != null && tl.T05 != null ? tl.T07 - tl.T05 : 'n/a'}ms`);
        check('T10-B4-ack-to-submit-1350', tl.T07 != null && tl.T02 != null && (tl.T07 - tl.T02) <= 1350, `T02=${tl.T02} T07=${tl.T07} T07-T02=${tl.T07 != null && tl.T02 != null ? tl.T07 - tl.T02 : 'n/a'}ms`);
        check('T10-B5-extra-cleanup-wait-0', tl.T07 != null && tl.T10 != null && tl.T07 < tl.T10 && (tl.T10 - tl.T07) >= 4000, `T07=${tl.T07} T10=${tl.T10} T10-T07=${tl.T10 != null && tl.T07 != null ? tl.T10 - tl.T07 : 'n/a'}ms (HTTP submitted before cleanup settled)`);
        check('T10-B6-abort-signal-fired', tl.T06 != null && tl.T04 != null && (tl.T06 - tl.T04) <= 50, `T04=${tl.T04} T06=${tl.T06} T06-T04=${tl.T06 != null && tl.T04 != null ? tl.T06 - tl.T04 : 'n/a'}ms`);
        check('T10-B7-ordering', tl.T01 != null && tl.T02 != null && tl.T09 != null && tl.T05 != null && tl.T01 <= tl.T02 && tl.T09 >= tl.T05, `T01=${tl.T01} T02=${tl.T02} T05=${tl.T05} T09=${tl.T09}`);
    } finally { await stopBridge(b); }
}

async function sectionT10C() {
    const b = await makeBridge();
    try {
        // Branch A: the transport IS destroyed when the deadline aborts the
        // signal (the fake's abort listener destroys it), even though
        // close() itself never settles -> FENCED -> later open allowed.
        const st = { closeCalled: false, transportDestroyed: false };
        b.holder.factory = () => makeKvm({
            connect: async ({ signal }) => {
                if (signal) signal.addEventListener('abort', () => { st.transportDestroyed = true; }, { once: true });
                return new Promise(() => {});
            },
            close: () => { st.closeCalled = true; return new Promise(() => {}); },
            isTransportDestroyed: () => st.transportDestroyed === true,
        });
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 10000, 'T10-C first open');
        const el = nowMs() - t0;
        // Strict bound on the contract interval T07-T02 (see T10-A2 note:
        // client elapsed includes the ~150ms ACK gate wait).
        const tlC = getTimeline(b);
        check('T10-C1-timeout-504-fast', r.status === 504 && tlC.T07 != null && tlC.T02 != null && (tlC.T07 - tlC.T02) <= 1350 && el <= 1650, `status=${r.status} T07-T02=${tlC.T07 != null && tlC.T02 != null ? tlC.T07 - tlC.T02 : 'n/a'}ms client-elapsed=${el}ms`);
        await waitFor(() => !b.bridge._closeInFlight, 12000, 'T10-C cleanup-settle');
        const fence = b.bridge._fence;
        check('T10-C2-fence-fenced', !!fence && fence.state === 'FENCED' && fence.proof === 'kvm-transport-destroyed-confirmed', fence ? `state=${fence.state} proof=${fence.proof}` : 'no _fence on bridge');
        b.holder.factory = () => makeKvm();
        const { r: r2, sawBackoff } = await openAfterFailureR3(b, 'T10-C reopen');
        check('T10-C3-reopen-live', isLive(r2, b) && r2.json.generation === 2, `reopen status=${r2.status} generation=${r2.json && r2.json.generation} sawBackoff=${sawBackoff}`);
    } finally { await stopBridge(b); }
}

async function sectionT10D() {
    const b = await makeBridge();
    try {
        const st = { closeCalled: false, transportDestroyed: false };
        b.holder.factory = () => hangCloseKvm(st);
        const r1 = await withTimeout(openAcked(b), 10000, 'T10-D first open');
        check('T10-D0-timeout-504', r1.status === 504, `status=${r1.status}`);
        await waitFor(() => !b.bridge._closeInFlight, 12000, 'T10-D cleanup-settle');
        const fence = b.bridge._fence;
        check('T10-D1-fence-unknown', !!fence && fence.state === 'UNKNOWN', fence ? `state=${fence.state}` : 'no _fence on bridge');
        // Same node: refused 409 with the five facts (R3-02).
        const r2 = await withTimeout(openAcked(b), 10000, 'T10-D second open same node');
        const d = (r2.json || {});
        check('T10-D2-refused-409', r2.status === 409 && r2.json && r2.json.error === 'resource-isolation-unproven', `status=${r2.status} error=${r2.json && r2.json.error}`);
        check('T10-D3-five-facts', d.sessionId === (fence && fence.sessionId) && d.generation === (fence && fence.generation) && d.nodeId === NODE && d.closeOutcome === 'timeout' && typeof d.isolationProof === 'string' && d.isolationProof.length > 0 && d.needsReview === true && typeof d.recovery === 'string' && d.recovery.length > 0,
            `sessionId=${d.sessionId} generation=${d.generation} nodeId=${d.nodeId} closeOutcome=${d.closeOutcome} proof=${d.isolationProof} needsReview=${d.needsReview}`);
        const audit = readAudit(b.auditDir);
        check('T10-D4-refusal-audit', audit.some((l) => l.type === 'session-open-refused' && l.reason === 'resource-isolation-unproven'), 'session-open-refused resource-isolation-unproven in audit');
        // Different nodeId: NOT blocked by node-1's fence — it proceeds to
        // the connect phase and times out 504 on its own deadline.
        const r3 = await withTimeout(openAcked(b, { nodeId: NODE2, token: b.tokenNode2 }), 10000, 'T10-D third open other node');
        check('T10-D5-other-node-not-blocked', r3.status === 504 && r3.json && r3.json.error === 'open-timeout', `other-node open status=${r3.status} error=${r3.json && r3.json.error} (504 by connect, not 409)`);
    } finally { await stopBridge(b); }
}

async function sectionT10E() {
    const b = await makeBridge();
    try {
        // close() settles by REJECTING -> CLEANUP_FAILED -> later open refused.
        b.holder.factory = () => makeKvm({
            connect: async () => new Promise(() => {}),
            close: async () => { await sleep(100); throw new Error('close failed: transport wedged'); },
            isTransportDestroyed: () => false,
        });
        const r1 = await withTimeout(openAcked(b), 10000, 'T10-E first open');
        check('T10-E0-timeout-504', r1.status === 504, `status=${r1.status}`);
        await waitFor(() => !b.bridge._closeInFlight, 12000, 'T10-E cleanup-settle');
        const fence = b.bridge._fence;
        check('T10-E1-fence-cleanup-failed', !!fence && fence.state === 'CLEANUP_FAILED', fence ? `state=${fence.state} proof=${fence.proof}` : 'no _fence on bridge');
        const r2 = await withTimeout(openAcked(b), 10000, 'T10-E second open');
        check('T10-E2-refused-409', r2.status === 409 && r2.json && r2.json.error === 'resource-isolation-unproven' && r2.json.closeOutcome === 'rejected', `status=${r2.status} closeOutcome=${r2.json && r2.json.closeOutcome}`);
    } finally { await stopBridge(b); }
}

async function sectionT10F() {
    const b = await makeBridge();
    try {
        const st = { closeCalled: false, transportDestroyed: false };
        b.holder.factory = () => hangCloseKvm(st);
        const r1 = await withTimeout(openAcked(b), 10000, 'T10-F first open');
        check('T10-F0-timeout-504', r1.status === 504, `status=${r1.status}`);
        // Immediate reopen while the cleanup is still in flight.
        const r2 = await withTimeout(openAcked(b), 10000, 'T10-F immediate reopen');
        const d = (r2.json || {});
        const auditF = readAudit(b.auditDir);
        const failedRow = auditF.find((l) => l.type === 'session-open-failed' && l.reason === 'open-timeout');
        check('T10-F1-closing-409', r2.status === 409 && r2.json && r2.json.error === 'session-closing' && d.resourceState === 'UNKNOWN' && d.cleanupState === 'in-flight' && d.isolationProof === null && d.sessionId === (failedRow && failedRow.sessionId) && d.generation === 1 && d.nodeId === NODE,
            `status=${r2.status} resourceState=${d.resourceState} cleanupState=${d.cleanupState} isolationProof=${d.isolationProof} sessionId=${d.sessionId}`);
        await waitFor(() => !b.bridge._closeInFlight, 12000, 'T10-F cleanup-settle');
        const r3 = await withTimeout(openAcked(b), 10000, 'T10-F reopen after settle');
        check('T10-F2-unproven-409-after-settle', r3.status === 409 && r3.json && r3.json.error === 'resource-isolation-unproven', `status=${r3.status} error=${r3.json && r3.json.error}`);
    } finally { await stopBridge(b); }
}

async function sectionT10G() {
    const b = await makeBridge();
    try {
        // close() settles LATE (6500ms, after the 5000ms race): the fence
        // is UNKNOWN at first, then upgrades to RELEASED on the late
        // settlement — and the reopen is allowed afterwards.
        b.holder.factory = () => makeKvm({
            connect: async () => new Promise(() => {}),
            close: async () => { await sleep(6500); return { ok: true }; },
            isTransportDestroyed: () => false,
        });
        const r1 = await withTimeout(openAcked(b), 10000, 'T10-G first open');
        check('T10-G0-timeout-504', r1.status === 504, `status=${r1.status}`);
        await waitFor(() => b.bridge._fence && b.bridge._fence.state === 'UNKNOWN', 12000, 'T10-G fence-unknown');
        check('T10-G1-fence-unknown-first', b.bridge._fence.state === 'UNKNOWN', `state=${b.bridge._fence.state}`);
        const r2 = await withTimeout(openAcked(b), 10000, 'T10-G reopen while unknown');
        check('T10-G2-refused-while-unknown', r2.status === 409 && r2.json && r2.json.error === 'resource-isolation-unproven', `status=${r2.status}`);
        await waitFor(() => b.bridge._fence && b.bridge._fence.state === 'RELEASED', 12000, 'T10-G fence-upgrade');
        check('T10-G3-fence-upgraded-released', b.bridge._fence.state === 'RELEASED' && b.bridge._fence.proof === 'late-kvm-close-resolved', `state=${b.bridge._fence.state} proof=${b.bridge._fence.proof}`);
        const audit = readAudit(b.auditDir);
        check('T10-G4-upgrade-audit', audit.some((l) => l.type === 'resource-fence-upgraded' && l.state === 'RELEASED'), 'resource-fence-upgraded RELEASED in audit');
        b.holder.factory = () => makeKvm();
        const { r: r3 } = await openAfterFailureR3(b, 'T10-G reopen after upgrade');
        check('T10-G5-reopen-live', isLive(r3, b), `reopen status=${r3.status}`);
    } finally { await stopBridge(b); }
}

async function sectionT10H() {
    const b = await makeBridge();
    try {
        // The old transport dies LATER (after the fence went UNKNOWN): the
        // next refused open re-probes, finds it destroyed, upgrades the
        // fence to FENCED and lets the open through.
        const st = { closeCalled: false, transportDestroyed: false };
        b.holder.factory = () => hangCloseKvm(st);
        const r1 = await withTimeout(openAcked(b), 10000, 'T10-H first open');
        check('T10-H0-timeout-504', r1.status === 504, `status=${r1.status}`);
        await waitFor(() => b.bridge._fence && b.bridge._fence.state === 'UNKNOWN', 12000, 'T10-H fence-unknown');
        const r2 = await withTimeout(openAcked(b), 10000, 'T10-H reopen while unknown');
        check('T10-H1-refused-while-unknown', r2.status === 409 && r2.json && r2.json.error === 'resource-isolation-unproven', `status=${r2.status}`);
        st.transportDestroyed = true; // the old transport dies now
        // The re-probe lets the open past the FENCE; the designed 3000ms
        // recovery-backoff (recorded when the cleanup settled, just before
        // this retry) may still apply — openAfterFailureR3 waits it out.
        // The outcome must be 504 by connect, never a 409 fence refusal.
        const { r: r3 } = await openAfterFailureR3(b, 'T10-H reopen after transport death');
        check('T10-H2-reprobe-allows-through', r3.status === 504 && r3.json && r3.json.error === 'open-timeout', `status=${r3.status} error=${r3.json && r3.json.error} (504 by connect, not 409)`);
        check('T10-H3-fence-fenced-after-reprobe', b.bridge._fence && b.bridge._fence.state === 'FENCED', `state=${b.bridge._fence && b.bridge._fence.state} proof=${b.bridge._fence && b.bridge._fence.proof}`);
    } finally { await stopBridge(b); }
}

// ---------------------------------------------------------------------------
// §B — refresh cancellation (R3-03). Unit-level: refresh() on a bare
// KvmSession prototype object, no transport.
// ---------------------------------------------------------------------------
async function expectReject(p) {
    const t0 = monoMs();
    try { const v = await p; return { rejected: false, value: v, ms: monoMs() - t0 }; }
    catch (e) { return { rejected: true, error: e, code: e && e.code, ms: monoMs() - t0 }; }
}
async function sectionRF01(b) {
    const k = makeRefreshKvm(b.KvmSession);
    const ctl = new AbortController();
    const p = k.refresh({ verifyTimeoutMs: 2000, signal: ctl.signal });
    await waitFor(() => k._refreshWaiters.length === 1, 2000, 'RF01 waiter registered');
    await sleep(50);
    ctl.abort();
    const r = await expectReject(p);
    check('RF01-abort-mid-wait', r.rejected && r.code === 'ABORT_ERR', `rejected=${r.rejected} code=${r.code}`);
    check('RF01-waiter-removed', k._refreshWaiters.length === 0, `waiters=${k._refreshWaiters.length}`);
}
async function sectionRF02(b) {
    const k = makeRefreshKvm(b.KvmSession);
    const ctl = new AbortController();
    ctl.abort(); // pre-aborted BEFORE refresh() is called
    const p = k.refresh({ verifyTimeoutMs: 5000, signal: ctl.signal });
    const r = await expectReject(p);
    check('RF02-preaborted-rejects', r.rejected && r.code === 'ABORT_ERR', `rejected=${r.rejected} code=${r.code}`);
    check('RF02-preaborted-prompt', r.ms < 500, `settled in ${r.ms}ms (must not wait out the 5000ms window)`);
    check('RF02-waiter-never-enqueued', k._refreshWaiters.length === 0, `waiters=${k._refreshWaiters.length} (baseline leaves the dead waiter queued)`);
    await sleep(150);
    check('RF02-waiter-still-absent', k._refreshWaiters.length === 0, `waiters after 150ms=${k._refreshWaiters.length}`);
}
async function sectionRF03(b) {
    const k = makeRefreshKvm(b.KvmSession);
    const p = k.refresh({ verifyTimeoutMs: 2000 });
    await waitFor(() => k._refreshWaiters.length === 1, 2000, 'RF03 waiter registered');
    resolveRefreshWaiter(k, 1);
    const v = await p;
    check('RF03-refresh-verified', v && v.verified === true && v.seq === 1, `verified=${v && v.verified} seq=${v && v.seq}`);
    check('RF03-waiter-removed', k._refreshWaiters.length === 0, `waiters=${k._refreshWaiters.length}`);
    check('RF03-slot-cleared', k._refreshInFlight === null, '_refreshInFlight cleared after settle');
}
async function sectionRF04(b) {
    // The abort-vs-registration race window is synchronous (addEventListener
    // then push, no await between them), so pre-abort is the only externally
    // triggerable form — and the same `if (!done)` guard covers it. This
    // section proves the full cleanup path for that form.
    const k = makeRefreshKvm(b.KvmSession);
    const ctl = new AbortController();
    ctl.abort();
    const p = k.refresh({ verifyTimeoutMs: 5000, signal: ctl.signal });
    const r = await expectReject(p);
    check('RF04-race-form-rejects', r.rejected && r.code === 'ABORT_ERR', `code=${r.code}`);
    check('RF04-attempt-identity', r.error && r.error.refreshAttempt && typeof r.error.refreshAttempt.attemptSeq === 'number', `attemptSeq=${r.error && r.error.refreshAttempt && r.error.refreshAttempt.attemptSeq}`);
    check('RF04-waiter-absent', k._refreshWaiters.length === 0, `waiters=${k._refreshWaiters.length}`);
    check('RF04-slot-cleared', k._refreshInFlight === null, '_refreshInFlight cleared after abort');
    check('RF04-last-error', k.lastRefreshError === 'ABORT_ERR', `lastRefreshError=${k.lastRefreshError}`);
}
async function sectionRF05(b) {
    const k = makeRefreshKvm(b.KvmSession);
    k.closed = true; // session already closed when refresh() starts
    const p = k.refresh({ verifyTimeoutMs: 2000 });
    const r = await expectReject(p);
    check('RF05-closed-rejects', r.rejected && r.code === 'SESSION_CLOSED', `rejected=${r.rejected} code=${r.code}`);
    check('RF05-waiter-removed', k._refreshWaiters.length === 0, `waiters=${k._refreshWaiters.length}`);
}
async function sectionRF06(b) {
    const k = makeRefreshKvm(b.KvmSession);
    const r1 = k.refresh({ verifyTimeoutMs: 2000 });
    const r2 = k.refresh({ verifyTimeoutMs: 2000 });
    check('RF06-shared-promise', r1 === r2, 'second concurrent refresh() returns the SAME promise');
    await waitFor(() => k._refreshWaiters.length === 1, 2000, 'RF06 waiter registered');
    check('RF06-one-waiter', k._refreshWaiters.length === 1, `waiters=${k._refreshWaiters.length} (shared attempt, one waiter)`);
    resolveRefreshWaiter(k, 1);
    const [v1, v2] = await Promise.all([r1, r2]);
    check('RF06-both-resolve', v1 && v1.verified === true && v2 && v2.verified === true, `v1=${v1 && v1.verified} v2=${v2 && v2.verified}`);
    check('RF06-waiter-removed', k._refreshWaiters.length === 0, `waiters=${k._refreshWaiters.length}`);
}
async function sectionRF07(b) {
    const k = makeRefreshKvm(b.KvmSession);
    for (let i = 1; i <= 2; i++) {
        const p = k.refresh({ verifyTimeoutMs: 2000 });
        await waitFor(() => k._refreshWaiters.length === 1, 2000, `RF07 waiter ${i}`);
        resolveRefreshWaiter(k, i);
        const v = await p;
        if (!(v && v.verified === true)) { check(`RF07-refresh${i}-verified`, false, `verified=${v && v.verified}`); return; }
        if (k._refreshWaiters.length !== 0) { check(`RF07-waiters-cleared-${i}`, false, `waiters=${k._refreshWaiters.length}`); return; }
    }
    check('RF07-two-sequential-refreshes', k._refreshAttemptSeq === 2 && k._refreshWaiters.length === 0, `attemptSeq=${k._refreshAttemptSeq} waiters=${k._refreshWaiters.length}`);
}
async function sectionRF08(b) {
    const k = makeRefreshKvm(b.KvmSession);
    // The tick's refresh (no signal) starts first and is in flight.
    const r1 = k.refresh({ verifyTimeoutMs: 3000 });
    await waitFor(() => k._refreshWaiters.length === 1, 2000, 'RF08 waiter registered');
    // The opening's refresh reuses the shared promise; its signal is NOT
    // attached to the shared attempt (documented behaviour).
    const ctl = new AbortController();
    const r2 = k.refresh({ verifyTimeoutMs: 3000, signal: ctl.signal });
    check('RF08-shared-promise', r2 === r1, 'opening refresh() reuses the in-flight shared promise');
    ctl.abort(); // abort the OPENING's signal, not the tick's refresh
    let r1Rejected = false;
    r1.then(() => {}, () => { r1Rejected = true; });
    await sleep(200);
    check('RF08-shared-survives-opening-abort', r1Rejected === false, 'shared attempt NOT rejected by the opening abort');
    resolveRefreshWaiter(k, 1);
    const [v1, v2] = await Promise.all([r1, r2]);
    check('RF08-shared-completes', v1 && v1.verified === true && v2 && v2.verified === true, `v1=${v1 && v1.verified} v2=${v2 && v2.verified}`);
    check('RF08-waiter-removed', k._refreshWaiters.length === 0, `waiters=${k._refreshWaiters.length}`);
    // settleInitialFrame with an aborted signal returns promptly even while
    // a shared refresh is in flight, and does not disturb it.
    const k2 = makeRefreshKvm(b.KvmSession);
    k2.tiles = new Map([['0,0', {}]]);
    k2._lastTileMono = 0;
    const r3 = k2.refresh({ verifyTimeoutMs: 3000 });
    await waitFor(() => k2._refreshWaiters.length === 1, 2000, 'RF08 second waiter registered');
    const ctl2 = new AbortController();
    ctl2.abort();
    const t0 = monoMs();
    const r = await expectReject(k2.settleInitialFrame({ signal: ctl2.signal, timeoutMs: 5000 }));
    check('RF08-settle-aborted-prompt', r.rejected && r.code === 'ABORT_ERR' && r.ms < 500, `rejected=${r.rejected} code=${r.code} ms=${r.ms}`);
    let r3Rejected = false;
    r3.then(() => {}, () => { r3Rejected = true; });
    await sleep(100);
    check('RF08-settle-abort-leaves-shared', r3Rejected === false, 'shared refresh still pending after settleInitialFrame abort');
    resolveRefreshWaiter(k2, 1);
    const v3 = await r3;
    check('RF08-shared-completes-after-settle-abort', v3 && v3.verified === true, `verified=${v3 && v3.verified}`);
}

// ---------------------------------------------------------------------------
// §C — late-result isolation (R3-05): the new session B must be live BEFORE
// the old opening A's late result arrives, and the late result must not
// touch B. The late delay is 6000ms so B (live ~4400ms after the first
// 504, past the 3000ms backoff) is safely ahead of it.
// ---------------------------------------------------------------------------
async function sectionLATEA() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(6000); return { ok: true }; } });
        const t0 = monoMs();
        const r1 = await withTimeout(openAcked(b), 10000, 'LATE-A first open');
        check('LATE-A1-first-504', r1.status === 504, `status=${r1.status}`);
        const failedRow = readAudit(b.auditDir).find((l) => l.type === 'session-open-failed' && l.reason === 'open-timeout');
        const idA = failedRow && failedRow.sessionId;
        b.holder.factory = () => makeKvm();
        const { r: r2 } = await openAfterFailureR3(b, 'LATE-A second open');
        const tLiveMono = monoMs();
        check('LATE-A2-second-live', isLive(r2, b), `second open status=${r2.status}`);
        const idB = r2.json && r2.json.sessionId;
        await waitFor(() => readAudit(b.auditDir).some((l) => l.type === 'late-connect-result'), 8000, 'LATE-A late arrival');
        const tl = getTimeline(b);
        check('LATE-A3-live-before-late', tl.T13 != null && tLiveMono < tl.T13, `T12(live, mono)=${tLiveMono} T13(late arrival, mono)=${tl.T13} (B live before A late result)`);
        check('LATE-A4-late-audit', readAudit(b.auditDir).some((l) => l.type === 'late-connect-result' && l.sessionId === idA && l.outcome === 'connected'), 'late-connect-result for A in audit');
        check('LATE-A5-new-session-live', b.bridge.session && b.bridge.session.id === idB && b.bridge.session.state === 'live', `current session=${b.bridge.session && b.bridge.session.id} state=${b.bridge.session && b.bridge.session.state}`);
        const snap = await httpReq(b.sock, 'GET', '/session/' + idB + '/snapshot', { token: b.token });
        check('LATE-A6-new-session-serves', snap.status === 200, `snapshot on new session status=${snap.status}`);
    } finally { await stopBridge(b); }
}
async function sectionLATEB() {
    let unhandled = 0;
    const onUnhandled = () => { unhandled++; };
    process.on('unhandledRejection', onUnhandled);
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(6000); const e = new Error('late failure'); e.name = 'Error'; throw e; } });
        const r1 = await withTimeout(openAcked(b), 10000, 'LATE-B first open');
        check('LATE-B1-first-504', r1.status === 504, `status=${r1.status}`);
        b.holder.factory = () => makeKvm();
        const { r: r2 } = await openAfterFailureR3(b, 'LATE-B second open');
        check('LATE-B2-second-live', isLive(r2, b), `second open status=${r2.status}`);
        const idB = r2.json && r2.json.sessionId;
        await waitFor(() => readAudit(b.auditDir).some((l) => l.type === 'late-connect-result'), 8000, 'LATE-B late arrival');
        check('LATE-B3-no-unhandled-rejection', unhandled === 0, `unhandledRejection count=${unhandled}`);
        check('LATE-B4-new-session-live', b.bridge.session && b.bridge.session.id === idB && b.bridge.session.state === 'live', `current session=${b.bridge.session && b.bridge.session.id} state=${b.bridge.session && b.bridge.session.state}`);
    } finally {
        await stopBridge(b);
        process.removeListener('unhandledRejection', onUnhandled);
    }
}
async function sectionLATEC() {
    const b = await makeBridge();
    try {
        let oldOpts = null;
        b.holder.factory = (opts) => { const k = makeKvm({ connect: async () => { await sleep(6000); return { ok: true }; } }); oldOpts = opts; return k; };
        const r1 = await withTimeout(openAcked(b), 10000, 'LATE-C first open');
        check('LATE-C0-first-504', r1.status === 504, `status=${r1.status}`);
        b.holder.factory = () => makeKvm();
        const { r: r2 } = await openAfterFailureR3(b, 'LATE-C second open');
        check('LATE-C1-second-live', isLive(r2, b), `second open status=${r2.status}`);
        const idB = r2.json && r2.json.sessionId;
        // Spy on B's replay recorders: the old callbacks must never reach them.
        let frameSpy = 0, actionSpy = 0;
        const rep = b.bridge.session.replay;
        const origFrame = rep.recordFrame.bind(rep);
        const origAction = rep.recordAction.bind(rep);
        rep.recordFrame = (...a) => { frameSpy++; return origFrame(...a); };
        rep.recordAction = (...a) => { actionSpy++; return origAction(...a); };
        await waitFor(() => readAudit(b.auditDir).some((l) => l.type === 'late-connect-result'), 8000, 'LATE-C late arrival');
        oldOpts.onTile({ changed: true, x: 0, y: 0, hash: 'deadbeef', jpeg: Buffer.alloc(10) });
        oldOpts.onEvent({ ev: 'late-event' });
        await sleep(200);
        check('LATE-C2-new-session-live', b.bridge.session && b.bridge.session.id === idB && b.bridge.session.state === 'live', `current session=${b.bridge.session && b.bridge.session.id} state=${b.bridge.session && b.bridge.session.state}`);
        check('LATE-C3-no-old-frame-recorded', frameSpy === 0, `recordFrame calls from old callback: ${frameSpy}`);
        check('LATE-C4-no-old-action-recorded', actionSpy === 0, `recordAction calls from old callback: ${actionSpy}`);
        const snap = await httpReq(b.sock, 'GET', '/session/' + idB + '/snapshot', { token: b.token });
        check('LATE-C5-new-session-serves', snap.status === 200, `snapshot on new session status=${snap.status}`);
    } finally { await stopBridge(b); }
}

// ---------------------------------------------------------------------------
// §D — real revocation (R3-06). No tokens.js change: the bridge re-verifies
// the request-scoped plaintext token at the live-grant point.
// ---------------------------------------------------------------------------
async function sectionREVA() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(800); return { ok: true }; } });
        const p = openAcked(b, { token: b.token });
        await sleep(400); // connect still in flight
        b.bridge.tokens.revoke(b.tokenId); // real TokenStore.revoke, mid-open
        const r = await withTimeout(p, 10000, 'REV-A open');
        check('REV-A1-revoked-403', r.status === 403 && r.json && r.json.error === 'authorization-revoked', `status=${r.status} error=${r.json && r.json.error}`);
        check('REV-A2-no-observe-token', !r.json || !r.json.observeToken, 'no observe token issued for a revoked grant');
        check('REV-A3-session-null', b.bridge.session === null, 'session null after revoked grant');
        check('REV-A4-revocation-audit', readAudit(b.auditDir).some((l) => l.type === 'session-open-failed' && l.reason === 'authorization-revoked'), 'session-open-failed authorization-revoked in audit');
        // REV-B: the revocation must NOT count as a health failure — a
        // second, still-valid token opens live IMMEDIATELY (no 503 backoff).
        b.holder.factory = () => makeKvm();
        const r2 = await withTimeout(openAcked(b, { token: b.token2 }), 10000, 'REV-B second token open');
        check('REV-B1-other-token-live', isLive(r2, b), `second-token open status=${r2.status} (must be 200 live, not 503 backoff)`);
        check('REV-B2-second-token-identity', r2.json && b.bridge.session && b.bridge.session.tokenId === b.token2Id, `session tokenId=${b.bridge.session && b.bridge.session.tokenId} expected ${b.token2Id}`);
    } finally { await stopBridge(b); }
}
async function sectionREVC() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(800); return { ok: true }; } });
        const r = await withTimeout(openAcked(b, { token: b.token }), 10000, 'REV-C open');
        check('REV-C1-control-live', isLive(r, b), `open status=${r.status}`);
        check('REV-C2-observe-token-issued', r.json && typeof r.json.observeToken === 'string' && r.json.observeToken.length > 0, 'observe token issued when nothing is revoked');
    } finally { await stopBridge(b); }
}

// ---------------------------------------------------------------------------
// §E — real background tick (R3-07). keepTick: the bridge's 10s interval
// is NOT cleared; the sections prove a real tick fired during the run.
// ---------------------------------------------------------------------------
async function sectionTICKA() {
    const b = await makeBridge({ keepTick: true });
    try {
        let tickCount = 0;
        const origTick = b.bridge._tick.bind(b.bridge);
        b.bridge._tick = (...a) => { tickCount++; return origTick(...a); };
        const st = { closeCalled: false, transportDestroyed: false };
        b.holder.factory = () => hangCloseKvm(st);
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 10000, 'TICK-A open');
        const el = nowMs() - t0;
        // Strict bound on the contract interval T07-T02 (see T10-A2 note:
        // client elapsed includes the ~150ms ACK gate wait).
        const tlT = getTimeline(b);
        check('TICK-A1-504-fast-with-tick', r.status === 504 && tlT.T07 != null && tlT.T02 != null && (tlT.T07 - tlT.T02) <= 1350 && el <= 1650, `status=${r.status} T07-T02=${tlT.T07 != null && tlT.T02 != null ? tlT.T07 - tlT.T02 : 'n/a'}ms client-elapsed=${el}ms (real 10s tick running)`);
        await waitFor(() => tickCount >= 1, 15000, 'TICK-A tick fired');
        check('TICK-A2-real-tick-fired', tickCount >= 1, `tickCount=${tickCount}`);
        check('TICK-A3-session-null-after-tick', b.bridge.session === null, 'session still null after a real tick ran');
    } finally { await stopBridge(b); }
}
async function sectionTICKB() {
    const b = await makeBridge({ keepTick: true });
    try {
        let tickCount = 0;
        const origTick = b.bridge._tick.bind(b.bridge);
        b.bridge._tick = (...a) => { tickCount++; return origTick(...a); };
        // Slow-close fake: connect hangs, close resolves fast -> fence
        // RELEASED after the 504, so the reopen reaches the recovery gate
        // (not the fence) and the backoff is observable.
        b.holder.factory = () => makeKvm({
            connect: async () => new Promise(() => {}),
            close: async () => { await sleep(200); return { ok: true }; },
        });
        const r1 = await withTimeout(openAcked(b), 10000, 'TICK-B first open');
        check('TICK-B0-504-fast', r1.status === 504 && r1.json && r1.json.error === 'open-timeout', `status=${r1.status}`);
        await waitFor(() => !b.bridge._closeInFlight, 12000, 'TICK-B cleanup-settle');
        check('TICK-B1-fence-released', b.bridge._fence && b.bridge._fence.state === 'RELEASED', `state=${b.bridge._fence && b.bridge._fence.state}`);
        b.holder.factory = () => makeKvm();
        const r2 = await withTimeout(openAcked(b), 10000, 'TICK-B immediate reopen');
        check('TICK-B2-backoff-retained', r2.status === 503 && r2.json && r2.json.error === 'recovery-backoff' && r2.json.retryAfterMs > 0 && r2.json.retryAfterMs <= 3000, `status=${r2.status} retryAfterMs=${r2.json && r2.json.retryAfterMs}`);
        await sleep((r2.json.retryAfterMs || 3000) + 250);
        const r3 = await withTimeout(openAcked(b), 10000, 'TICK-B reopen after backoff');
        check('TICK-B3-reopen-live', isLive(r3, b), `status=${r3.status}`);
        const idB = r3.json && r3.json.sessionId;
        await waitFor(() => tickCount >= 1, 15000, 'TICK-B tick fired');
        check('TICK-B4-real-tick-fired', tickCount >= 1, `tickCount=${tickCount}`);
        check('TICK-B5-live-session-survives-tick', b.bridge.session && b.bridge.session.id === idB && b.bridge.session.state === 'live', `session=${b.bridge.session && b.bridge.session.id} state=${b.bridge.session && b.bridge.session.state}`);
    } finally { await stopBridge(b); }
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------
(async () => {
    // §B sections share one bridge (they only need the KvmSession class);
    // it is created once, used for the class, and stopped at the end.
    const rfBridge = await makeBridge();
    const sections = [
        ['T10-A', sectionT10A], ['T10-B', sectionT10B], ['T10-C', sectionT10C],
        ['T10-D', sectionT10D], ['T10-E', sectionT10E], ['T10-F', sectionT10F],
        ['T10-G', sectionT10G], ['T10-H', sectionT10H],
        ['RF01', (async () => sectionRF01(rfBridge))], ['RF02', (async () => sectionRF02(rfBridge))],
        ['RF03', (async () => sectionRF03(rfBridge))], ['RF04', (async () => sectionRF04(rfBridge))],
        ['RF05', (async () => sectionRF05(rfBridge))], ['RF06', (async () => sectionRF06(rfBridge))],
        ['RF07', (async () => sectionRF07(rfBridge))], ['RF08', (async () => sectionRF08(rfBridge))],
        ['LATE-A', sectionLATEA], ['LATE-B', sectionLATEB], ['LATE-C', sectionLATEC],
        ['REV-A', sectionREVA], ['REV-C', sectionREVC],
        ['TICK-A', sectionTICKA], ['TICK-B', sectionTICKB],
    ];
    const itemResult = {};
    for (const [name, fn] of sections) {
        const before = FAILED.length;
        try { await fn(); } catch (e) {
            FAIL++;
            FAILED.push(name + '-harness');
            console.log(`[FAIL] ${name}-harness — ${e && e.stack ? e.stack.split('\n')[0] : e}`);
        }
        itemResult[name] = FAILED.length === before ? 'PASS' : 'FAIL';
    }
    await stopBridge(rfBridge);
    console.log('\n=== MG09-R3 strict suite ===');
    for (const [name] of sections) console.log(`${name}: ${itemResult[name]}`);
    console.log(`checks: PASS=${PASS} FAIL=${FAIL} total=${PASS + FAIL}`);
    if (FAILED.length) console.log('failed checks: ' + FAILED.join(', '));
    const result = { candidate: CANDIDATE, items: itemResult, pass: PASS, fail: FAIL, failedChecks: FAILED, at: new Date().toISOString() };
    fs.writeFileSync(path.join(process.cwd(), 'mg09-r3-strict-result.json'), JSON.stringify(result, null, 2));
    process.exit(FAIL === 0 ? 0 : 1);
})().catch((e) => { console.error('[HARNESS-ERROR]', e && e.stack ? e.stack : e); process.exit(2); });
