'use strict';
// MG-09 实际接线复验（裁决 §8.2 R01–R12，隔离测试）。
// 跑真实路径：bridge.js _routeOpen → 原 KvmSession.connect({signal,
// deadlineMonoMs}) → mc-session → ws-client → 本地假 MeshCentral。
// 不跑 ConnectSession 子集就当接线通过；U-6 原 12 项另由
// test-u6-abort.cjs 复跑（见 REPORT.md）。
//
// 依赖处理：默认（C 线交付态）只在测试内拦截 Module 加载、注入测试
// 替身；不在 src/ 下新建任何 stub 文件、不改 bridge.js 的 require 语句。
// 集成树模式（MG09_REAL_DEPS=1）：不拦截，bridge.js 直接加载 B 线真实
// 模块（./tokens、./audit、./notify、./replay）；setup() 会预置令牌文件
// 并启动真实 ACK 写入器，审计断言改为读回真实审计 JSONL。两种模式断言
// 相同、计数相同（12 项）。
//
// 运行：node tests/test-mg09-wiring.cjs
// 集成树真实依赖模式：MG09_REAL_DEPS=1 node tests/test-mg09-wiring.cjs
const REAL_DEPS = !!process.env.MG09_REAL_DEPS;
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { EventEmitter } = require('events');
const Module = require('module');

const { startFakeMc } = require('./fake-mc-server');

const NODEID = 'node//faketarget';
const CREDS = { user: 'qf-assistsvc', pass: 'fake-pass' };
const ASSISTANT_TOKEN = 'test-assistant-token';

// ---- 测试内 require 拦截（仅 bridge.js 的四处缺失依赖） ----
const hooks = { ackDelayMs: 0, ackFn: () => true };
const auditEvents = [];
let tokenSeq = 0;
const tokenStub = {
    TokenStore: class TokenStore {
        constructor() { this._recs = new Map(); }
        verify(tok) {
            if (tok === ASSISTANT_TOKEN) return { id: 'tok-assistant-1', role: 'assistant', boundNodeId: NODEID };
            if (tok === 'test-owner-token') return { id: 'tok-owner-1', role: 'owner' };
            return null;
        }
        add(rec) { if (rec && rec.id) this._recs.set(rec.id, rec); }
        revoke(id) { this._recs.delete(id); }
        static generate(role, opts = {}) {
            tokenSeq += 1;
            const id = (opts.idPrefix || 'tok') + '-test-' + tokenSeq;
            return { record: { id, role, sessionId: null }, plaintext: 'test-' + role + '-' + tokenSeq };
        }
    },
    extractToken(req) {
        const h = req.headers && req.headers.authorization;
        if (typeof h === 'string' && h.startsWith('Bearer ')) return h.slice(7);
        return null;
    },
};
const auditStub = {
    AuditLog: class AuditLog {
        constructor() {}
        append(ev, data) { auditEvents.push({ ev, data: data || {} }); }
        purgeOld() {}
        writeAnchor() {}
    },
    textDetail: () => ({}), keyDetail: () => ({}), mouseDetail: () => ({}), snapshotDetail: () => ({}),
};
const notifyStub = {
    Outbox: class Outbox {
        constructor() { this._seq = 0; }
        write(type, data) { this._seq += 1; return { eventId: 'ev-test-' + this._seq, type, data }; }
        waitAck(eventId, { timeoutMs } = {}) {
            return new Promise((resolve) => {
                setTimeout(() => { try { resolve(!!hooks.ackFn(eventId)); } catch (e) { resolve(false); } }, hooks.ackDelayMs);
            });
        }
        ack() { return true; }
    },
};
const replayStub = {
    SessionReplay: class SessionReplay {
        constructor() {}
        writeMeta() { return 'meta-hash-test'; }
        recordFrame() {}
        recordAction() {}
        close() { return { closeAnchor: 'anchor-test', incomplete: false }; }
        static purgeOld() {}
    },
};
const STUBS = { './tokens': tokenStub, './audit': auditStub, './notify': notifyStub, './replay': replayStub };
const origLoad = Module._load;
// 仅 stub 模式拦截；真实依赖模式（MG09_REAL_DEPS=1）不拦截，bridge.js
// 直接加载 src/ 下的真实模块。
if (!REAL_DEPS) {
    Module._load = function (request, parent, isMain) {
        if (STUBS[request] && parent && typeof parent.filename === 'string' && parent.filename.endsWith(path.join('src', 'bridge.js'))) {
            return STUBS[request];
        }
        return origLoad.apply(this, arguments);
    };
}

// ---- 真实依赖模式辅助（仅 MG09_REAL_DEPS=1 使用） ----
const crypto = require('crypto');
const sha256Hex = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// 预置令牌文件（真实 TokenStore 文件格式 {version:1, records:[...]}，
// 只存 sha256，绝不写明文）。bridge 构造时由 TokenStore._load 读入。
function seedTokensFile(tokensPath) {
    const doc = { version: 1, records: [
        { id: 'tok-assistant-1', role: 'assistant', plaintextHash: sha256Hex(ASSISTANT_TOKEN), createdAt: Date.now(), boundNodeId: NODEID },
        { id: 'tok-owner-1', role: 'owner', plaintextHash: sha256Hex('test-owner-token'), createdAt: Date.now() },
    ] };
    fs.mkdirSync(path.dirname(tokensPath), { recursive: true });
    fs.writeFileSync(tokensPath, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
}
// 读回真实审计 JSONL（stub 模式直接返回内存数组）。返回 [{ev, data}]。
function readAuditEvents(ctx) {
    if (!REAL_DEPS) return auditEvents;
    const out = [];
    let files = [];
    try { files = fs.readdirSync(ctx.cfg.auditDir).filter((f) => f.endsWith('.jsonl')); } catch (e) { return out; }
    for (const f of files) {
        let raw = '';
        try { raw = fs.readFileSync(path.join(ctx.cfg.auditDir, f), 'utf8'); } catch (e) { continue; }
        for (const line of raw.split('\n')) {
            if (!line.trim()) continue;
            try { const o = JSON.parse(line); out.push({ ev: o.type, data: o }); } catch (e) { /* skip corrupt line */ }
        }
    }
    return out;
}
// 真实 ACK 写入器：轮询 outbox 文件，新事件出现后按 hooks.ackDelayMs
// 延迟调用真实 Outbox.ack()（走真实 acks 文件持久化）。返回 stop()。
function startAckWriter(ctx) {
    const seen = new Set();
    const timers = new Set();
    const iv = setInterval(() => {
        let raw = '';
        try { raw = fs.readFileSync(ctx.cfg.outboxPath, 'utf8'); } catch (e) { return; }
        for (const line of raw.split('\n')) {
            if (!line.trim()) continue;
            let ev = null;
            try { ev = JSON.parse(line); } catch (e) { continue; }
            if (!ev || !ev.eventId || seen.has(ev.eventId)) continue;
            seen.add(ev.eventId);
            const t = setTimeout(() => {
                timers.delete(t);
                try { ctx.bridge.outbox.ack(ev.eventId); } catch (e) { /* ack 失败即不确认，waitAck 会超时返 false */ }
            }, hooks.ackDelayMs);
            timers.add(t);
        }
    }, 20);
    return () => { clearInterval(iv); for (const t of timers) clearTimeout(t); timers.clear(); };
}
const { Bridge } = require('../src/bridge');
const { KvmSession } = require('../src/kvm');
const mcSession = require('../src/mc-session');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const monoMs = () => Number(process.hrtime.bigint() / 1000000n);
async function waitFor(cond, ms, label) {
    const dl = Date.now() + ms;
    while (Date.now() < dl) { if (cond()) return; await sleep(20); }
    throw new Error('waitFor timeout: ' + label);
}
const repIntervals = () => process._getActiveHandles().filter((h) => h && h._repeat).length;

const results = [];
async function test(name, fn) {
    const t0 = Date.now();
    try { await fn(); results.push({ name, ok: true }); console.log('PASS ' + name + ' (' + (Date.now() - t0) + ' ms)'); }
    catch (e) { results.push({ name, ok: false, err: e }); console.log('FAIL ' + name + ': ' + (e && e.stack || e)); }
}

// mock HTTP req/res：直接走 bridge._handle（真实路由＋真实鉴权）。
function callBridge(bridge, method, urlPath, { token = ASSISTANT_TOKEN, body = null } = {}) {
    return new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.url = urlPath; req.method = method;
        req.headers = token ? { authorization: 'Bearer ' + token } : {};
        const res = {
            statusCode: 0, headers: {},
            writeHead(code, headers) { this.statusCode = code; this.headers = headers || {}; },
            end(b) {
                let json = null;
                try { json = JSON.parse(String(b || '')); } catch (e) {}
                resolve({ status: this.statusCode, body: String(b || ''), json });
            },
        };
        try { bridge._handle(req, res); } catch (e) { reject(e); return; }
        process.nextTick(() => {
            if (body != null) req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
            req.emit('end');
        });
    });
}
function httpCall(port, method, urlPath, { token = ASSISTANT_TOKEN, body = null } = {}) {
    return new Promise((resolve, reject) => {
        const data = body != null ? JSON.stringify(body) : null;
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method,
            headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } },
            (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => {
                    let json = null;
                    try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
                    resolve({ status: res.statusCode, json });
                });
            });
        req.on('error', reject);
        if (data) req.write(data);
        req.end();
    });
}

// 每测试一套隔离环境：新假服务器＋新 Bridge＋新临时目录。
async function setup(cfgOverrides = {}, hookOverrides = {}) {
    const mc = await startFakeMc({ nodeid: NODEID });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mg09w-'));
    const secretsPath = path.join(tmp, 'secrets.json');
    fs.writeFileSync(secretsPath, JSON.stringify(CREDS), { mode: 0o600 });
    Object.assign(hooks, { ackDelayMs: 0, ackFn: () => true }, hookOverrides);
    if (!REAL_DEPS) auditEvents.length = 0;
    const kvmInstances = [];
    const connectCalls = [];
    const cfg = Object.assign({
        tokensPath: path.join(tmp, 'tokens.json'),
        auditDir: path.join(tmp, 'audit'),
        outboxPath: path.join(tmp, 'outbox.jsonl'),
        acksPath: path.join(tmp, 'acks.jsonl'),
        replayDir: path.join(tmp, 'replays'),
        disabledPath: path.join(tmp, 'DISABLED'),
        coolingPath: path.join(tmp, 'cooling.json'),
        sockPath: process.platform === 'win32'
            ? '\\\\.\\pipe\\qfr-wiring-' + process.pid + '-' + Math.random().toString(36).slice(2)
            : path.join(tmp, 'bridge.sock'),
        tcpPort: 18281,
        whitelist: [NODEID],
        secretStorePath: secretsPath,
        ackTimeoutMs: 5000, ackPollMs: 50,
        openHardTimeoutMs: 90000,
        controlEnabled: false, textEnabled: false,
        requireOpenAck: true,
    }, cfgOverrides);
    if (REAL_DEPS) seedTokensFile(cfg.tokensPath);
    const bridge = new Bridge(cfg, {
        kvmFactory: (opts) => {
            const k = new KvmSession({ ...opts, base: mc.base });
            kvmInstances.push(k);
            const orig = k.connect.bind(k);
            k.connect = (...a) => { connectCalls.push({ args: a, kvm: k, atMono: monoMs() }); return orig(...a); };
            return k;
        },
    });
    const stopAckWriter = REAL_DEPS ? startAckWriter({ bridge, cfg }) : null;
    return { mc, tmp, cfg, bridge, kvmInstances, connectCalls, stopAckWriter };
}
async function teardown(ctx) {
    try { if (ctx.stopAckWriter) ctx.stopAckWriter(); } catch (e) {}
    try { if (ctx.bridge.session) await ctx.bridge._closeSession('test-teardown', ctx.bridge.session); } catch (e) {}
    try { await ctx.bridge.stop(); } catch (e) {}
    try { await ctx.mc.close(); } catch (e) {}
    try { fs.rmSync(ctx.tmp, { recursive: true, force: true }); } catch (e) {}
}

(async () => {
    await test('R01 bridge.js 实际调用原 kvm.connect 并传入有效取消信号', async () => {
        const ctx = await setup();
        try {
            const t0 = Date.now();
            const r = await callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            assert.strictEqual(r.status, 200, 'open status: ' + r.body);
            assert.strictEqual(r.json.ok, true);
            assert.strictEqual(ctx.connectCalls.length, 1, 'kvm.connect exactly once');
            const arg = ctx.connectCalls[0].args[0];
            assert.ok(arg && typeof arg === 'object', 'connect received options object');
            assert.ok(arg.signal instanceof AbortSignal, 'signal is a real AbortSignal');
            assert.strictEqual(arg.signal.aborted, false, 'signal not aborted at call time');
            assert.ok(Number.isFinite(arg.deadlineMonoMs), 'deadlineMonoMs is finite');
            const sess = ctx.bridge.session;
            assert.ok(sess, 'live session present');
            assert.strictEqual(sess.state, 'live');
            assert.strictEqual(sess.ackCompletedMono != null, true, 'ackCompletedMono recorded');
            assert.strictEqual(arg.deadlineMonoMs - sess.ackCompletedMono, 90000, 'deadline = T_ACK + 90000');
            assert.ok(sess.kvm.paired, 'kvm paired');
            assert.strictEqual(sess.kvm.screenW, 1920);
            assert.ok(readAuditEvents(ctx).some((e) => e.ev === 'session-opened'), 'audit has session-opened');
            // 静态证据：_routeOpen 不再用 Promise.race 竞速连接。
            const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'bridge.js'), 'utf8');
            assert.ok(!src.includes('Promise.race([connectPromise'), 'open path no longer races connectPromise');
            assert.ok(src.includes('kvm.connect({ signal: openCtl.signal, deadlineMonoMs: connectDeadlineMono'), 'open passes signal+deadline');
            console.log('  R01 open wall=' + (Date.now() - t0) + 'ms session=' + sess.id + ' gen=' + sess.generation);
        } finally { await teardown(ctx); }
    });

    await test('R02 合法 ACK 之前不消耗连接硬期限', async () => {
        // ACK 耗时 3000ms；期限 6000ms。若错误地从 open 起算，连接仅剩
        // 3000ms 预算，settleInitialFrame（约 4.1s）必超时；正确起算则
        // 全额 6000ms 可用，应成功。
        const ctx = await setup({ openHardTimeoutMs: 6000 }, { ackDelayMs: 3000 });
        try {
            const r = await callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            assert.strictEqual(r.status, 200, 'open status (ACK must not consume budget): ' + r.body);
            const sess = ctx.bridge.session;
            assert.ok(sess.ackCompletedMono - sess.openStartedMono >= 2900, 'ACK really took ~3000ms, took ' + (sess.ackCompletedMono - sess.openStartedMono));
            assert.strictEqual(sess.connectDeadlineMono - sess.ackCompletedMono, 6000, 'deadline = T_ACK + 6000');
            console.log('  R02 ackTookMs=' + (sess.ackCompletedMono - sess.openStartedMono) + ' deadline-ack=' + (sess.connectDeadlineMono - sess.ackCompletedMono));
        } finally { await teardown(ctx); }
    });

    await test('R03 ACK 后实际遵守统一 90 秒期限（短期限等价验证）', async () => {
        const ctx = await setup({ openHardTimeoutMs: 1500 });
        ctx.mc.cfg.pairDelayMs = 60000; // 配对永不完成，只能靠期限收尾
        try {
            const t0 = Date.now();
            const r = await callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            const elapsed = Date.now() - t0;
            assert.strictEqual(r.status, 504, 'open-timeout status: ' + r.body);
            assert.strictEqual(r.json.error, 'open-timeout');
            assert.ok(elapsed >= 1400 && elapsed < 4000, 'deadline fired at ~1500ms, elapsed=' + elapsed);
            assert.strictEqual(ctx.bridge.session, null, 'no session after deadline');
            await waitFor(() => ctx.mc.stats.openControl.size === 0 && ctx.mc.stats.openRelay.size === 0, 3000, 'server sockets drained at deadline');
            const counts = { login: ctx.mc.stats.loginRequests, ctrl: ctx.mc.stats.controlAccepted, relay: ctx.mc.stats.relayAccepted };
            await sleep(1500);
            assert.strictEqual(ctx.mc.stats.loginRequests, counts.login, 'no background login after deadline');
            assert.strictEqual(ctx.mc.stats.controlAccepted, counts.ctrl, 'no background control after deadline');
            assert.strictEqual(ctx.mc.stats.relayAccepted, counts.relay, 'no background relay after deadline');
            console.log('  R03 elapsed=' + elapsed + 'ms counts=' + JSON.stringify(counts));
        } finally { await teardown(ctx); }
    });

    await test('R04 HTTP 认证过程取消作用于底层', async () => {
        const ctx = await setup();
        ctx.mc.cfg.loginDelayMs = 5000;
        try {
            const t0 = Date.now();
            const p = callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            await waitFor(() => ctx.mc.stats.loginRequests === 1, 3000, 'login request arrived');
            await ctx.bridge._closeSession('manual-kill', ctx.bridge.session); // 操作者合法取消
            const r = await p;
            const elapsed = Date.now() - t0;
            assert.strictEqual(r.status, 409, 'cancelled open -> session-replaced: ' + r.body);
            assert.ok(elapsed < 3000, 'cancel settled fast, elapsed=' + elapsed);
            await waitFor(() => ctx.mc.stats.loginSocketsClosedEarly >= 1, 3000, 'server saw login socket destroyed');
            assert.strictEqual(ctx.mc.stats.controlAccepted, 0, 'no control connection after login-stage cancel');
            const kvm = ctx.kvmInstances[0];
            assert.strictEqual(kvm.ctrl, null, 'ctrl ref released');
            assert.ok(!kvm.ctrlPing, 'ctrlPing cleared');
            console.log('  R04 elapsed=' + elapsed + 'ms loginSocketsClosedEarly=' + ctx.mc.stats.loginSocketsClosedEarly);
        } finally { await teardown(ctx); }
    });

    await test('R05 WebSocket 建立过程取消作用于底层', async () => {
        const ctx = await setup();
        ctx.mc.cfg.controlDelayMs = 5000;
        try {
            const t0 = Date.now();
            const p = callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            await waitFor(() => ctx.mc.stats.loginRequests === 1, 3000, 'login arrived');
            await sleep(300); // 登录已完成，控制通道 WS 升级在途（5s 延迟）
            assert.strictEqual(ctx.mc.stats.controlUpgradeSeen, 1, 'control upgrade in flight');
            await ctx.bridge._closeSession('manual-kill', ctx.bridge.session);
            const r = await p;
            const elapsed = Date.now() - t0;
            assert.strictEqual(r.status, 409, 'cancelled open -> session-replaced: ' + r.body);
            assert.ok(elapsed < 3000, 'cancel settled fast, elapsed=' + elapsed);
            assert.strictEqual(ctx.mc.stats.controlAccepted, 0, 'control upgrade never completed');
            await sleep(5500); // 度过原 5s 升级延迟，确认无迟到接受
            assert.strictEqual(ctx.mc.stats.controlAccepted, 0, 'no late control accept after cancel');
            console.log('  R05 elapsed=' + elapsed + 'ms controlUpgradeSeen=' + ctx.mc.stats.controlUpgradeSeen);
        } finally { await teardown(ctx); }
    });

    await test('R06 Relay 配对及首帧等待可实际取消', async () => {
        // (a) relay 升级阶段取消
        {
            const ctx = await setup();
            ctx.mc.cfg.relayDelayMs = 5000;
            try {
                const p = callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
                await waitFor(() => ctx.mc.stats.controlAccepted === 1, 3000, 'control accepted');
                await sleep(300);
                assert.strictEqual(ctx.mc.stats.relayUpgradeSeen, 1, 'relay upgrade in flight');
                await ctx.bridge._closeSession('manual-kill', ctx.bridge.session);
                const r = await p;
                assert.strictEqual(r.status, 409, 'cancelled open -> session-replaced: ' + r.body);
                assert.strictEqual(ctx.mc.stats.relayAccepted, 0, 'relay upgrade never completed');
                await waitFor(() => ctx.mc.stats.openControl.size === 0, 3000, 'control socket torn down');
            } finally { await teardown(ctx); }
        }
        // (b) 配对等待阶段取消＋迟到配对信号不得建立旧会话
        {
            const ctx = await setup();
            ctx.mc.cfg.pairDelayMs = 1500;
            try {
                const t0 = Date.now();
                const p = callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
                await waitFor(() => ctx.mc.stats.relayAccepted === 1 && ctx.mc.stats.tunnelMsgs === 1, 3000, 'relay accepted + tunnel sent');
                await sleep(200);
                const kvm = ctx.kvmInstances[0];
                await ctx.bridge._closeSession('manual-kill', ctx.bridge.session);
                const r = await p;
                assert.strictEqual(r.status, 409, 'cancelled open -> session-replaced: ' + r.body);
                assert.strictEqual(kvm.paired, false, 'not paired after pair-stage cancel');
                await waitFor(() => ctx.mc.stats.openRelay.size === 0, 3000, 'relay socket torn down');
                // 迟到配对信号（直接调用已终止尝试的 _onRelay）不得复活
                kvm._onRelay('c', false);
                assert.strictEqual(kvm.paired, false, 'late pair signal ignored');
                assert.strictEqual(kvm.screenW, 0, 'late screen size ignored');
                // 度过原配对时刻（t0+~1800ms），确认服务端迟到帧也无接收方
                await waitFor(() => Date.now() - t0 >= 2800, 3000, 'pass original pair time');
                assert.strictEqual(ctx.bridge.session, null, 'still no session after late pair time');
                assert.strictEqual(kvm.paired, false, 'still unpaired after late pair time');
                console.log('  R06b pair-stage cancel ok, late pair ignored');
            } finally { await teardown(ctx); }
        }
    });

    await test('R07 超时或撤权后迟到结果不能建立旧会话', async () => {
        const ctx = await setup({ openHardTimeoutMs: 800 });
        ctx.mc.cfg.pairDelayMs = 1500; // 配对信号在期限之后才到
        try {
            const t0 = Date.now();
            const r = await callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            assert.strictEqual(r.status, 504, 'open-timeout status: ' + r.body);
            const kvm = ctx.kvmInstances[0];
            assert.strictEqual(kvm.paired, false, 'not paired at deadline');
            assert.strictEqual(kvm.screenW, 0, 'no screen size at deadline');
            // 迟到结果直接送达已死尝试
            kvm._onRelay('c', false);
            assert.strictEqual(kvm.paired, false, 'late pair signal ignored after deadline');
            // 度过原配对时刻，确认无旧会话复活
            await waitFor(() => Date.now() - t0 >= 2800, 3000, 'pass original pair time');
            assert.strictEqual(ctx.bridge.session, null, 'no session after late pair time');
            assert.strictEqual(kvm.paired, false, 'still unpaired');
            assert.strictEqual(ctx.mc.stats.openRelay.size, 0, 'relay drained');
            console.log('  R07 deadline elapsed, late result ignored');
        } finally { await teardown(ctx); }
    });

    await test('R08 重复打开及取消不持续累积监听器或定时器', async () => {
        const ctx = await setup();
        ctx.mc.cfg.authcookieDelayMs = 5000;
        try {
            const baseline = repIntervals();
            for (let i = 0; i < 5; i++) {
                const p = callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
                await waitFor(() => ctx.mc.stats.controlAccepted === i + 1, 3000, 'cycle ' + i + ' control accepted');
                await sleep(150);
                await ctx.bridge._closeSession('manual-kill', ctx.bridge.session);
                const r = await p;
                assert.strictEqual(r.status, 409, 'cycle ' + i + ' cancelled: ' + r.body);
                await waitFor(() => ctx.mc.stats.openControl.size === 0, 3000, 'cycle ' + i + ' sockets drained');
                const kvm = ctx.kvmInstances[i];
                assert.ok(!kvm.ctrlPing, 'cycle ' + i + ' ctrlPing cleared');
                assert.strictEqual(kvm.ctrl, null, 'cycle ' + i + ' ctrl ref released');
                assert.strictEqual((kvm.ctrlWaiters || []).length, 0, 'cycle ' + i + ' no pending ctrl waiters');
            }
            assert.strictEqual(repIntervals(), baseline, 'repeating timers back to baseline ' + baseline);
            assert.strictEqual(ctx.mc.stats.controlAccepted, 5, 'exactly one control per attempt');
            console.log('  R08 5 cycles, repeating timers baseline=' + baseline + ' final=' + repIntervals());
        } finally { await teardown(ctx); }
    });

    await test('R09 失败后合法新会话不消费旧输入及旧租约', async () => {
        const ctx = await setup({ openHardTimeoutMs: 800 });
        ctx.mc.cfg.pairDelayMs = 60000;
        try {
            const p1 = callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            let gen1 = null;
            await waitFor(() => { const s = ctx.bridge.session; if (s) { gen1 = s.generation; return true; } return false; }, 3000, 'first opening generation');
            const r1 = await p1;
            assert.strictEqual(r1.status, 504, 'first open times out: ' + r1.body);
            assert.strictEqual(ctx.bridge.session, null, 'no session after first failure');
            // 恢复退避 3000ms（一次 open-timeout 健康失败），等退避过后再开；
            // 第二次 open 用正常 90s 期限（第一次的 800ms 短期限只用于
            // 制造失败，合法新会话不应继承它）。
            await sleep(3500);
            ctx.mc.cfg.pairDelayMs = 30;
            ctx.bridge.cfg.openHardTimeoutMs = 90000;
            const r2 = await callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            assert.strictEqual(r2.status, 200, 'second open succeeds: ' + r2.body);
            const sess = ctx.bridge.session;
            assert.strictEqual(sess.generation, gen1 + 1, 'new generation, gen1=' + gen1 + ' gen2=' + sess.generation);
            assert.notStrictEqual(sess.id, undefined);
            assert.strictEqual(sess.lease, null, 'new session has no lease from old attempt');
            assert.strictEqual(sess.inputEpoch, 1, 'new session inputEpoch restarts at 1');
            // Full six-counter shape (bridge.js session init): drag/clipboard
            // added by 补改线3 must also restart at zero (X2-R7 §3.2).
            assert.deepStrictEqual(sess.counters, { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 }, 'counters restart at zero');
            assert.strictEqual(ctx.mc.stats.controlAccepted, 2, 'exactly one control per attempt');
            assert.strictEqual(ctx.mc.stats.openControl.size, 1, 'exactly one live control socket');
            assert.strictEqual(ctx.mc.stats.openRelay.size, 1, 'exactly one live relay socket');
            const opened = readAuditEvents(ctx).filter((e) => e.ev === 'session-opened');
            assert.strictEqual(opened.length, 1, 'exactly one session-opened audit');
            console.log('  R09 gen1=' + gen1 + ' gen2=' + sess.generation);
        } finally { await teardown(ctx); }
    });

    await test('R10 四个支持模块实际加载、缺失时安全拒绝', async () => {
        // 判定分支按子进程直接 require 的实际结果走（树状态驱动，不按环境变量）：
        // 抛 Cannot find './tokens' → C 线交付树（真实模块未入树）：必须安全失败；
        // 成功 → 集成树（真实模块已入树）：必须证明真实类可加载且行为真实。
        // 缺失时安全拒绝的完整演示由 DC-05 在集成树复核（dc-checks.cjs）。
        const { execFileSync } = require('child_process');
        const bridgePath = path.join(__dirname, '..', 'src', 'bridge.js');
        let threw = null;
        try {
            execFileSync(process.execPath, ['-e', 'require(' + JSON.stringify(bridgePath) + ')'], { encoding: 'utf8', timeout: 15000 });
        } catch (e) { threw = e; }
        if (!threw) {
            // 集成树：直接 require 成功。直接 require 四个真实模块（测试文件
            // 本身不在拦截范围内），验证其为真实实现而非测试替身。
            const { TokenStore } = require('../src/tokens');
            const { AuditLog } = require('../src/audit');
            const { Outbox } = require('../src/notify');
            const { SessionReplay } = require('../src/replay');
            assert.strictEqual(typeof TokenStore, 'function', 'real TokenStore loads');
            assert.strictEqual(typeof AuditLog, 'function', 'real AuditLog loads');
            assert.strictEqual(typeof Outbox, 'function', 'real Outbox loads');
            assert.strictEqual(typeof SessionReplay, 'function', 'real SessionReplay loads');
            const memStore = new TokenStore(null);
            const gen = TokenStore.generate('assistant');
            memStore.add(gen.record);
            assert.strictEqual(memStore.verify(gen.plaintext).role, 'assistant', 'real TokenStore verifies generated token');
            assert.strictEqual(memStore.verify('no-such-token'), null, 'real TokenStore rejects unknown token');
            if (REAL_DEPS) {
                // 真实依赖模式追加端到端证明：本套件的桥本身建在真实模块上。
                const ctx = await setup();
                try {
                    assert.ok(ctx.bridge.tokens instanceof TokenStore, 'bridge.tokens is real TokenStore');
                    assert.ok(ctx.bridge.audit instanceof AuditLog, 'bridge.audit is real AuditLog');
                    assert.ok(ctx.bridge.outbox instanceof Outbox, 'bridge.outbox is real Outbox');
                    const rec = ctx.bridge.tokens.verify(ASSISTANT_TOKEN);
                    assert.ok(rec && rec.role === 'assistant', 'real TokenStore verifies seeded assistant token');
                    const tokFile = fs.readFileSync(ctx.cfg.tokensPath, 'utf8');
                    assert.ok(!tokFile.includes(ASSISTANT_TOKEN) && !tokFile.includes('test-owner-token'), 'token file stores hashes only, no plaintext');
                    console.log('  R10 real modules loaded end-to-end (bridge built on real tokens/audit/notify); token file hash-only');
                } finally { await teardown(ctx); }
            } else {
                console.log('  R10 direct require succeeds with real modules (stub-mode bridge still uses test doubles; end-to-end real check is MG09_REAL_DEPS=1 run)');
            }
            return;
        }
        // C 线交付树：直接 require 必须安全失败（抛 MODULE_NOT_FOUND），
        // 不得默认放行、不得静默降级。
        const errText = String((threw && threw.stderr) || '') + String((threw && threw.stdout) || '') + String((threw && threw.message) || '');
        assert.ok(errText.includes("Cannot find module './tokens'"), 'fails on missing ./tokens: ' + errText.slice(0, 300));
        // 本套件内（测试替身注入）bridge.js 实际加载成功——上面全部 R01–R09
        // 已在加载成功的桥上跑过，此处再明示一次。
        assert.ok(typeof Bridge === 'function', 'bridge loads with test doubles');
        console.log('  R10 direct require fails safely (Cannot find module ./tokens); real-module load is B-line scope (see REPORT.md)');
    });

    await test('R11 默认运行路径不开放未取得资格的控制能力', async () => {
        const ctx = await setup();
        try {
            ctx.bridge.start();
            await waitFor(() => ctx.bridge.tcpServer && ctx.bridge.tcpServer.listening, 3000, 'tcp listening');
            const open = await httpCall(18281, 'POST', '/session/open', { body: { nodeId: NODEID } });
            assert.strictEqual(open.status, 200, 'open via HTTP: ' + JSON.stringify(open.json));
            const sid = open.json.sessionId;
            const st = await httpCall(18281, 'GET', '/status');
            assert.strictEqual(st.status, 200);
            assert.strictEqual(st.json.capabilities.textAvailable, false, 'textAvailable false');
            assert.strictEqual(st.json.capabilities.unicodeByteOrderVerified, false, 'unicode not verified');
            assert.strictEqual(st.json.controlEnabled, false, 'controlEnabled false by default');
            const text = await httpCall(18281, 'POST', '/session/' + sid + '/text', { body: { text: 'hi' } });
            assert.strictEqual(text.status, 409, 'text stays closed while control is off: ' + JSON.stringify(text.json));
            assert.strictEqual(text.json.error, 'control-disabled');
            const mouse = await httpCall(18281, 'POST', '/session/' + sid + '/mouse', { body: { x: 10, y: 10, action: 'click' } });
            assert.strictEqual(mouse.status, 409, 'mouse gated by P5: ' + JSON.stringify(mouse.json));
            assert.strictEqual(mouse.json.error, 'control-disabled');
            const close = await httpCall(18281, 'POST', '/session/' + sid + '/close', { body: {} });
            assert.strictEqual(close.status, 200, 'close ok');
            console.log('  R11 status/text/mouse gating verified over real HTTP');
        } finally { await teardown(ctx); }
    });

    await test('R12 不启用 RTT 死亡门，不接触 staging 及生产', async () => {
        const k = new KvmSession({ nodeid: NODEID, creds: CREDS, base: 'https://127.0.0.1:1' });
        assert.strictEqual(k.rttDeathEnabled, false, 'rttDeathEnabled defaults false');
        assert.strictEqual(k.rttQualification, 'UNVERIFIED', 'RTT qualification UNVERIFIED');
        assert.strictEqual(mcSession.BASE, 'https://127.0.0.1:8443', 'mc base is loopback only');
        const ctx = await setup();
        try {
            const r = await callBridge(ctx.bridge, 'POST', '/session/open', { body: { nodeId: NODEID } });
            assert.strictEqual(r.status, 200, 'open ok: ' + r.body);
            assert.strictEqual(ctx.bridge.session.kvm.rttDeathEnabled, false, 'live session still has RTT death gate off');
            assert.ok(ctx.mc.base.startsWith('https://127.0.0.1:'), 'all test traffic to local fake server only');
        } finally { await teardown(ctx); }
    });

    const failed = results.filter((r) => !r.ok);
    console.log('----');
    console.log('TOTAL ' + results.length + ' PASS ' + (results.length - failed.length) + ' FAIL ' + failed.length);
    if (failed.length) { process.exitCode = 1; }
})();
