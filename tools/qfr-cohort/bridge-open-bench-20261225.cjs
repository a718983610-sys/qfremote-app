'use strict';
// Local, fully synthetic before/after opening benchmark against the repo's
// fake MeshCentral server. No real device, no Tokyo network, no claim of
// end-to-end speedup. Run from tools/qfr-cohort with QFR_BENCH_BASELINE
// pointing at a checkout of the baseline server/assistbridge/src directory.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { performance } = require('node:perf_hooks');
const repoRoot = path.resolve(__dirname, '../..');
const { startFakeMc } = require(path.join(repoRoot, 'server/assistbridge/tests/fake-mc-server.js'));
const { Bridge } = require(path.join(repoRoot, 'server/assistbridge/src/bridge.js'));
const { TokenStore } = require(path.join(repoRoot, 'server/assistbridge/src/tokens.js'));

const FIXED = path.resolve(__dirname, '../../server/assistbridge/src');
const BASE = process.env.QFR_BENCH_BASELINE ? path.resolve(process.env.QFR_BENCH_BASELINE) : null;
if (!BASE) {
    console.error('QFR_BENCH_BASELINE=<baseline server/assistbridge/src> is required for the before leg');
    process.exit(2);
}
const NODE = 'node//faketarget';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Number(process.hrtime.bigint() / 1000000n);
function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

async function kvmRun(Kvm, extraOpts, mcOpts) {
    const mc = await startFakeMc({ nodeid: NODE });
    Object.assign(mc.cfg, mcOpts);
    const k = new Kvm({ nodeid: NODE, creds: { user: 'fixture', pass: 'fixture-pass' }, base: mc.base });
    const t0 = performance.now();
    const out = {};
    try {
        await k.connect({ timeoutMs: 5000 });
        out.connectMs = performance.now() - t0;
        await k.settleInitialFrame({ timeoutMs: 8000, ...extraOpts });
        out.totalMs = performance.now() - t0;
        out.firstFrameMs = out.totalMs - out.connectMs;
    } finally {
        try { await k.close(); } catch (e) {}
        await mc.close();
    }
    return out;
}

function mockRes() { return { status: 0, body: null, headers: null, writeHead(c, h) { this.status = c; this.headers = h || {}; }, end(raw) { this.raw = raw; if (typeof raw === 'string') { try { this.body = JSON.parse(raw); } catch (e) {} } } }; }
function mockReq(method, url, headers, body) {
    const { Readable } = require('node:stream');
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = Readable.from([Buffer.from(raw)]);
    req.method = method; req.url = url; req.headers = headers || {};
    return req;
}

async function bridgeRun(BridgeCls, Kvm, dir, mcOpts) {
    const mc = await startFakeMc({ nodeid: NODE });
    Object.assign(mc.cfg, mcOpts);
    const secret = path.join(dir, 'secret.json');
    fs.writeFileSync(secret, JSON.stringify({ user: 'fixture', pass: 'fixture-pass' }));
    const b = new BridgeCls({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'), outboxPath: path.join(dir, 'outbox'),
        acksPath: path.join(dir, 'acks'), sockPath: path.join(dir, 'sock'), tcpPort: 0, whitelist: [NODE],
        coolingPath: path.join(dir, 'cooling'), disabledPath: path.join(dir, 'disabled'), replayDir: path.join(dir, 'replay'),
        configPath: path.join(dir, 'config.json'), secretStorePath: secret,
    });
    const made = TokenStore.generate('assistant', { boundNodeId: NODE, expiresAt: Date.now() + 3600000 });
    b.tokens.add(made.record);
    b.outbox.waitAck = async () => true;
    b.kvmFactory = (opts) => new Kvm({ ...opts, base: mc.base });
    try {
        const t0 = performance.now();
        const res = mockRes();
        await b._handle(mockReq('POST', '/session/open', { authorization: 'Bearer ' + made.plaintext }, { nodeId: NODE }), res);
        const totalMs = performance.now() - t0;
        return { status: res.status, totalMs, openTimings: res.body && res.body.openTimings, body: res.body && { error: res.body.error, reason: res.body.reason } };
    } finally {
        try { if (b.session) await b._closeSession('bench-close', b.session); } catch (e) {}
        await mc.close();
    }
}

(async () => {
    const baseKvm = require(path.join(BASE, 'kvm.js')).KvmSession;
    const fixedKvm = require(path.join(FIXED, 'kvm.js')).KvmSession;
    const fixedBridge = require(path.join(FIXED, 'bridge.js')).Bridge;
    const baseBridge = require(path.join(BASE, 'bridge.js')).Bridge;

    const result = { fixture: 'fake-mc-server (loopback, synthetic JPEG); not a device result', trials: 2, phases: {} };
    for (const [name, opts] of [['mc_0ms', { authcookieDelayMs: 0, nodesDelayMs: 0 }], ['mc_100ms_auth_and_nodes', { authcookieDelayMs: 100, nodesDelayMs: 100 }]]) {
        const rows = { before: [], after: [], before_connectOnly: [], after_connectOnly: [] };
        for (let i = 0; i < 2; i++) {
            rows.before.push(await kvmRun(baseKvm, {}, opts));
            rows.after.push(await kvmRun(fixedKvm, { initialQuietMs: 500, settleQuietMs: 250 }, opts));
        }
        result.phases[name] = {
            before: { connectMs: median(rows.before.map((r) => r.connectMs)), firstFrameMs: median(rows.before.map((r) => r.firstFrameMs)), totalMs: median(rows.before.map((r) => r.totalMs)) },
            after: { connectMs: median(rows.after.map((r) => r.connectMs)), firstFrameMs: median(rows.after.map((r) => r.firstFrameMs)), totalMs: median(rows.after.map((r) => r.totalMs)) },
            raw: { before: rows.before, after: rows.after },
        };
    }
    const dirs = [fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-bench-base-')), fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-bench-fix-'))];
    const bOpts = { authcookieDelayMs: 100, nodesDelayMs: 100 };
    result.fullBridgeOpen = {
        before: await bridgeRun(baseBridge, baseKvm, dirs[0], bOpts),
        after: await bridgeRun(fixedBridge, fixedKvm, dirs[1], bOpts),
    };
    result.note = 'local fake MeshCentral loopback; before=723eecb/e8de33b code, after=this branch with bridge-fix. Not end-to-end/real-device evidence.';
    console.log(JSON.stringify(result, null, 2));
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
