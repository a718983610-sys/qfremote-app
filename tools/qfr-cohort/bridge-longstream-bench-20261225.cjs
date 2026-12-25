'use strict';
// Synthetic loopback measurement of the bridge fast-lane instrumentation.
// NOT a real-device, Tokyo, or acceptance result. It only proves that the
// timing counters work and gives a local baseline for frame pacing / resume.
// Usage: node tools/qfr-cohort/bridge-longstream-bench-20261225.cjs
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { Bridge } = require('../../server/assistbridge/src/bridge');
const { TokenStore } = require('../../server/assistbridge/src/tokens');
const { KvmSession } = require('../../server/assistbridge/src/kvm');
const { claimFromProState, mintTicket } = require('../../server/assistbridge/src/fast-lane-gate');

const NODE = 'node//BENCHNODE1234567890';
const SECRET = 'fixture-secret-not-production';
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
function mockRes() {
    return { status: 0, body: null, raw: null, writeHead(code) { this.status = code; }, end(raw) { this.raw = raw; try { this.body = JSON.parse(raw); } catch (e) {} } };
}
function mockReq(method, url, headers, body) {
    const req = Readable.from([Buffer.from(body === undefined ? '' : JSON.stringify(body))]);
    req.method = method; req.url = url; req.headers = headers || {};
    return req;
}
function streamRes() {
    const r = new EventEmitter();
    r.status = 0; r.records = []; r.dropped = false; r.destroyed = false; r.ended = false;
    r.writeHead = (code) => { r.status = code; };
    r.write = (line) => { r.records.push(JSON.parse(line)); return !r.dropped; };
    r.end = () => { r.ended = true; };
    r.destroy = () => { r.destroyed = true; };
    return r;
}

async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-longstream-bench-'));
    const bridge = new Bridge({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox.jsonl'), acksPath: path.join(dir, 'acks.jsonl'),
        sockPath: path.join(dir, 'bridge.sock'), tcpPort: 0, whitelist: [NODE],
        coolingPath: path.join(dir, 'COOLING'), disabledPath: path.join(dir, 'DISABLED'),
        replayDir: path.join(dir, 'replay'), configPath: path.join(dir, 'bridge-config.json'),
        secretStorePath: path.join(dir, 'secret.json'), entitlementSecret: SECRET,
        fastBackpressureResetMs: 120,
    });
    const made = TokenStore.generate('assistant', { boundNodeId: NODE, expiresAt: Date.now() + 3600000 });
    bridge.tokens.add(made.record);
    const kvm = new KvmSession({ nodeid: NODE });
    kvm.screenW = 100; kvm.screenH = 100; kvm.setSessionGeneration(1);
    const now = mono();
    bridge.session = {
        id: 'sess_bench_live', nodeId: NODE, tokenId: made.record.id, state: 'live', kvm, generation: 1,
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
    const headers = { authorization: 'Bearer ' + made.plaintext, 'x-qfr-entitlement': ticket };
    const out = { synthetic: true, note: 'Local fake bridge/loopback only. Not Tokyo or real-device acceptance.' };

    const opened = mockRes();
    const tOpen = mono();
    await bridge._handle(mockReq('POST', '/session/sess_bench_live/fast/open', headers, {}), opened);
    out.fastOpen = { status: opened.status, ok: opened.body && opened.body.ok, latencyMs: mono() - tOpen };

    const first = streamRes();
    const tStream = mono();
    await bridge._handle(mockReq('GET', '/session/sess_bench_live/fast/stream', headers), first);
    out.streamOpenMs = mono() - tStream;
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    const targetFrames = 180;
    for (let i = 1; i < targetFrames; i++) {
        await sleep(16);
        // Full-screen tile at origin; arbitrary x/y offsets would be rejected
        // by the tile contract (kept in the fixture simple and deterministic).
        kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    }
    const s1 = bridge.session.fastStreamStats;
    out.longStream = {
        targetFrames, framesThisStream: s1.framesThisStream, framesTotal: s1.framesTotal,
        firstFrameLatencyMs: s1.firstFrameLatencyMs, lastIntervalMs: s1.lastIntervalMs,
        maxIntervalMs: s1.maxIntervalMs, meanAbsIntervalDeltaMs: s1.meanAbsIntervalDeltaMs,
        intervalSamples: s1.intervalSamples,
        reachedFrameMs: s1.lastFrameAt - s1.streamStartedAt,
        averageFps: s1.framesThisStream > 1 ? (s1.framesThisStream - 1) * 1000 / (s1.lastFrameAt - s1.firstFrameAt) : null,
    };

    first.emit('close');
    const closed1 = Date.now();
    await sleep(120);
    const second = streamRes();
    await bridge._handle(mockReq('GET', '/session/sess_bench_live/fast/stream', headers), second);
    out.afterClientClose = { status: second.status, reconnectMs: bridge.session.fastStreamStats.lastReconnectMs, simulatedBackgroundMs: 120 };
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    out.afterClientClose.keyframeFrameSeen = second.records.some((x) => x.type === 'frame');

    second.dropped = true; // next res.write returns false => backpressure
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    out.backpressure = { blocked: bridge.session.fastStreamBlocked === true };
    const bpStart = Date.now();
    await sleep(170);
    out.backpressure.resetMs = Date.now() - bpStart;
    out.backpressure.socketDestroyed = second.destroyed;
    out.backpressure.resetCount = bridge.session.fastStreamStats.backpressureResetCount;
    out.backpressure.resumable = bridge.session.fastLaneResumable === true;
    const third = streamRes();
    await bridge._handle(mockReq('GET', '/session/sess_bench_live/fast/stream', headers), third);
    out.backpressure.afterResetGetStatus = third.status;
    out.backpressure.afterResetReconnectMs = bridge.session.fastStreamStats.lastReconnectMs;
    kvm._feedBinary(cmd3(jpeg(100, 100), 0, 0));
    out.backpressure.afterResetFrameSeen = third.records.some((x) => x.type === 'frame');
    out.finalStats = JSON.parse(JSON.stringify(bridge.session.fastStreamStats));
    console.log(JSON.stringify(out, null, 2));
    await bridge._closeSession('bench-teardown', bridge.session);
    fs.rmSync(dir, { recursive: true, force: true });
    return out;
}
main().catch((e) => { console.error(e.stack || e); process.exit(1); });
