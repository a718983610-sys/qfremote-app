'use strict';
// IN-TREE COPY (MG-09 rework line B, ruling QFR-300-BATCH4-MG09-REWORK-20261207-001 §6.3).
// Original: ~/workspace/qfremote/bridge-freeze-20261204/gaps-remediation-20261204/GAP-D-unified/tests/test-gap-d-crossline.cjs
// Original SHA-256: 7cfc0778d5c8b3c83a181ad43518449ff0a5bec0ab4c482556c28e6ada043e44 (31,228 B).
// Path adaptations only (assertions unchanged, none removed):
//   A1. CANDIDATE: '../candidate' -> '../src' (the in-tree source dir; the four
//       support modules tokens/audit/notify/replay are now real modules in src/).
//   A2. SUPPORT_SRC removed: buildRun(srcDir, supportDir=srcDir) copies
//       CAND_FILES from srcDir and SUPPORT from supportDir (default srcDir).
//       The old GAP-A harness stub dir is no longer consulted. The OLD
//       (impl-merged) comparison leg is built with buildRun(OLD, CANDIDATE):
//       the same real in-tree support modules serve both legs, so the leg
//       compares old vs new bridge behaviour only (as the original did
//       with one shared harness for both legs).
//   A3. CAND_FILES drops 'bridge-config-live.json': it is not in this tree
//       (G-5 live-config gap, recorded as remaining, out of this round's scope).
//       bridge.js / config.js never require that file (config loads
//       /opt/qfremote-bridge/bridge-config.json with safe defaults).
//   A4. OLD (impl-merged comparison leg): env GAPD_OLD_CANDIDATE, else
//       search upward from this file for bridge-freeze-20261204/
//       impl-merged/merged (depth-independent). Coordinator fix 2026-12-07:
//       the six-'..' form only worked from a 7-level-deep worktree
//       (line-b/wt); from wt-rework it resolved to a nonexistent
//       ~/workspace/bridge-freeze-20261204/... and the harness exited 2.
//       If the dir or its bridge.js is missing the harness exits 2 with a
//       clear error instead of silently skipping the comparison leg.
//   A5. No assertion, timeout, or scenario logic was changed. check() count
//       is identical to the original (verified by diff + run output).
// GAP-D cross-line tests on the UNIFIED candidate (UG-T25..T28 + UG-F04
// injection + UG-T28 comparison leg). Ruling
// QFR-300-BRIDGE-GAPS-SUPPLEMENT-20261204-001 §20.2: at least one real
// combination chain (real Bridge + real KvmSession + real InputChannel +
// real WsClient modules; only the outermost MeshCentral socket is a
// synthetic fake). No live, no staging, no network beyond loopback/UDS.
// Exit 0 = all PASS; exit 1 = any FAIL; exit 2 = harness error.
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const HERE = __dirname;
const CANDIDATE = path.resolve(HERE, '..', 'src'); // A1
// A4: depth-independent OLD resolution (see header comment).
function resolveOldDir() {
    if (process.env.GAPD_OLD_CANDIDATE) return process.env.GAPD_OLD_CANDIDATE;
    let dir = HERE;
    for (let i = 0; i < 12; i++) {
        const cand = path.join(dir, 'bridge-freeze-20261204', 'impl-merged', 'merged');
        if (fs.existsSync(path.join(cand, 'bridge.js'))) return cand;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return path.join(os.homedir(), 'workspace', 'qfremote', 'bridge-freeze-20261204', 'impl-merged', 'merged');
}
const OLD = resolveOldDir(); // A4
const CAND_FILES = ['bridge.js', 'kvm.js', 'ws-client.js', 'config.js', 'frame-assembler.js', 'mc-session.js', 'qfcore-channel.js']; // A3: no bridge-config-live.json (G-5)
const SUPPORT = ['tokens.js', 'audit.js', 'notify.js', 'replay.js'];

function buildRun(srcDir, supportDir) { // A2: support defaults to srcDir
    supportDir = supportDir || srcDir;
    const run = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-run-'));
    if (srcDir === CANDIDATE) {
        fs.copyFileSync(path.join(srcDir, 'connect-session.js'), path.join(run, 'connect-session.js'));
        // candidate bridge.js requires ./session-channels (added after 1c444aa);
        // old leg does not have it, so copy candidate-only like connect-session.
        fs.copyFileSync(path.join(srcDir, 'session-channels.js'), path.join(run, 'session-channels.js'));
        fs.copyFileSync(path.join(srcDir, 'bridge-grant.js'), path.join(run, 'bridge-grant.js'));
        fs.copyFileSync(path.join(srcDir, 'stream-bridge.js'), path.join(run, 'stream-bridge.js'));
        for (const f of ['direct-lane.js', 'ai-fast-routes.js', 'fast-lane-gate.js', 'fast-session.js', 'frame-plane.js', 'open-failure.js', 'session-queue.js']) {
            fs.copyFileSync(path.join(srcDir, f), path.join(run, f));
        }
    }
    for (const f of CAND_FILES) fs.copyFileSync(path.join(srcDir, f), path.join(run, f));
    for (const f of SUPPORT) {
        const p = path.join(supportDir, f);
        if (fs.existsSync(p)) fs.copyFileSync(p, path.join(run, f));
    }
    return run;
}
if (!fs.existsSync(path.join(CANDIDATE, 'bridge.js'))) { console.error('HARNESS ERROR: candidate src missing: ' + CANDIDATE); process.exit(2); }
if (!fs.existsSync(path.join(OLD, 'bridge.js'))) { console.error('HARNESS ERROR: impl-merged comparison dir missing: ' + OLD + ' (set GAPD_OLD_CANDIDATE)'); process.exit(2); }
for (const f of SUPPORT) { if (!fs.existsSync(path.join(CANDIDATE, f))) { console.error('HARNESS ERROR: support module missing in candidate src: ' + f); process.exit(2); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(id, cond, detail) {
    if (cond) { pass++; console.log('[PASS] ' + id + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('[FAIL] ' + id + ' :: ' + (detail || '')); }
}
function httpReq(sockPath, method, urlPath, { token, body } = {}) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const headers = {};
        if (token) headers.Authorization = 'Bearer ' + token;
        if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
        const req = http.request({ socketPath: sockPath, method, path: urlPath, headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const buf = Buffer.concat(chunks);
                let parsed = null;
                try { parsed = JSON.parse(buf.toString('utf8')); } catch (e) { /* non-JSON */ }
                resolve({ status: res.statusCode, headers: res.headers, body: buf, json: parsed });
            });
        });
        req.on('error', reject);
        if (data) req.write(data);
        req.end();
    });
}
function httpStream(sockPath, urlPath, { token } = {}) {
    return new Promise((resolve, reject) => {
        const headers = {};
        if (token) headers.Authorization = 'Bearer ' + token;
        const req = http.request({ socketPath: sockPath, method: 'GET', path: urlPath, headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
        req.end();
    });
}
const NODE = 'node//TESTNODE12345678';
function baseCfg(tmp, extra = {}) {
    const secretPath = path.join(tmp, 'secret.json');
    fs.writeFileSync(secretPath, JSON.stringify({ user: 'testsvc', pass: 'testpass-not-a-real-secret' }), { mode: 0o600 });
    return {
        sockPath: process.platform === 'win32'
            ? '\\\\.\\pipe\\qfr-gapd-' + process.pid + '-' + Math.random().toString(36).slice(2)
            : path.join(tmp, 'bridge.sock'), tcpPort: 0,
        tokensPath: path.join(tmp, 'tokens.json'), auditDir: path.join(tmp, 'audit'),
        outboxPath: path.join(tmp, 'outbox.jsonl'), acksPath: path.join(tmp, 'acks.jsonl'),
        replayDir: path.join(tmp, 'replays'), secretStorePath: secretPath,
        disabledPath: path.join(tmp, 'DISABLED'), coolingPath: path.join(tmp, 'COOLING'),
        whitelist: [NODE], controlEnabled: true, ackTimeoutMs: 5000, ackPollMs: 50,
        requireOpenAck: true, enforceRecoveryGate: true,
        ...extra,
    };
}
async function openAcked(bridge, token, nodeId = NODE) {
    const p = httpReq(bridge.cfg.sockPath, 'POST', '/session/open', { token, body: { nodeId } });
    await sleep(150);
    for (const ev of bridge.outbox.pending()) bridge.outbox.ack(ev.eventId, 'test-owner');
    return p;
}
// Contract-complete healthy fake KVM (GAP-D fixture standard).
function makeHealthyKvm(hooks = {}, runDir = null) {
    let boundGen = null;
    const sent = [];
    let input = { beforeFlush: null };
    if (runDir) {
        const { InputChannel } = require(path.join(runDir, 'kvm.js'));
        input = new InputChannel((buf) => { sent.push(Buffer.from(buf)); return { sendResult: 'SENT_ACCEPTED' }; },
            { throttleMs: 10, screenW: 1920, screenH: 1080 });
    }
    const kvm = {
        screenW: 1920, screenH: 1080, closed: false, relay: { closed: false },
        input, inputLocked: false,
        get sessionGeneration() { return boundGen; },
        setSessionGeneration(n) { boundGen = n; return boundGen; },
        connect: async () => { if (hooks.connectFails) throw new Error('fake-connect-failed'); if (hooks.connectHang) return new Promise(() => {}); },
        settleInitialFrame: async () => {},
        healthSnapshot: () => (typeof hooks.healthSnapshotFn === 'function' ? hooks.healthSnapshotFn(boundGen) : ({
            rttMisses: 0, ctrlConnected: true, relayConnected: true,
            rttDeathEnabled: false, inputPausedByHealth: false, rttQualification: 'VERIFIED', closeReason: null,
        })),
        snapshot: () => (typeof hooks.snapshotFn === 'function' ? hooks.snapshotFn(boundGen) : ({
            jpeg: Buffer.from('fakejpeg-bytes'), hash: 'a'.repeat(64),
            frameComplete: true, frameFresh: true, stale: false, width: 1920, height: 1080,
            desktopHealth: 'HEALTHY', consecutiveRefreshFailures: 0,
            sessionGeneration: boundGen,
        })),
        refresh: async () => (typeof hooks.refreshFn === 'function' ? hooks.refreshFn() : ({ verified: true })),
        close: async () => { kvm.closed = true; },
        screenState: () => 'desktop',
        waitChange: async () => null,
        _sent: sent,
    };
    return kvm;
}
function makeBridge(run, cfg, kvmFactory) {
    const { Bridge } = require(path.join(run, 'bridge.js'));
    const { TokenStore } = require(path.join(run, 'tokens.js'));
    const bridge = new Bridge(cfg, { kvmFactory });
    bridge.start();
    clearInterval(bridge._timer);
    const tok = TokenStore.generate('assistant');
    bridge.tokens.add(tok.record);
    if (typeof bridge.tokens.bindNode === 'function') {
        const { migrateIssuedToken } = require(path.join(run, 'bridge-grant.js'));
        const moved = migrateIssuedToken(bridge.tokens, { id: tok.record.id, nodeId: NODE });
        if (!moved.ok) throw new Error('fixture token was not migrated: ' + moved.code);
    }
    return { bridge, token: tok.plaintext };
}

async function main() {
    const RUN = buildRun(CANDIDATE);
    const { VK } = require(path.join(RUN, 'kvm.js'));

    // ============ UG-T27a: no ACK -> open refused, KVM never created ============
    {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-t27a-'));
        let factoryCalls = 0;
        const { bridge, token } = makeBridge(RUN, baseCfg(tmp, { ackTimeoutMs: 1000 }), () => { factoryCalls++; return makeHealthyKvm({}, RUN); });
        try {
            const r = await httpReq(bridge.cfg.sockPath, 'POST', '/session/open', { token, body: { nodeId: NODE } });
            check('T27a-no-ack-open-refused-503', r.status === 503 && r.json && r.json.error === 'notify-ack-required',
                'status=' + r.status + ' err=' + String(r.json && r.json.error));
            check('T27a-kvm-never-created', factoryCalls === 0, 'factoryCalls=' + factoryCalls);
            check('T27a-no-session', bridge.session === null, '');
        } finally { await bridge.stop(); }
    }

    // ============ UG-T27b: ACK ok but connect hangs -> hard deadline cancels ============
    {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-t27b-'));
        const { bridge, token } = makeBridge(RUN, baseCfg(tmp, { openHardTimeoutMs: 1200 }), () => makeHealthyKvm({ connectHang: true }, RUN));
        try {
            const r = await openAcked(bridge, token);
            check('T27b-hanging-connect-open-timeout', r.status === 504 && r.json && r.json.error === 'open-timeout',
                'status=' + r.status + ' err=' + String(r.json && r.json.error));
            check('T27b-session-not-live', bridge.session === null, 'session=' + String(bridge.session && bridge.session.state));
        } finally { await bridge.stop(); }
    }

    // ============ UG-T25: untrusted frames refused on snapshot / 304 / MJPEG ============
    {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-t25-'));
        const hooks = {};
        const { bridge, token } = makeBridge(RUN, baseCfg(tmp), () => makeHealthyKvm(hooks, RUN));
        try {
            const r = await openAcked(bridge, token);
            assert.strictEqual(r.status, 200, 'open: ' + JSON.stringify(r.json));
            const sid = r.json.sessionId;
            const obs = r.json.observeToken;
            // (a) foreign-generation frame -> 409, no JPEG bytes served
            hooks.snapshotFn = (g) => ({ jpeg: Buffer.from('FOREIGN-FRAME-BYTES'), hash: 'b'.repeat(64), frameComplete: true, frameFresh: true, stale: false, width: 1920, height: 1080, desktopHealth: 'HEALTHY', consecutiveRefreshFailures: 0, sessionGeneration: 999 });
            const sa = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/snapshot', { token });
            check('T25a-foreign-frame-409', sa.status === 409 && sa.json && sa.json.error === 'generation-mismatch',
                'status=' + sa.status + ' err=' + String(sa.json && sa.json.error));
            check('T25a-no-jpeg-served', !sa.body.includes(Buffer.from('FOREIGN-FRAME-BYTES')), '');
            check('T25a-session-survives', bridge.session !== null && bridge.session.state === 'live', '');
            // (b) stale frame -> not served (503 desktop-degraded after refresh backoff/failure), no JPEG bytes
            let refreshCalls = 0;
            hooks.refreshFn = () => { refreshCalls++; return { verified: false, sendResult: 'NOT_SENT_CLOSED', error: 'fake-refresh-refused' }; };
            hooks.snapshotFn = (g) => ({ jpeg: Buffer.from('STALE-FRAME-BYTES'), hash: 'c'.repeat(64), frameComplete: true, frameFresh: false, stale: true, width: 1920, height: 1080, desktopHealth: 'STALE', consecutiveRefreshFailures: refreshCalls, sessionGeneration: g });
            const sb1 = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/snapshot', { token });
            const sb2 = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/snapshot', { token });
            const staleStatuses = [sb1.status, sb2.status];
            check('T25b-stale-frame-never-served', staleStatuses.every((s) => s === 502 || s === 503)
                && !sb1.body.includes(Buffer.from('STALE-FRAME-BYTES')) && !sb2.body.includes(Buffer.from('STALE-FRAME-BYTES')),
                'statuses=' + staleStatuses.join(',') + ' refreshCalls=' + refreshCalls);
            // (c) hash-304 must not confirm a stale frame
            const sc = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/snapshot?hash=' + 'c'.repeat(64), { token });
            check('T25c-no-304-for-stale', sc.status !== 304, 'status=' + sc.status);
            // (d) MJPEG observe stream with stale frames: ends with JSON note, zero JPEG parts
            hooks.snapshotFn = (g) => ({ jpeg: Buffer.from('STALE-FRAME-BYTES'), hash: 'c'.repeat(64), frameComplete: true, frameFresh: false, stale: true, width: 1920, height: 1080, desktopHealth: 'STALE', consecutiveRefreshFailures: 0, sessionGeneration: g });
            const sd = await httpStream(bridge.cfg.sockPath, '/observe/' + obs + '/stream');
            const bodyStr = sd.body.toString('latin1');
            check('T25d-mjpeg-no-jpeg-parts', !bodyStr.includes('image/jpeg') && !sd.body.includes(Buffer.from('STALE-FRAME-BYTES')),
                'bytes=' + sd.body.length);
            check('T25d-mjpeg-note-or-empty', bodyStr.includes('stale') || bodyStr.includes('note') || sd.body.length === 0,
                'body-head=' + bodyStr.slice(0, 120).replace(/\r?\n/g, ' '));
            hooks.snapshotFn = null; hooks.refreshFn = null;
        } finally { await bridge.stop(); }
    }

    // ============ UG-T26: lease must not outlive health failure / missing health ============
    {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-t26-'));
        const hooks = {};
        const { bridge, token } = makeBridge(RUN, baseCfg(tmp), () => makeHealthyKvm(hooks, RUN));
        try {
            const r = await openAcked(bridge, token);
            assert.strictEqual(r.status, 200, 'open: ' + JSON.stringify(r.json));
            const sid = r.json.sessionId;
            const lr = await httpReq(bridge.cfg.sockPath, 'POST', '/session/' + sid + '/lease', { token, body: { reason: 'diagnostics', taskId: 'gapd-t26', leaseMs: 600000 } });
            check('T26-lease-created', lr.status === 200, 'status=' + lr.status + ' ' + JSON.stringify(lr.json));
            // health turns DEAD (3 RTT misses, death gate enabled) -> tick closes, lease dies with session
            hooks.healthSnapshotFn = () => ({ rttMisses: 3, ctrlConnected: true, relayConnected: true, rttDeathEnabled: true, inputPausedByHealth: true, rttQualification: 'VERIFIED', closeReason: null });
            bridge._tick();
            await sleep(50);
            check('T26a-dead-health-closes-session', bridge.session === null, 'session=' + String(bridge.session && bridge.session.state));
            const lg = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/lease', { token });
            check('T26a-lease-gone-with-session', lg.status === 404, 'status=' + lg.status);
        } finally { await bridge.stop(); }
    }
    {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-t26b-'));
        const hooks = {}; // healthy at first; producer removed after the lease exists
        const { bridge, token } = makeBridge(RUN, baseCfg(tmp), () => makeHealthyKvm(hooks, RUN));
        try {
            const r = await openAcked(bridge, token);
            assert.strictEqual(r.status, 200, 'open: ' + JSON.stringify(r.json));
            const sid = r.json.sessionId;
            const lr = await httpReq(bridge.cfg.sockPath, 'POST', '/session/' + sid + '/lease', { token, body: { reason: 'diagnostics', taskId: 'gapd-t26b', leaseMs: 60000 } });
            assert.strictEqual(lr.status, 200, 'lease: ' + JSON.stringify(lr.json));
            const sess = bridge.session;
            hooks.healthSnapshotFn = () => undefined; // health producer disappears
            hooks.snapshotFn = (g) => ({ jpeg: Buffer.from('fakejpeg-bytes'), hash: 'd'.repeat(64), frameComplete: true, width: 1920, height: 1080, sessionGeneration: g }); // freshness-unknown frame (no frameFresh/stale fields, P3 T07 shape)
            const before = sess.lastEffectiveActivityMono;
            const sr = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/snapshot', { token });
            check('T26b-unknown-health-snapshot-no-renew', sess.lastEffectiveActivityMono === before,
                'status=' + sr.status + ' activity unchanged=' + String(sess.lastEffectiveActivityMono === before));
            const lr2 = await httpReq(bridge.cfg.sockPath, 'POST', '/session/' + sid + '/lease', { token, body: { reason: 'diagnostics', taskId: 'gapd-t26b', leaseMs: 60000 } });
            check('T26b-lease-renewal-refused-without-health', lr2.status === 503 && lr2.json && lr2.json.error === 'lease-health-unqualified',
                'status=' + lr2.status + ' err=' + String(lr2.json && lr2.json.error));
            // move past lease expiry; tick must close with lease-expired despite the snapshot traffic
            sess.lease.expiresAtMono = 1;
            bridge._tick();
            await sleep(50);
            check('T26b-lease-expiry-still-closes', bridge.session === null, '');
        } finally { await bridge.stop(); }
    }

    // ============ UG-F04: close while a send is unsettled ============
    {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-f04-'));
        const hooks = {};
        const kvmRef = {};
        const { bridge, token } = makeBridge(RUN, baseCfg(tmp), () => {
            const kvm = makeHealthyKvm(hooks, RUN);
            const { InputChannel } = require(path.join(RUN, 'kvm.js'));
            const parked = new Set();
            let sendCalls = 0;
            const send = () => { sendCalls++; return new Promise((res) => { const rel = () => { parked.delete(rel); res({ sendResult: 'SENT_ACCEPTED' }); }; parked.add(rel); }); };
            kvm.input = new InputChannel(send, { throttleMs: 10, screenW: 1920, screenH: 1080 });
            kvm._releaseSend = () => { for (const rel of [...parked]) rel(); };
            kvm._sendParked = () => parked.size > 0;
            kvm._sendCalls = () => sendCalls;
            kvmRef.kvm = kvm;
            return kvm;
        });
        try {
            const r = await openAcked(bridge, token);
            assert.strictEqual(r.status, 200, 'open: ' + JSON.stringify(r.json));
            const sid = r.json.sessionId;
            const sess = bridge.session;
            const batchP = bridge._enqueueInput(sess, [{ kind: 'combo', modifiers: [], vk: 65, counter: 'key' }, { kind: 'combo', modifiers: [], vk: 66, counter: 'key' }], kvmRef.kvm)
                .then((v) => ({ settled: true, v })).catch((e) => ({ settled: true, err: String(e && e.message || e) }));
            // wait until step 1 is actually parked inside the unsettled send
            const dl = Date.now() + 3000;
            while (Date.now() < dl && !kvmRef.kvm._sendParked()) await sleep(20);
            check('F04-send-entered-and-unsettled', kvmRef.kvm._sendParked() === true, '');
            const closeP = bridge._closeSession('test-f04-close', sess).then(() => 'closed');
            const closeRes = await Promise.race([closeP, sleep(3000).then(() => 'close-hung')]);
            check('F04-close-completes-despite-unsettled-send', closeRes === 'closed', 'close=' + closeRes);
            // release every parked send (incl. abort-sweep frames) until the batch settles
            let batchRes = { settled: false };
            const dl2 = Date.now() + 3000;
            while (Date.now() < dl2) {
                kvmRef.kvm._releaseSend();
                const rr = await Promise.race([batchP, sleep(60).then(() => null)]);
                if (rr) { batchRes = rr; break; }
            }
            check('F04-batch-settles-after-release', batchRes.settled === true, JSON.stringify(batchRes).slice(0, 160));
            check('F04-no-fake-success', !batchRes.v || (batchRes.v.outcome !== 'OK' && batchRes.v.outcome !== 'SENT_UNCONFIRMED'),
                'outcome=' + String(batchRes.v && batchRes.v.outcome) + ' sendCalls=' + kvmRef.kvm._sendCalls());
            void sid;
        } finally { await bridge.stop(); }
    }

    // ============ UG-T28 chain leg: real Bridge + real KvmSession + real InputChannel (synthetic outermost socket only) ============
    {
        const RUN2 = buildRun(CANDIDATE);
        const mc = require(path.join(RUN2, 'mc-session.js'));
        const ctrlFakes = [], relayFakes = [];
        const makeFakeWs = (name) => ({
            name, sentTexts: [], sentBinaries: [], onmessage: null, onclose: null, closed: false,
            sendText(s) { this.sentTexts.push(String(s)); return Promise.resolve({ status: 'SENT_ACCEPTED' }); },
            sendBinary(buf) { this.sentBinaries.push(Buffer.from(buf)); return Promise.resolve({ status: 'SENT_ACCEPTED' }); },
            close() { if (this.closed) return; this.closed = true; if (typeof this.onclose === 'function') this.onclose(); },
            getStats() { return { id: 'fake-' + name, readyState: this.closed ? 3 : 1, closed: this.closed, queuedBytes: 0, pongMisses: 0, lastPongAt: null, pingPending: false, drainWaiters: 0 }; },
            deliverText(s) { if (typeof this.onmessage === 'function') this.onmessage(s, false); },
            deliverBinary(buf) { if (typeof this.onmessage === 'function') this.onmessage(buf, true); },
        });
        mc.login = async () => ({ jar: new Map([['xid', 'x']]), cookieHeader: 'xid=x' });
        mc.connectControl = async () => { const ws = makeFakeWs('ctrl'); ctrlFakes.push(ws); return ws; };
        mc.connectRelay = async () => { const ws = makeFakeWs('relay'); relayFakes.push(ws); return ws; };
        const { KvmSession } = require(path.join(RUN2, 'kvm.js'));
        const tileFrame = (x, y, jpeg) => {
            const size = 8 + jpeg.length;
            return Buffer.concat([Buffer.from([0, 3, (size >> 8) & 0xff, size & 0xff, (x >> 8) & 0xff, x & 0xff, (y >> 8) & 0xff, y & 0xff]), jpeg]);
        };
        const cmd7Frame = (w, h) => Buffer.from([0, 7, 0, 8, (w >> 8) & 0xff, w & 0xff, (h >> 8) & 0xff, h & 0xff]);
        const JPEG_BIG = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) % 251));
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-chain-'));
        let chainKvm = null;
        const { bridge, token } = makeBridge(RUN2, baseCfg(tmp), (opts) => {
            chainKvm = new KvmSession({ nodeid: opts.nodeid, creds: opts.creds || { user: 'u', pass: 'p' }, onTile: opts.onTile, onEvent: opts.onEvent, onFullFrame: opts.onFullFrame, getInputEpoch: opts.getInputEpoch, rttIntervalMs: 300, rttResponseTimeoutMs: 2000 });
            return chainKvm;
        });
        try {
            const openP = openAcked(bridge, token);
            // pump the MeshCentral handshake deterministically
            const waitFor = async (pred, what) => {
                const dl = Date.now() + 8000;
                while (Date.now() < dl) { if (pred()) return; await sleep(20); }
                throw new Error('handshake timeout: ' + what);
            };
            await waitFor(() => ctrlFakes.length > 0, 'ctrl created');
            const ctrl = ctrlFakes[ctrlFakes.length - 1];
            await waitFor(() => ctrl.sentTexts.some((s) => s.includes('authcookie')), 'authcookie');
            ctrl.deliverText(JSON.stringify({ action: 'authcookie', cookie: 'c', rcookie: 'r' }));
            await waitFor(() => ctrl.sentTexts.some((s) => s.includes('"nodes"')), 'nodes');
            ctrl.deliverText(JSON.stringify({ action: 'nodes', nodes: { mesh1: [{ _id: NODE }] } }));
            await waitFor(() => relayFakes.length > 0 && chainKvm && chainKvm.relay && typeof chainKvm.relay.onmessage === 'function', 'relay wired');
            const relay = relayFakes[relayFakes.length - 1];
            relay.deliverText('c');
            relay.deliverBinary(cmd7Frame(1024, 768));
            // frame pump: settleInitialFrame issues a refresh and waits for a NEW
            // full frame after it; keep feeding alternating (0,0) tiles until open settles
            const JPEG_BIG2 = Buffer.from(JPEG_BIG); JPEG_BIG2[123] = (JPEG_BIG2[123] + 1) % 251;
            let pumpFlip = false;
            const pump = setInterval(() => { pumpFlip = !pumpFlip; relay.deliverBinary(tileFrame(0, 0, pumpFlip ? JPEG_BIG : JPEG_BIG2)); }, 250);
            const r = await openP;
            clearInterval(pump);
            check('T28chain-open-200-with-generation', r.status === 200 && Number.isInteger(r.json && r.json.generation) && r.json.generation >= 1,
                'status=' + r.status + ' gen=' + String(r.json && r.json.generation) + ' body=' + JSON.stringify(r.json));
            const sid = r.json.sessionId;
            check('T28chain-real-kvm-bound', chainKvm.sessionGeneration === r.json.generation && chainKvm.input !== null,
                'mirror=' + String(chainKvm.sessionGeneration));
            // feed a real desktop tile through the fake relay -> frame assembler -> snapshot
            relay.deliverBinary(tileFrame(0, 0, JPEG_BIG));
            let snap = null;
            for (let i = 0; i < 30; i++) {
                snap = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/snapshot', { token });
                if (snap.status === 200) break;
                await sleep(250);
            }
            check('T28chain-snapshot-serves-fed-frame', snap.status === 200 && snap.body.includes(JPEG_BIG.slice(0, 64)),
                'status=' + snap.status + ' bytes=' + snap.body.length);
            // RTT echo pump: answer every probe with its exact time (protocol-shaped reply)
            const answered = new Set();
            const echoPump = setInterval(() => {
                for (const s of relay.sentTexts) {
                    try {
                        const m = JSON.parse(s);
                        if (m && m.type === 'rtt' && typeof m.time === 'number' && !answered.has(m.time)) {
                            answered.add(m.time);
                            relay.deliverText(JSON.stringify({ ctrlChannel: 102938, type: 'rtt', time: m.time }));
                        }
                    } catch (e) { /* not JSON */ }
                }
            }, 80);
            await sleep(900); // >= 2 probe rounds answered
            const hs = chainKvm.healthSnapshot();
            check('T28chain-rtt-replies-matched', hs.rttMisses === 0 && hs.rttReplySessionMatch === true,
                'misses=' + String(hs.rttMisses) + ' match=' + String(hs.rttReplySessionMatch));
            check('T28chain-rtt-qualification-stays-unverified', hs.rttQualification === 'UNVERIFIED',
                'qualification=' + String(hs.rttQualification) + ' (U-7 OPEN by design)');
            // real input attempt: the nine-item gate must refuse while transport
            // health cannot reach HEALTHY (U-7). This is the documented U-7 block,
            // asserted exactly — not a pass-through.
            const binBefore = relay.sentBinaries.length;
            const kr = await httpReq(bridge.cfg.sockPath, 'POST', '/session/' + sid + '/key', { token, body: { kind: 'combo', modifiers: [VK.CTRL], vk: 82 } });
            clearInterval(echoPump);
            check('T28chain-combo-refused-by-u7-gate', kr.status === 409 && kr.json && kr.json.outcome === 'REFUSED' && relay.sentBinaries.length === binBefore,
                'status=' + kr.status + ' body=' + JSON.stringify(kr.json));
            // F02 in-chain: queue a delayed move, clear the queue (epoch bump), flush -> zero frames out
            chainKvm.input.move(120, 120);
            const binBefore2 = relay.sentBinaries.length;
            const clr = await httpReq(bridge.cfg.sockPath, 'POST', '/session/' + sid + '/input-queue/clear', { token, body: {} });
            const fl = await chainKvm.input.flush();
            check('T28chain-F02-stale-move-dropped', clr.status === 200 && fl.gateFailed === true && relay.sentBinaries.length === binBefore2,
                'gateReason=' + String(fl.gateReason) + ' bins unchanged=' + String(relay.sentBinaries.length === binBefore2));
            const qs = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/input-queue', { token });
            check('T28chain-epoch-bumped-generation-stable', qs.json && qs.json.inputEpoch === 2 && bridge.session.generation === r.json.generation,
                'inputEpoch=' + String(qs.json && qs.json.inputEpoch) + ' gen=' + String(bridge.session && bridge.session.generation));
            const cr = await httpReq(bridge.cfg.sockPath, 'POST', '/session/' + sid + '/close', { token, body: {} });
            check('T28chain-close-200', cr.status === 200 && bridge.session === null, 'status=' + cr.status);
        } finally { await bridge.stop(); }
    }

    // ============ UG-T28 comparison leg: impl-merged (old) vs unified (new), same scripted scenario ============
    {
        const scenario = async (runDir, label) => {
            const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gapd-cmp-'));
            const { bridge, token } = makeBridge(runDir, baseCfg(tmp), () => makeHealthyKvm({}, runDir));
            try {
                const r = await openAcked(bridge, token);
                const sid = r.json && r.json.sessionId;
                const snap = sid ? await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/snapshot', { token }) : { status: 0 };
                let epochAfterClear = null, genField = null, queueJson = null;
                if (sid) {
                    await httpReq(bridge.cfg.sockPath, 'POST', '/session/' + sid + '/input-queue/clear', { token, body: {} });
                    const qs = await httpReq(bridge.cfg.sockPath, 'GET', '/session/' + sid + '/input-queue', { token });
                    queueJson = qs.json;
                    epochAfterClear = qs.json ? (qs.json.inputEpoch !== undefined ? qs.json.inputEpoch : qs.json.sessionGeneration) : null;
                    genField = bridge.session ? (bridge.session.generation !== undefined ? bridge.session.generation : bridge.session.sessionGeneration) : null;
                }
                return { label, openStatus: r.status, openGeneration: r.json ? (r.json.generation !== undefined ? r.json.generation : '(absent)') : null, openSessionGeneration: r.json ? (r.json.sessionGeneration !== undefined ? r.json.sessionGeneration : '(absent)') : null, snapshotStatus: snap.status, epochAfterClear, sessionGenerationField: genField, queueInputEpoch: queueJson ? (queueJson.inputEpoch !== undefined ? queueJson.inputEpoch : '(absent)') : null, queueSessionGeneration: queueJson ? (queueJson.sessionGeneration !== undefined ? queueJson.sessionGeneration : '(absent)') : null };
            } finally { await bridge.stop(); }
        };
        const RUN_OLD = buildRun(OLD, CANDIDATE); // A2: same real support for both legs
        const oldRes = await scenario(RUN_OLD, 'impl-merged');
        const RUN_NEW = buildRun(CANDIDATE);
        const newRes = await scenario(RUN_NEW, 'unified');
        console.log('  [cmp] old: ' + JSON.stringify(oldRes));
        console.log('  [cmp] new: ' + JSON.stringify(newRes));
        check('T28cmp-unified-open-has-generation', newRes.openStatus === 200 && Number.isInteger(newRes.openGeneration),
            'gen=' + String(newRes.openGeneration));
        check('T28cmp-unified-clear-bumps-epoch-only', newRes.epochAfterClear === 2 && newRes.sessionGenerationField === newRes.openGeneration,
            'epoch=' + String(newRes.epochAfterClear) + ' gen=' + String(newRes.sessionGenerationField));
        check('T28cmp-old-queue-lacks-inputEpoch', oldRes.queueInputEpoch === '(absent)' && oldRes.queueSessionGeneration === 2,
            'old queue inputEpoch=' + String(oldRes.queueInputEpoch) + ' old queue sessionGeneration=' + String(oldRes.queueSessionGeneration));
        check('T28cmp-unified-queue-reports-inputEpoch', newRes.queueInputEpoch === 2,
            'new queue inputEpoch=' + String(newRes.queueInputEpoch));
    }

    console.log('\nGAP-D cross-line: ' + pass + ' PASS, ' + fail + ' FAIL');
    process.exit(fail === 0 ? 0 : 1);
}
main().catch((e) => { console.error('HARNESS ERROR: ' + (e && e.stack || e)); process.exit(2); });
