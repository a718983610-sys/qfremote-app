'use strict';
// G-1 参数映射纠正 · 实际行为验证脚本
// 裁决：QFR-300-BATCH4-MG09-REWORK-20261207-001 §3.1（正确参数表）／§3.4（订正后须重新验证实际行为，不自动签发 PASS）
// 正确合同：
//   maxSessionMs         = 1,800,000 ms（30 分钟，实际会话绝对期限）
//   leaseMaxMs           =   600,000 ms（10 分钟，单次合法任务等待租约上限）
//   leaseRenewIntervalMs =    60,000 ms（60 秒，建议续期频率）
//   _tick 后台节奏       =    10,000 ms（10 秒）
//   RTT 探针 10 秒／应答 8 秒；WS Ping 15 秒／Pong 10 秒；
//   普通会话空闲期限 120 秒；ACK 后连接硬期限 90 秒。
// 运行：node tests/test-g1-parameter-mapping.cjs
//   退出码 0 = 全部检查通过；1 = 任一检查失败。
// 数据：全程只用独立合成数据（合成配置、合成会话、合成 KVM 桩），不读生产
//   配置、不碰真实设备、不联网。
// 方法说明（诚实标注）：
//   (a) §1–§2 直接读运行期配置与构造器默认值（真实运行值）；
//   (b) §4 实测 Bridge 定时器触发 _tick 的真实节拍（约 22 秒，数两次 tick）；
//   (c) §5–§7 的机制探针直接调用与定时器同一函数的 _tick()／_routeLeaseCreate()，
//       以避免为等 30 分钟真实期限而空转——节拍本身已由 §4 实测证明，
//       机制探针只证明“同一段代码按 cfg 值执行回收／钳制”，不冒充已等满 30 分钟；
//   (d) bridge.js 在本树因 G-3 缺 ./tokens／./audit／./notify／./replay 四模块而
//       无法直接加载：本脚本仅在本进程内拦截 Module._resolveFilename，把这四个
//       请求指向 os.tmpdir() 下的合成桩文件，不在 src/ 下新建任何文件
//       （依赖闭包是 B 线范围，本线不碰）；
//   (e) §5 的 _auth 在实例上打桩放行（鉴权本身不在 G-1 验证范围，
//       只为让租约时长代码路径跑起来）；_routeLeaseCreate 的健康门走真实
//       _unifiedHealthAdapter，配健康合成 KVM 桩满足 HEALTHY 条件。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { Readable } = require('stream');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const monoMs = () => Number(process.hrtime.bigint() / 1000000n);

const results = [];
function check(name, fn) {
    try { const detail = fn(); results.push({ name, ok: true, detail }); console.log('PASS ' + name + (detail != null ? ' — ' + detail : '')); }
    catch (e) { results.push({ name, ok: false, err: e }); console.log('FAIL ' + name + ': ' + (e && e.message || e)); }
}
function eq(actual, expected, label) {
    assert.strictEqual(actual, expected, label + ': 实际=' + actual + '，期望=' + expected);
    return label + '=' + actual;
}

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-verify-'));
    process.env.BRIDGE_CONFIG = path.join(tmp, 'no-such-bridge-config.json'); // 不存在 → 走 DEFAULTS

    // ---------- §1 配置值（运行时 loadConfig） ----------
    console.log('== §1 配置值（loadConfig 运行时返回值） ==');
    const { loadConfig, DEFAULTS } = require('../src/config');
    const cfg = loadConfig();
    check('maxSessionMs=1800000（30 分钟）', () => eq(cfg.maxSessionMs, 1800000, 'maxSessionMs'));
    check('leaseMaxMs=600000（10 分钟）', () => eq(cfg.leaseMaxMs, 600000, 'leaseMaxMs'));
    check('leaseRenewIntervalMs=60000（60 秒）', () => eq(cfg.leaseRenewIntervalMs, 60000, 'leaseRenewIntervalMs'));
    check('idleTimeoutMs=120000（120 秒）', () => eq(cfg.idleTimeoutMs, 120000, 'idleTimeoutMs'));
    check('openHardTimeoutMs=90000（90 秒）', () => eq(cfg.openHardTimeoutMs, 90000, 'openHardTimeoutMs'));
    check('frameFreshnessMs=30000（30 秒）', () => eq(cfg.frameFreshnessMs, 30000, 'frameFreshnessMs'));
    check('refreshVerifyMs=12000（12 秒）', () => eq(cfg.refreshVerifyMs, 12000, 'refreshVerifyMs'));
    check('DEFAULTS 与 loadConfig 一致', () => eq(DEFAULTS.maxSessionMs, cfg.maxSessionMs, 'DEFAULTS.maxSessionMs'));

    // ---------- §2 传输层常量（运行时构造器／导出值） ----------
    console.log('== §2 传输层常量（KVM／WS 运行时默认值） ==');
    const { KvmSession } = require('../src/kvm');
    const kvmProbe = new KvmSession({ nodeid: 'node//g1synthetic', creds: { user: 'u', pass: 'p' } });
    check('RTT 探针间隔=10000（10 秒）', () => eq(kvmProbe.rttIntervalMs, 10000, 'rttIntervalMs'));
    check('RTT 应答期限=8000（8 秒）', () => eq(kvmProbe.rttResponseTimeoutMs, 8000, 'rttResponseTimeoutMs'));
    check('RTT 死亡门默认关闭', () => eq(kvmProbe.rttDeathEnabled, false, 'rttDeathEnabled'));
    const wsmod = require('../src/ws-client');
    check('WS Ping 间隔=15000（15 秒）', () => eq(wsmod.DEFAULT_PING_INTERVAL_MS, 15000, 'DEFAULT_PING_INTERVAL_MS'));
    check('WS Pong 应答期限=10000（10 秒）', () => eq(wsmod.DEFAULT_PONG_TIMEOUT_MS, 10000, 'DEFAULT_PONG_TIMEOUT_MS'));

    // ---------- §3 加载 bridge.js（进程内合成桩，仅为加载） ----------
    console.log('== §3 加载 bridge.js（G-3 四模块缺失，进程内合成桩注入，不写 src 文件） ==');
    const srcDir = path.join(__dirname, '..', 'src');
    // bridge.js 顶部的 require('./tokens') 等在文件不存在时连解析都过不去，
    // 故用进程内 Module._resolveFilename 拦截，把这四个请求指向 os.tmpdir()
    // 下的合成桩文件；桩文件不在工作树内，src/ 不新增任何文件。
    const stubDir = path.join(tmp, 'stubs');
    fs.mkdirSync(stubDir, { recursive: true });
    const stubSources = {
        'tokens.js': `'use strict'; class TokenStore { constructor(p) { this.path = p; } verify() { return null; } revoke() {} } module.exports = { TokenStore, extractToken: () => null };`,
        'audit.js': `'use strict'; class AuditLog { constructor(d) { this.dir = d; } append() {} writeAnchor() {} purgeOld() {} } module.exports = { AuditLog, textDetail: () => ({}), keyDetail: () => ({}), mouseDetail: () => ({}), snapshotDetail: () => ({}) };`,
        'notify.js': `'use strict'; class Outbox { constructor(a, b) { this.outboxPath = a; this.acksPath = b; } } module.exports = { Outbox };`,
        'replay.js': `'use strict'; class SessionReplay { static purgeOld() {} } module.exports = { SessionReplay };`,
    };
    for (const [name, src] of Object.entries(stubSources)) fs.writeFileSync(path.join(stubDir, name), src + '\n');
    const origResolve = Module._resolveFilename;
    Module._resolveFilename = function (request, parent, ...rest) {
        if (parent && parent.filename && parent.filename.startsWith(srcDir + path.sep)
            && ['./tokens', './audit', './notify', './replay'].includes(request)) {
            return path.join(stubDir, request.slice(2) + '.js');
        }
        return origResolve.call(this, request, parent, ...rest);
    };
    const { Bridge } = require('../src/bridge');
    check('bridge.js 可加载（Bridge 导出存在）', () => eq(typeof Bridge, 'function', 'typeof Bridge'));

    // ---------- §4 _tick 真实节拍 ----------
    console.log('== §4 _tick 后台节拍实测（约 22 秒） ==');
    const bridgeCfg = {
        sockPath: process.platform === 'win32'
            ? '\\\\.\\pipe\\qfr-g1-' + process.pid + '-' + Math.random().toString(36).slice(2)
            : path.join(tmp, 'bridge.sock'),
        tcpPort: 0,
        tokensPath: path.join(tmp, 'bridge-tokens.json'),
        auditDir: path.join(tmp, 'audit'),
        outboxPath: path.join(tmp, 'outbox.jsonl'),
        acksPath: path.join(tmp, 'acks.jsonl'),
        replayDir: path.join(tmp, 'replays'),
        disabledPath: path.join(tmp, 'DISABLED'),
        coolingPath: path.join(tmp, 'COOLING'),
        whitelist: [],
        controlEnabled: false,
    };
    const bridge = new Bridge(bridgeCfg);
    // _auth 打桩放行（仅 §5 租约探针需要；鉴权本身不在 G-1 验证范围）。
    bridge._auth = () => ({ ok: true, rec: { id: 'tok-g1', role: 'assistant' } });
    const origTick = Bridge.prototype._tick;
    const tickTimes = [];
    Bridge.prototype._tick = function (...a) { tickTimes.push(Date.now()); return origTick.apply(this, a); };
    const t0 = Date.now();
    bridge.start();
    await sleep(22000);
    Bridge.prototype._tick = origTick; // 恢复原型，后续机制探针直接调用原函数
    const intervals = [];
    for (let i = 1; i < tickTimes.length; i++) intervals.push(tickTimes[i] - tickTimes[i - 1]);
    check('_tick 在 22 秒内恰好触发 2 次（10 秒节拍）', () => eq(tickTimes.length, 2, 'tick 次数'));
    check('第 1 次 tick 距启动约 10 秒', () => {
        const d = tickTimes[0] - t0;
        assert.ok(d >= 8000 && d <= 12000, '第 1 次 tick 距启动=' + d + 'ms，期望 8000..12000');
        return '第 1 次 tick 在启动后 ' + d + 'ms';
    });
    check('两次 tick 间隔约 10 秒', () => {
        assert.ok(intervals.length === 1 && intervals[0] >= 8000 && intervals[0] <= 12000, 'tick 间隔=' + JSON.stringify(intervals) + '，期望 [8000..12000]');
        return 'tick 间隔 ' + intervals[0] + 'ms';
    });

    // ---------- 合成会话／KVM 桩（§5–§7 共用） ----------
    function makeFakeKvm(generation) {
        return {
            closed: false, ctrlClosed: false, inputLocked: false, sessionGeneration: generation,
            healthSnapshot: () => ({ rttMisses: 0, ctrlConnected: true, relayConnected: true, rttDeathEnabled: false, inputPausedByHealth: false, rttQualification: 'VERIFIED' }),
            snapshot: () => ({ sessionGeneration: generation, consecutiveRefreshFailures: 0, stale: false, frameComplete: true, frameFresh: true }),
            screenState: () => 'desktop',
            close: async () => {},
        };
    }
    function makeFakeSession(over) {
        const now = monoMs();
        return Object.assign({
            id: 'sess-g1-test', nodeId: 'node//g1synthetic', tokenId: 'tok-g1',
            state: 'live', generation: 1, cancelled: false, inputCancelled: false,
            kvm: makeFakeKvm(1), lease: null,
            openedAtMono: now, lastEffectiveActivityMono: now,
            openedAt: Date.now(), counters: {},
        }, over);
    }
    function fakeReq(bodyObj) {
        const s = new Readable({ read() {} });
        s.push(JSON.stringify(bodyObj)); s.push(null);
        return s;
    }
    function fakeRes() {
        let resolve; const done = new Promise((r) => { resolve = r; });
        const res = { statusCode: 0, body: null, done,
            writeHead(code) { this.statusCode = code; },
            end(body) { this.body = body; resolve(); } };
        return res;
    }
    async function postLease(bodyObj) {
        const req = fakeReq(bodyObj);
        const res = fakeRes();
        await bridge._routeLeaseCreate(req, res, 'sess-g1-test');
        await res.done;
        return { status: res.statusCode, body: JSON.parse(res.body) };
    }

    // ---------- §5 租约语义（真实 _routeLeaseCreate） ----------
    console.log('== §5 租约语义（真实 _routeLeaseCreate 路由） ==');
    bridge.session = makeFakeSession({});
    const rCap = await postLease({ reason: 'download', taskId: 'task-cap', durationMs: 3600000 });
    check('租约请求 3600000ms 被钳制到 600000ms（10 分钟上限）', () => {
        eq(rCap.status, 200, 'HTTP 状态');
        return eq(rCap.body.lease.durationMs, 600000, 'lease.durationMs');
    });
    bridge.session = makeFakeSession({});
    const rDef = await postLease({ reason: 'download', taskId: 'task-default' });
    check('租约不传 durationMs 时默认 60000ms（60 秒续期频率）', () => {
        eq(rDef.status, 200, 'HTTP 状态');
        return eq(rDef.body.lease.durationMs, 60000, 'lease.durationMs');
    });
    check('租约到期时间 = 创建时刻 + durationMs', () => {
        assert.ok(Math.abs(rDef.body.lease.expiresInMs - 60000) < 2000, 'expiresInMs=' + rDef.body.lease.expiresInMs);
        return 'expiresInMs=' + rDef.body.lease.expiresInMs + 'ms';
    });

    // ---------- §6 绝对期限机制探针（cfg 值临时缩小，仅测机制） ----------
    console.log('== §6 绝对期限机制探针（机制用 cfg.maxSessionMs=500ms；合同值 1800000ms 由 §1 证明） ==');
    bridge.cfg.maxSessionMs = 500; // 仅本进程内机制探针；探针后立即恢复
    bridge.session = makeFakeSession({ openedAtMono: monoMs() - 1000, lastEffectiveActivityMono: monoMs() });
    bridge._tick(); // 与定时器调用同一函数
    await sleep(500);
    check('会话超过 maxSessionMs 后被 _tick 以 max-duration 回收', () => {
        assert.strictEqual(bridge.session, null, '会话应已关闭');
        return eq(bridge._lastClosed && bridge._lastClosed.reason, 'max-duration', '关闭原因');
    });
    bridge.cfg.maxSessionMs = 1800000;
    check('机制探针后 maxSessionMs 恢复为 1800000', () => eq(bridge.cfg.maxSessionMs, 1800000, 'maxSessionMs'));

    // ---------- §7 租约到期回收 ----------
    console.log('== §7 租约到期回收（_tick 按租约到期关闭会话） ==');
    bridge.session = makeFakeSession({
        openedAtMono: monoMs(), lastEffectiveActivityMono: monoMs(),
        lease: { reason: 'download', taskId: 'task-expired', createdAtMono: monoMs() - 61000, renewedAtMono: monoMs() - 61000, expiresAtMono: monoMs() - 1000, expiresAt: Date.now() - 1000, durationMs: 60000 },
    });
    bridge._tick();
    await sleep(500);
    check('租约到期后被 _tick 以 lease-expired 回收', () => {
        assert.strictEqual(bridge.session, null, '会话应已关闭');
        return eq(bridge._lastClosed && bridge._lastClosed.reason, 'lease-expired', '关闭原因');
    });

    // ---------- 收尾 ----------
    await bridge.stop();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    const failed = results.filter((r) => !r.ok);
    console.log('----');
    console.log('TOTAL ' + results.length + ' PASS ' + (results.length - failed.length) + ' FAIL ' + failed.length);
    if (failed.length) process.exitCode = 1;
})().catch((e) => { console.error('脚本异常: ' + (e && e.stack || e)); process.exitCode = 1; });
