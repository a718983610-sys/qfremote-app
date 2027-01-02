// MG-09 rework 2 — dual-layer deadline re-verification (REV.2 §3/§5).
//
// NEW file (white-listed by REV.2 §9 as "新增专项测试"). It re-verifies
// the T27b fix: the bridge's _routeOpen must answer 504 open-timeout at
// the absolute deadline even when the kvm's connect() ignores the abort
// signal and never returns, while the actual abort chain (layer 1) is
// preserved and late results never touch the settled session.
//
// Harness notes: the config keys, token creation (TokenStore.generate),
// Bearer auth, node whitelist and in-process ACK follow
// test-gap-d-crossline.cjs exactly, so this suite runs the same bridge
// the frozen oracle runs.
//
// Coverage (REV.2 §3.1/§5.1/§5.2, MG09-R2-T01..T12, plus X01):
//   T01  connect ignores signal + never returns -> 504 at deadline, no permanent opening
//   T02  signal-responding connect -> actual abort fires (layer 1 preserved), 504
//   T03  late success after timeout -> session stays null, input refused
//   T04  late reject after timeout -> consumed, zero unhandled rejections, bridge reusable
//   T05  boundary competition -> success before deadline 200; success after deadline 504, single settlement
//   T06  cancel vs timeout competition -> mid-open close returns 409 promptly, exactly one session-closed audit
//   T07  revoke vs late success -> close wins, late success does not regain control
//   T08  new legal open after timeout -> 200 (no permanent 409)
//   T09  old callback after new session -> new session untouched
//   T10  cleanup function hangs -> HTTP settlement still bounded (504 within deadline + close bound)
//   T11  repeated hang/close/reopen (3 cycles) -> identical behaviour, no timer/listener leak
//   T12  normal path + safety gates intact -> healthy open 200, snapshot 200, /text 403, /mouse 409, no-ACK 503
//   X01  (supplementary, E01) settleInitialFrame hangs -> same absolute deadline settles 504
//
// The frozen oracle test-gap-d-crossline.cjs is NOT touched by this file.
//
// R3 ADAPTATION (2026-12-07, MG-09 rework 3; see ORACLE-CHANGE-NOTE.md in
// the exec dir): openAfterFailure now also waits out 409 session-closing
// (R3-01 decoupled the 504 from the cleanup, so a reopen right after a 504
// meets the in-flight cleanup guard) and returns 409
// resource-isolation-unproven at once (R3-02 terminal fence refusal). T10's
// reopen expectation changed from "reopen live" to "reopen refused 409"
// because this section's fake (close() never settles, no transport-destroyed
// proof) leaves the fence UNKNOWN — fail-closed per R3-02. The T10 504
// assertions, including the `el < 12000` bound, are UNCHANGED; the strict
// 1350ms bound lives only in the new R3 suite test-mg09-rework3-strict.cjs.
// Exit: 0 all checks pass / 1 any check fails / 2 harness error.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => Date.now();
const NODE = 'node//TESTNODE12345678';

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
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mg09r2-'));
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
    return { run, src, Bridge, TokenStore };
}
async function makeBridge() {
    const { run, src, Bridge, TokenStore } = buildRun();
    const tmp = path.join(run, 'work');
    fs.mkdirSync(tmp, { recursive: true });
    const secretPath = path.join(tmp, 'secret.json');
    fs.writeFileSync(secretPath, JSON.stringify({ user: 'testsvc', pass: 'testpass-not-a-real-secret' }), { mode: 0o600 });
    const cfg = {
        sockPath: process.platform === 'win32'
            ? '\\\\.\\pipe\\qfr-mg09r2-' + process.pid + '-' + Math.random().toString(36).slice(2)
            : path.join(tmp, 'bridge.sock'), tcpPort: 0,
        tokensPath: path.join(tmp, 'tokens.json'), auditDir: path.join(tmp, 'audit'),
        outboxPath: path.join(tmp, 'outbox.jsonl'), acksPath: path.join(tmp, 'acks.jsonl'),
        replayDir: path.join(tmp, 'replays'), secretStorePath: secretPath,
        disabledPath: path.join(tmp, 'DISABLED'), coolingPath: path.join(tmp, 'COOLING'),
        whitelist: [NODE], controlEnabled: true, ackTimeoutMs: 5000, ackPollMs: 50,
        requireOpenAck: true, enforceRecoveryGate: true,
        openHardTimeoutMs: 1200, // unified absolute deadline for _routeOpen (matches T27b)
    };
    // Mutable factory holder: sections switch the fake kvm between scenarios
    // on the same bridge; the constructor dep still goes through the real
    // this.kvmFactory path. The default fake carries a real InputChannel
    // (GAP-D fixture standard) so input routes go through the real gates.
    const { InputChannel } = require(path.join(src, 'kvm.js'));
    DefaultInputChannel = InputChannel; // all temp copies carry identical kvm.js
    const holder = { factory: () => makeKvm({}, InputChannel) };
    const bridge = new Bridge(cfg, { kvmFactory: (opts) => holder.factory(opts) });
    await bridge.start();
    clearInterval(bridge._timer); // deterministic: no background health tick
    const tok = TokenStore.generate('assistant');
    bridge.tokens.add(tok.record);
    const { migrateIssuedToken } = require(path.join(src, 'bridge-grant.js'));
    const moved = migrateIssuedToken(bridge.tokens, { id: tok.record.id, nodeId: NODE });
    if (!moved.ok) throw new Error('fixture token was not migrated: ' + moved.code);
    return { bridge, tmp, run, sock: cfg.sockPath, auditDir: cfg.auditDir, token: tok.plaintext, holder };
}
async function stopBridge(b) {
    try { if (b.bridge) await b.bridge.stop(); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.dirname(b.run), { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// HTTP helpers. Token goes in the Authorization Bearer header (as in the
// GAP-D suite). agent:false so sockets close promptly — keeps the T11
// handle-count measurement clean.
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
async function openAcked(b) {
    const p = httpReq(b.sock, 'POST', '/session/open', { token: b.token, body: { nodeId: NODE } });
    // A slow HTTP read may enqueue the request after 150ms. Keep the
    // simulated owner polling until the response. Leave the real ACK
    // timeout, connect deadline and all timing assertions unchanged.
    const owner = setInterval(() => {
        for (const ev of b.bridge.outbox.pending()) b.bridge.outbox.ack(ev.eventId, 'test-owner');
    }, 150);
    try { return await p; } finally { clearInterval(owner); }
}
async function openNoAck(b) {
    return httpReq(b.sock, 'POST', '/session/open', { token: b.token, body: { nodeId: NODE } });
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

// ---------------------------------------------------------------------------
// Fake kvm factory. Contract-complete healthy fake (GAP-D fixture standard):
// generation bind (setSessionGeneration/sessionGeneration), full snapshot
// and healthSnapshot shapes, real InputChannel, screenState/waitChange.
// Per-section overrides replace connect/close/settleInitialFrame as the
// scenario requires; overrides receive the same (overrides, InputChannel)
// signature via the holder.
// ---------------------------------------------------------------------------
// The InputChannel class from the most recent makeBridge temp copy; all
// temp copies carry byte-identical kvm.js, so section factories that call
// makeKvm(overrides) without an explicit class still get a working channel.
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
function withTimeout(promise, ms, label) {
    let timer = null;
    const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('test-wait-timeout: ' + label)), ms); });
    return Promise.race([promise.finally(() => clearTimeout(timer)), t]);
}
// The open success response carries no `status` field: live == HTTP 200 +
// ok + sessionId + the bridge's session in state 'live'.
function isLive(r, b) {
    return r.status === 200 && r.json && r.json.ok === true && !!r.json.sessionId
        && b.bridge.session && b.bridge.session.state === 'live';
}
// Reopen after a failure: the bridge records one recovery failure for
// 'open-timeout' (HEALTH_FAILURE_REASONS, P3 ruling §7.3), so the next open
// inside the first backoff window (3000ms) is refused 503 recovery-backoff
// BY DESIGN — not a permanent 409. Wait out the reported retryAfterMs and
// retry once; the final outcome must be a live session. Returns
// { r, sawBackoff, sawClosing, retryAfterMs } so sections can record the refusal.
//
// R3 adaptation (2026-12-07, rework 3, ORACLE-CHANGE-NOTE.md): R3-01
// decoupled the 504 from the cleanup, so a reopen issued right after a 504
// now meets 409 session-closing while the cleanup is still in flight —
// wait for _closeInFlight to clear, then retry. A 409
// resource-isolation-unproven is a terminal fence refusal for that nodeId
// (R3-02): return it at once, never blind-retry it.
async function openAfterFailure(b, label) {
    let r = await withTimeout(openAcked(b), 10000, label + ' first');
    let sawBackoff = false;
    let sawClosing = false;
    let retryAfterMs = null;
    for (let i = 0; i < 4; i++) {
        if (r.status === 409 && r.json && r.json.error === 'session-closing') {
            sawClosing = true;
            const t0 = Date.now();
            while (b.bridge._closeInFlight && Date.now() - t0 < 12000) await sleep(50);
            r = await withTimeout(openAcked(b), 10000, label + ' retry-after-closing');
            continue;
        }
        if (r.status === 503 && r.json && r.json.error === 'recovery-backoff') {
            sawBackoff = true;
            retryAfterMs = r.json.retryAfterMs || 3000;
            await sleep(retryAfterMs + 250);
            r = await withTimeout(openAcked(b), 10000, label + ' retry');
            continue;
        }
        break;
    }
    return { r, sawBackoff, sawClosing, retryAfterMs };
}

// ---------------------------------------------------------------------------
// Sections. Each runs against its own fresh bridge; the bridge is stopped
// in finally so a failure cannot leak a server into the next section.
// ---------------------------------------------------------------------------
async function sectionT01() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => new Promise(() => {}) }); // ignores signal, never returns
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 10000, 'T01 open');
        const el = nowMs() - t0;
        check('T01-timeout-504', r.status === 504 && r.json && r.json.error === 'open-timeout', `status=${r.status} error=${r.json && r.json.error} elapsed=${el}ms`);
        check('T01-session-null', b.bridge.session === null, `session=${b.bridge.session && b.bridge.session.id}`);
        check('T01-elapsed-bounded', el >= 900 && el <= 4000, `elapsed=${el}ms (deadline 1200ms)`);
        check('T01-bridge-still-responsive', (await httpReq(b.sock, 'GET', '/status', { token: b.token })).status === 200, 'GET /status 200 after timeout');
    } finally { await stopBridge(b); }
}

async function sectionT02() {
    const b = await makeBridge();
    try {
        let abortedSeen = false;
        b.holder.factory = () => makeKvm({
            connect: async ({ signal }) => new Promise((_, reject) => {
                signal.addEventListener('abort', () => {
                    abortedSeen = true;
                    const e = new Error('aborted by signal');
                    e.name = 'AbortError'; e.code = 'ABORT_ERR';
                    reject(e);
                }, { once: true });
            }),
        });
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 10000, 'T02 open');
        const el = nowMs() - t0;
        check('T02-timeout-504', r.status === 504 && r.json && r.json.error === 'open-timeout', `status=${r.status} elapsed=${el}ms`);
        check('T02-signal-abort-fired', abortedSeen === true, 'fake connect observed the abort signal (layer 1 actual abort preserved)');
        check('T02-elapsed-at-deadline', el >= 900 && el <= 4000, `elapsed=${el}ms (deadline 1200ms)`);
        check('T02-session-null', b.bridge.session === null, 'opening fully torn down');
    } finally { await stopBridge(b); }
}

async function sectionT03() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({
            connect: async () => { await sleep(2500); return { ok: true }; }, // late success, past the 1200ms deadline
        });
        const p = openAcked(b);
        const r = await withTimeout(p, 10000, 'T03 open');
        check('T03-timeout-504', r.status === 504 && r.json && r.json.error === 'open-timeout', `status=${r.status}`);
        const oldId = b.bridge.session ? b.bridge.session.id : null;
        await sleep(2000); // let the late success arrive (2500ms after connect start)
        check('T03-late-success-no-restore', b.bridge.session === null, 'session still null after late connect success');
        const snap = await httpReq(b.sock, 'GET', '/session/' + (oldId || 'none') + '/snapshot', { token: b.token });
        check('T03-input-refused-after-timeout', snap.status === 404 || snap.status === 409, `snapshot on dead session status=${snap.status}`);
    } finally { await stopBridge(b); }
}

async function sectionT04() {
    let unhandled = 0;
    const onUnhandled = () => { unhandled++; };
    process.on('unhandledRejection', onUnhandled);
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({
            connect: async () => { await sleep(2500); const e = new Error('late failure'); e.name = 'Error'; throw e; }, // late reject, past the deadline
        });
        const r = await withTimeout(openAcked(b), 10000, 'T04 open');
        check('T04-timeout-504', r.status === 504 && r.json && r.json.error === 'open-timeout', `status=${r.status}`);
        await sleep(2000); // let the late rejection arrive and be consumed
        check('T04-no-unhandled-rejection', unhandled === 0, `unhandledRejection count=${unhandled}`);
        check('T04-session-null', b.bridge.session === null, 'session null after late reject consumed');
        // Bridge still usable afterwards (after the designed backoff).
        b.holder.factory = () => makeKvm();
        const { r: r2, sawBackoff } = await openAfterFailure(b, 'T04 reopen');
        check('T04-bridge-reusable', isLive(r2, b), `reopen status=${r2.status} sawBackoff=${sawBackoff}`);
    } finally {
        await stopBridge(b);
        process.removeListener('unhandledRejection', onUnhandled);
    }
}

async function sectionT05() {
    const b = await makeBridge();
    try {
        // (a) success before the deadline wins -> 200 live.
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(600); return { ok: true }; } });
        const rA = await withTimeout(openAcked(b), 10000, 'T05a open');
        check('T05a-success-before-deadline-200', isLive(rA, b), `status=${rA.status}`);
        const closeA = await httpReq(b.sock, 'POST', '/session/' + rA.json.sessionId + '/close', { token: b.token });
        check('T05a-close-200', closeA.status === 200, `close status=${closeA.status}`);
        // (b) success after the deadline loses -> 504, and the late success settles nothing.
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(1800); return { ok: true }; } });
        const t0 = nowMs();
        const rB = await withTimeout(openAcked(b), 10000, 'T05b open');
        const elB = nowMs() - t0;
        check('T05b-success-after-deadline-504', rB.status === 504 && rB.json && rB.json.error === 'open-timeout', `status=${rB.status} elapsed=${elB}ms`);
        await sleep(1500); // let the late success arrive
        check('T05b-single-settlement', b.bridge.session === null, 'session still null after late success (settled exactly once)');
    } finally { await stopBridge(b); }
}

async function sectionT06() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => new Promise(() => {}) }); // hangs forever
        const p = openAcked(b);
        await sleep(450); // ACK done (~150ms), connect hanging
        const id = b.bridge.session && b.bridge.session.id;
        check('T06-opening-in-flight', !!id, `opening session id=${id}`);
        const t0 = nowMs();
        const closeRes = await httpReq(b.sock, 'POST', '/session/' + id + '/close', { token: b.token });
        check('T06-close-route-200', closeRes.status === 200, `close status=${closeRes.status}`);
        const r = await withTimeout(p, 5000, 'T06 open');
        const el = nowMs() - t0;
        check('T06-cancel-409-prompt', r.status === 409 && r.json && r.json.error === 'session-replaced', `open status=${r.status} error=${r.json && r.json.error} elapsed-after-close=${el}ms`);
        check('T06-elapsed-bounded', el < 3000, `elapsed-after-close=${el}ms (must not wait for the 1200ms deadline or the hanging connect)`);
        check('T06-session-null', b.bridge.session === null, 'session null after cancel');
        const audit = readAudit(b.auditDir);
        const closed = audit.filter((l) => l.type === 'session-closed' && l.sessionId === id);
        const opened = audit.filter((l) => l.type === 'session-opened' && l.sessionId === id);
        check('T06-single-terminal-audit', closed.length === 1, `session-closed records for ${id}: ${closed.length}`);
        check('T06-never-opened', opened.length === 0, `session-opened records for ${id}: ${opened.length}`);
    } finally { await stopBridge(b); }
}

async function sectionT07() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(2500); return { ok: true }; } }); // late success
        const p = openAcked(b);
        await sleep(450);
        const id1 = b.bridge.session && b.bridge.session.id;
        const closeRes = await httpReq(b.sock, 'POST', '/session/' + id1 + '/close', { token: b.token });
        check('T07-close-route-200', closeRes.status === 200, `close status=${closeRes.status}`);
        const r = await withTimeout(p, 5000, 'T07 open');
        check('T07-cancel-409', r.status === 409 && r.json && r.json.error === 'session-replaced', `open status=${r.status}`);
        await sleep(2600); // let the late success arrive
        check('T07-late-success-no-resurrect', b.bridge.session === null, 'session still null after late success');
        // A fresh legal open afterwards gets a new identity, not the revoked one.
        b.holder.factory = () => makeKvm();
        const r2 = await withTimeout(openAcked(b), 10000, 'T07 reopen');
        check('T07-reopen-new-identity', r2.status === 200 && r2.json && r2.json.sessionId && r2.json.sessionId !== id1, `reopen status=${r2.status} id=${r2.json && r2.json.sessionId} (old ${id1})`);
    } finally { await stopBridge(b); }
}

async function sectionT08() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => new Promise(() => {}) });
        const r1 = await withTimeout(openAcked(b), 10000, 'T08 first open');
        check('T08-first-timeout-504', r1.status === 504, `first open status=${r1.status}`);
        check('T08-session-null', b.bridge.session === null, 'session null after timeout');
        b.holder.factory = () => makeKvm();
        const { r: r2, sawBackoff } = await openAfterFailure(b, 'T08 second open');
        check('T08-second-open-200', isLive(r2, b), `second open status=${r2.status} sawBackoff=${sawBackoff} (no permanent 409)`);
    } finally { await stopBridge(b); }
}

async function sectionT09() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({ connect: async () => { await sleep(2500); return { ok: true }; } });
        const r1 = await withTimeout(openAcked(b), 10000, 'T09 first open');
        check('T09-first-timeout-504', r1.status === 504, `first open status=${r1.status}`);
        b.holder.factory = () => makeKvm();
        const { r: r2, sawBackoff } = await openAfterFailure(b, 'T09 second open');
        check('T09-second-open-200', isLive(r2, b), `second open status=${r2.status} sawBackoff=${sawBackoff}`);
        const id2 = r2.json.sessionId;
        await sleep(2200); // let the FIRST kvm's late success arrive
        check('T09-new-session-untouched', b.bridge.session && b.bridge.session.id === id2 && b.bridge.session.state === 'live', `current session id=${b.bridge.session && b.bridge.session.id} (expected ${id2}) state=${b.bridge.session && b.bridge.session.state}`);
        const snap = await httpReq(b.sock, 'GET', '/session/' + id2 + '/snapshot', { token: b.token });
        check('T09-new-session-still-serves', snap.status === 200, `snapshot on new session status=${snap.status}`);
        const audit = readAudit(b.auditDir);
        const closed2 = audit.filter((l) => l.type === 'session-closed' && l.sessionId === id2);
        check('T09-no-close-audit-for-new-session', closed2.length === 0, `session-closed records for new session: ${closed2.length}`);
    } finally { await stopBridge(b); }
}

async function sectionT10() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({
            connect: async () => new Promise(() => {}), // hangs forever
            close: async () => new Promise(() => {}),   // cleanup hangs forever
        });
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 20000, 'T10 open');
        const el = nowMs() - t0;
        check('T10-timeout-504-despite-hung-cleanup', r.status === 504 && r.json && r.json.error === 'open-timeout', `status=${r.status} elapsed=${el}ms`);
        // Deadline 1200ms + close bound 5000ms (default closeTimeoutMs) = ~6200ms worst case.
        // (Bound unchanged by the R3 adaptation: the strict 1350ms bound lives
        // only in the new R3 suite, per ruling §7.3.)
        check('T10-settlement-bounded', el < 12000, `elapsed=${el}ms (deadline 1200ms + close bound 5000ms)`);
        check('T10-session-null', b.bridge.session === null, 'session null after bounded cleanup');
        // R3 adaptation (2026-12-07, ORACLE-CHANGE-NOTE.md): the old
        // "bridge reusable after a hung cleanup" expectation is SUPERSEDED
        // by the R3-02 fence contract. This fake's close() never settles
        // and it offers no transport-destroyed proof, so the fence stays
        // UNKNOWN and a reopen for the same node MUST be refused 409
        // (fail-closed), not granted live. Reusability after a hung cleanup
        // is now proven only when isolation is proven — FENCED (R3 suite
        // T10-C), late close settlement (T10-G), or re-probe (T10-H).
        b.holder.factory = () => makeKvm();
        const { r: r2, sawBackoff, sawClosing } = await openAfterFailure(b, 'T10 reopen');
        check('T10-bridge-refuses-unproven-reopen', r2.status === 409 && r2.json && r2.json.error === 'resource-isolation-unproven', `reopen status=${r2.status} error=${r2.json && r2.json.error} sawBackoff=${sawBackoff} sawClosing=${sawClosing} (fail-closed: fence UNKNOWN)`);
        check('T10-fence-detail', r2.json && r2.json.closeOutcome === 'timeout' && typeof r2.json.isolationProof === 'string' && r2.json.isolationProof.length > 0 && r2.json.needsReview === true, `closeOutcome=${r2.json && r2.json.closeOutcome} proof=${r2.json && r2.json.isolationProof} needsReview=${r2.json && r2.json.needsReview}`);
    } finally { await stopBridge(b); }
}

async function sectionT11() {
    // One fresh bridge per cycle: the recovery gate caps 3 failures per
    // node per 10-min window on a single bridge (3rd failure -> needsReview,
    // retryAfterMs up to the full window), so 3 hang-opens on ONE bridge
    // cannot all be followed by a quick healthy open. The leak under test
    // is per-open timers/listeners in this process, which fresh bridges
    // still exercise (3 hang-opens + 3 healthy opens + 3 closes).
    const handles0 = process._getActiveHandles().length;
    let cyclesOk = true;
    const notes = [];
    for (let i = 1; i <= 3; i++) {
        const b = await makeBridge();
        try {
            b.holder.factory = () => makeKvm({ connect: async () => new Promise(() => {}) });
            const r1 = await withTimeout(openAcked(b), 10000, `T11 cycle ${i} hang-open`);
            if (!(r1.status === 504)) { cyclesOk = false; console.log(`[FAIL] T11-cycle${i}-504 — status=${r1.status}`); }
            if (b.bridge.session !== null) { cyclesOk = false; console.log(`[FAIL] T11-cycle${i}-null — session not null`); }
            b.holder.factory = () => makeKvm();
            const { r: r2, sawBackoff } = await openAfterFailure(b, `T11 cycle ${i} healthy-open`);
            if (!isLive(r2, b)) { cyclesOk = false; console.log(`[FAIL] T11-cycle${i}-200 — status=${r2.status} sawBackoff=${sawBackoff}`); }
            const c = await httpReq(b.sock, 'POST', '/session/' + (r2.json && r2.json.sessionId) + '/close', { token: b.token });
            if (!(c.status === 200 && b.bridge.session === null)) { cyclesOk = false; console.log(`[FAIL] T11-cycle${i}-close — close status=${c.status}`); }
            notes.push(`cycle${i}: hang504, backoff=${sawBackoff}, live200, close200`);
            await sleep(300); // let sockets drain before the handle count
        } finally { await stopBridge(b); }
    }
    check('T11-three-cycles-identical', cyclesOk, '3x (hang 504 -> healthy 200 -> close 200 -> null) all behaved the same; ' + notes.join('; '));
    const handles1 = process._getActiveHandles().length;
    check('T11-no-handle-leak', handles1 - handles0 <= 2, `active handles before=${handles0} after 3 cycles=${handles1} (delta ${handles1 - handles0}, bound 2)`);
}

async function sectionT12() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm();
        const r = await withTimeout(openAcked(b), 10000, 'T12 open');
        check('T12-healthy-open-200', isLive(r, b), `open status=${r.status}`);
        const id = r.json.sessionId;
        const snap = await httpReq(b.sock, 'GET', '/session/' + id + '/snapshot', { token: b.token });
        check('T12-snapshot-200', snap.status === 200, `snapshot status=${snap.status}`);
        const textBody = 'hi';
        const textHash = require('crypto').createHash('sha256').update(Buffer.from(textBody, 'utf8')).digest('hex');
        const text = await httpReq(b.sock, 'POST', '/session/' + id + '/text', { token: b.token, body: { text: textBody, sha256: textHash } });
        check('T12-text-sent', text.status === 200 && text.json && text.json.ok === true && text.json.scalars === 2 && text.json.bodyIncluded === false, `text status=${text.status} error=${text.json && text.json.error}`);
        const bad = await httpReq(b.sock, 'POST', '/session/' + id + '/text', { token: b.token, body: { text: textBody, sha256: 'ab'.repeat(32) } });
        check('T12-text-bad-hash', bad.status === 400 && bad.json && bad.json.error === 'HASH_MISMATCH', `bad text status=${bad.status}`);
        const mouse = await httpReq(b.sock, 'POST', '/session/' + id + '/mouse', { token: b.token, body: { x: 10, y: 10 } });
        // The fake's healthSnapshot reports VERIFIED + ctrl/relay connected,
        // so input is available and the real input gates accept the mouse
        // (200). (The R11 wiring run returned 409 because the REAL kvm's
        // health was UNKNOWN with input unavailable — same gate, different
        // health input.) A 502 here would mean no input channel.
        check('T12-mouse-200', mouse.status === 200, `mouse status=${mouse.status} error=${mouse.json && mouse.json.error}`);
        const closeRes = await httpReq(b.sock, 'POST', '/session/' + id + '/close', { token: b.token });
        check('T12-close-200', closeRes.status === 200, `close status=${closeRes.status}`);
    } finally { await stopBridge(b); }
    // No-ACK open must still hit the ACK gate (503) on a fresh bridge.
    const b2 = await makeBridge();
    try {
        b2.holder.factory = () => makeKvm();
        const r = await withTimeout(openNoAck(b2), 10000, 'T12 no-ack open');
        check('T12-no-ack-503', r.status === 503 && r.json && r.json.error === 'notify-ack-required', `no-ack open status=${r.status} error=${r.json && r.json.error}`);
    } finally { await stopBridge(b2); }
}

async function sectionX01() {
    const b = await makeBridge();
    try {
        b.holder.factory = () => makeKvm({
            settleInitialFrame: async () => new Promise(() => {}), // frame wait hangs forever
        });
        const t0 = nowMs();
        const r = await withTimeout(openAcked(b), 10000, 'X01 open');
        const el = nowMs() - t0;
        check('X01-frame-wait-timeout-504', r.status === 504 && r.json && r.json.error === 'open-timeout', `status=${r.status} elapsed=${el}ms`);
        check('X01-elapsed-bounded', el >= 900 && el <= 4000, `elapsed=${el}ms (same absolute deadline 1200ms)`);
        check('X01-session-null', b.bridge.session === null, 'session null after frame-wait timeout');
    } finally { await stopBridge(b); }
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------
(async () => {
    const sections = [
        ['T01', sectionT01], ['T02', sectionT02], ['T03', sectionT03],
        ['T04', sectionT04], ['T05', sectionT05], ['T06', sectionT06],
        ['T07', sectionT07], ['T08', sectionT08], ['T09', sectionT09],
        ['T10', sectionT10], ['T11', sectionT11], ['T12', sectionT12],
        ['X01', sectionX01],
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
    console.log('\n=== MG09-R2 timeout suite ===');
    for (const [name] of sections) console.log(`${name}: ${itemResult[name]}`);
    console.log(`checks: PASS=${PASS} FAIL=${FAIL} total=${PASS + FAIL}`);
    if (FAILED.length) console.log('failed checks: ' + FAILED.join(', '));
    const result = { candidate: CANDIDATE, items: itemResult, pass: PASS, fail: FAIL, failedChecks: FAILED, at: new Date().toISOString() };
    fs.writeFileSync(path.join(process.cwd(), 'mg09-r2-timeout-result.json'), JSON.stringify(result, null, 2));
    process.exit(FAIL === 0 ? 0 : 1);
})().catch((e) => { console.error('[HARNESS-ERROR]', e && e.stack ? e.stack : e); process.exit(2); });
