'use strict';
// U-6 实际取消补正测试（隔离）：对本地假 MeshCentral 服务器实跑。
// 覆盖裁决 §8.3 三项与任务书五类场景：
//   T1  正常连接成功
//   T2a 连接中取消（login 阶段）／T2b（authcookie 等待阶段）／T2c（relay 升级阶段）
//   T2d P2_040 等价复测：硬期限必须真正终止底层连接、无后台续建
//   T3  取消后立即重试（幂等：不重复建会话、不重复占用资源）
//   T4  重复取消（幂等无操作）
//   T5  取消与完成竞态（20 轮，不变量：LIVE⇔资源齐全且未取消；CANCELLED⇔零资源）
//   T6  LIVE 后重复 connect 幂等／T7 并发 connect 拒绝／T8 外部 AbortSignal 取消
// 运行：node tests/test-u6-abort.cjs
const assert = require('assert');
const { startFakeMc } = require('./fake-mc-server');
const { ConnectSession } = require('../src/connect-session');

const NODEID = 'node//faketarget';
const CREDS = { user: 'qf-assistsvc', pass: 'fake-pass' };
const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(e));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms, label) {
    const dl = Date.now() + ms;
    while (Date.now() < dl) { if (cond()) return; await sleep(20); }
    throw new Error('waitFor timeout: ' + label);
}

const results = [];
async function test(name, fn) {
    const t0 = Date.now();
    try { await fn(); results.push({ name, ok: true }); console.log('PASS ' + name + ' (' + (Date.now() - t0) + ' ms)'); }
    catch (e) { results.push({ name, ok: false, err: e }); console.log('FAIL ' + name + ': ' + (e && e.stack || e)); }
}
function newSession(base) { return new ConnectSession({ nodeid: NODEID, creds: CREDS, base }); }

(async () => {
    await test('T1 正常连接成功', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        try {
            const s = newSession(mc.base);
            const out = await s.connect({ timeoutMs: 5000 });
            assert.strictEqual(out, s);
            assert.strictEqual(s.connectState, 'LIVE');
            assert.strictEqual(s.state, 'live');
            assert.strictEqual(s.cancelled, false);
            assert.strictEqual(s.paired, true);
            assert.ok(s.nodesSeen.includes(NODEID), 'nodesSeen contains target');
            assert.strictEqual(mc.stats.loginRequests, 1);
            assert.strictEqual(mc.stats.controlAccepted, 1);
            assert.strictEqual(mc.stats.relayAccepted, 1);
            assert.strictEqual(mc.stats.openControl.size, 1);
            assert.strictEqual(mc.stats.openRelay.size, 1);
            await s.close();
            assert.strictEqual(s.connectState, 'CLOSED');
            await waitFor(() => mc.stats.openControl.size === 0 && mc.stats.openRelay.size === 0, 2000, 'server sockets drained after close');
        } finally { await mc.close(); }
    });

    await test('T2a 连接中取消（login 阶段）', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.loginDelayMs = 5000;
        try {
            const s = newSession(mc.base);
            const t0 = Date.now();
            const p = s.connect({ timeoutMs: 30000 });
            await waitFor(() => mc.stats.loginRequests === 1, 2000, 'login request arrived');
            assert.strictEqual(s.cancel('test-cancel'), true);
            await assert.rejects(p, (e) => e.name === 'AbortError' && e.code === 'CONNECT_CANCELLED');
            const elapsed = Date.now() - t0;
            assert.ok(elapsed < 2500, 'cancel settled fast, elapsed=' + elapsed);
            assert.strictEqual(s.connectState, 'CANCELLED');
            assert.strictEqual(s.cancelled, true);
            assert.strictEqual(s.cancelReason, 'CONNECT_CANCELLED');
            assert.strictEqual(mc.stats.controlAccepted, 0, 'no control connection after login-stage cancel');
            await waitFor(() => mc.stats.loginSocketsClosedEarly >= 1, 2000, 'server saw login socket destroyed');
            const snap = s.snapshot();
            assert.strictEqual(snap.hasCtrl, false); assert.strictEqual(snap.hasRelay, false);
            assert.strictEqual(snap.pendingWaiters, 0); assert.strictEqual(snap.ctrlPingActive, false);
        } finally { await mc.close(); }
    });

    await test('T2b 连接中取消（authcookie 等待阶段）', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.authcookieDelayMs = 5000;
        try {
            const s = newSession(mc.base);
            const t0 = Date.now();
            const p = s.connect({ timeoutMs: 30000 });
            await waitFor(() => mc.stats.controlAccepted === 1, 2000, 'control accepted');
            await sleep(150);
            assert.strictEqual(s.cancel('test-cancel'), true);
            await assert.rejects(p, (e) => e.name === 'AbortError');
            assert.ok(Date.now() - t0 < 2500, 'cancel settled fast');
            assert.strictEqual(s.connectState, 'CANCELLED');
            assert.strictEqual(mc.stats.relayAccepted, 0, 'relay never attempted after cancel');
            await waitFor(() => mc.stats.openControl.size === 0, 2000, 'server saw control socket closed');
            const snap = s.snapshot();
            assert.strictEqual(snap.pendingWaiters, 0);
            assert.strictEqual(snap.ctrlPingActive, false);
            assert.strictEqual(snap.attemptCleanedUp, null, 'attempt released after settle');
        } finally { await mc.close(); }
    });

    await test('T2c 连接中取消（relay 升级阶段）', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.relayDelayMs = 5000;
        try {
            const s = newSession(mc.base);
            const p = s.connect({ timeoutMs: 30000 });
            await waitFor(() => mc.stats.controlAccepted === 1, 2000, 'control accepted');
            await sleep(300); // authcookie+nodes 已完成，relay 升级在途（服务器延迟 5 s 应答）
            assert.strictEqual(s.connectState, 'CONNECTING');
            assert.strictEqual(s.cancel('test-cancel'), true);
            await assert.rejects(p, (e) => e.name === 'AbortError');
            assert.strictEqual(s.connectState, 'CANCELLED');
            assert.strictEqual(mc.stats.relayAccepted, 0, 'relay upgrade never completed');
            await waitFor(() => mc.stats.openControl.size === 0, 2000, 'control socket torn down too');
        } finally { await mc.close(); }
    });

    await test('T2d P2_040 等价复测（硬期限真终止，无后台续建）', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.pairDelayMs = 60000; // 配对永不完成，只能靠期限收尾
        try {
            const s = newSession(mc.base);
            const t0 = Date.now();
            const p = s.connect({ timeoutMs: 800 });
            await assert.rejects(p, (e) => e.code === 'OPEN_TIMEOUT');
            const elapsed = Date.now() - t0;
            assert.ok(elapsed >= 700 && elapsed < 3000, 'deadline fired at ~800 ms, elapsed=' + elapsed);
            assert.strictEqual(s.connectState, 'CANCELLED');
            assert.strictEqual(s.cancelReason, 'OPEN_TIMEOUT');
            await waitFor(() => mc.stats.openControl.size === 0 && mc.stats.openRelay.size === 0, 2000, 'underlying sockets destroyed at deadline');
            const counts = { login: mc.stats.loginRequests, ctrl: mc.stats.controlAccepted, relay: mc.stats.relayAccepted, tunnel: mc.stats.tunnelMsgs };
            await sleep(1500);
            // 缺陷本体复核：期限返回后旧连接不得在后台继续建立/占用
            assert.strictEqual(mc.stats.loginRequests, counts.login, 'no background login after deadline');
            assert.strictEqual(mc.stats.controlAccepted, counts.ctrl, 'no background control after deadline');
            assert.strictEqual(mc.stats.relayAccepted, counts.relay, 'no background relay after deadline');
            assert.strictEqual(mc.stats.openControl.size, 0);
            assert.strictEqual(mc.stats.openRelay.size, 0);
        } finally { await mc.close(); }
    });

    await test('T3 取消后立即重试（幂等）', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.nodesDelayMs = 5000;
        try {
            const s = newSession(mc.base);
            const p1 = s.connect({ timeoutMs: 30000 });
            await waitFor(() => mc.stats.controlAccepted === 1, 2000, 'attempt1 control accepted');
            await sleep(200);
            s.cancel('first-attempt');
            await assert.rejects(p1, (e) => e.name === 'AbortError');
            assert.strictEqual(s.connectState, 'CANCELLED');
            await waitFor(() => mc.stats.openControl.size === 0, 2000, 'attempt1 resources released');
            mc.cfg.nodesDelayMs = 0;
            const genBefore = s.generation;
            await s.connect({ timeoutMs: 5000 }); // 立即重试
            assert.strictEqual(s.connectState, 'LIVE');
            assert.strictEqual(s.generation, genBefore + 1, 'retry uses a new generation');
            assert.strictEqual(mc.stats.controlAccepted, 2, 'exactly one control per attempt');
            assert.strictEqual(mc.stats.relayAccepted, 1, 'relay only from the successful attempt');
            assert.strictEqual(mc.stats.openControl.size, 1, 'exactly one live control socket');
            assert.strictEqual(mc.stats.openRelay.size, 1, 'exactly one live relay socket');
            await s.close();
        } finally { await mc.close(); }
    });

    await test('T4 重复取消（幂等无操作）', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.authcookieDelayMs = 5000;
        try {
            const s = newSession(mc.base);
            assert.strictEqual(s.cancel('idle-cancel'), false, 'cancel on IDLE is a no-op');
            const p = s.connect({ timeoutMs: 30000 });
            await waitFor(() => mc.stats.controlAccepted === 1, 2000, 'control accepted');
            assert.strictEqual(s.cancel('first'), true);
            assert.strictEqual(s.cancel('second'), false, 'cancel during CANCELLING is a no-op');
            await assert.rejects(p, (e) => e.name === 'AbortError');
            assert.strictEqual(s.connectState, 'CANCELLED');
            assert.strictEqual(s.cancel('third'), false, 'cancel after CANCELLED is a no-op');
            assert.strictEqual(s.connectState, 'CANCELLED');
            await waitFor(() => mc.stats.openControl.size === 0, 2000, 'resources released once');
        } finally { await mc.close(); }
    });

    await test('T5 取消与完成竞态（20 轮不变量）', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        try {
            // 计时锚点（2026-12-12 修复时序假设）：取消延迟不再从 connect() 调用
            // 起算——旧锚点隐含假设「login→relay 全程基线延迟 < 110 ms」，机器
            // 负载高时基线本身就超过取消上限，20 轮必然全 CANCELLED、分布断言
            // 假失败（MG-11 复跑两跑 11/12 即此）。新锚点为服务器收到 tunnel
            // 消息的时刻，即配对窗口起点：pairDelayMs 固定 250 ms，取消偏移
            // 跨界分布（0/80/200 在配对完成前、300/500 在完成后，200/300 为
            // 近界竞态），与配对前的基线延迟无关。产品代码与断言均未改。
            const cancelDelays = [0, 80, 200, 300, 500];
            let liveCount = 0, cancelledCount = 0;
            for (let i = 0; i < 20; i++) {
                mc.cfg.pairDelayMs = 250;
                const s = newSession(mc.base);
                const tunnelBefore = mc.stats.tunnelMsgs;
                const p = s.connect({ timeoutMs: 5000 });
                p.catch(() => {});
                const cd = cancelDelays[i % cancelDelays.length];
                (async () => {
                    const dl = Date.now() + 4000;
                    while (mc.stats.tunnelMsgs === tunnelBefore && Date.now() < dl) await sleep(1);
                    if (mc.stats.tunnelMsgs === tunnelBefore) return; // 锚点未达，结算/不变量断言会暴露失败
                    setTimeout(() => { s.cancel('race-' + i); }, cd);
                })();
                await s.settled();
                if (s.connectState === 'LIVE') {
                    liveCount += 1;
                    assert.strictEqual(s.cancelled, false, 'iter ' + i + ': LIVE must not be cancelled');
                    assert.strictEqual(mc.stats.openControl.size, 1, 'iter ' + i + ': LIVE has exactly one control');
                    assert.strictEqual(mc.stats.openRelay.size, 1, 'iter ' + i + ': LIVE has exactly one relay');
                    await s.close();
                } else if (s.connectState === 'CANCELLED') {
                    cancelledCount += 1;
                    assert.strictEqual(s.cancelled, true, 'iter ' + i + ': CANCELLED flag set');
                    assert.strictEqual(s.snapshot().hasCtrl, false, 'iter ' + i + ': no ctrl ref');
                    assert.strictEqual(s.snapshot().hasRelay, false, 'iter ' + i + ': no relay ref');
                } else {
                    throw new Error('iter ' + i + ': unexpected terminal state ' + s.connectState);
                }
                await waitFor(() => mc.stats.openControl.size === 0 && mc.stats.openRelay.size === 0, 2000, 'iter ' + i + ' sockets drained');
            }
            console.log('  T5 分布：LIVE ' + liveCount + ' 轮／CANCELLED ' + cancelledCount + ' 轮');
            assert.ok(liveCount > 0 && cancelledCount > 0, 'race must produce both outcomes across iterations');
        } finally { await mc.close(); }
    });

    await test('T6 LIVE 后重复 connect 幂等', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        try {
            const s = newSession(mc.base);
            await s.connect({ timeoutMs: 5000 });
            const before = { login: mc.stats.loginRequests, ctrl: mc.stats.controlAccepted, relay: mc.stats.relayAccepted };
            const again = await s.connect({ timeoutMs: 5000 });
            assert.strictEqual(again, s);
            assert.strictEqual(s.connectState, 'LIVE');
            assert.strictEqual(mc.stats.loginRequests, before.login, 'no duplicate login');
            assert.strictEqual(mc.stats.controlAccepted, before.ctrl, 'no duplicate control');
            assert.strictEqual(mc.stats.relayAccepted, before.relay, 'no duplicate relay');
            await s.close();
        } finally { await mc.close(); }
    });

    await test('T7 并发 connect 拒绝', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.authcookieDelayMs = 5000;
        try {
            const s = newSession(mc.base);
            const p1 = s.connect({ timeoutMs: 30000 });
            await waitFor(() => mc.stats.controlAccepted === 1, 2000, 'control accepted');
            await assert.rejects(s.connect({ timeoutMs: 5000 }), (e) => e.code === 'CONNECT_IN_PROGRESS');
            assert.strictEqual(mc.stats.controlAccepted, 1, 'still exactly one attempt');
            s.cancel('cleanup');
            await assert.rejects(p1, (e) => e.name === 'AbortError');
            assert.strictEqual(s.connectState, 'CANCELLED');
        } finally { await mc.close(); }
    });

    await test('T8 外部 AbortSignal 取消', async () => {
        const mc = await startFakeMc({ nodeid: NODEID });
        mc.cfg.nodesDelayMs = 5000;
        try {
            const s = newSession(mc.base);
            const ext = new AbortController();
            const p = s.connect({ timeoutMs: 30000, signal: ext.signal });
            await waitFor(() => mc.stats.controlAccepted === 1, 2000, 'control accepted');
            await sleep(200);
            ext.abort();
            await assert.rejects(p, (e) => e.name === 'AbortError');
            assert.strictEqual(s.connectState, 'CANCELLED');
            await waitFor(() => mc.stats.openControl.size === 0 && mc.stats.openRelay.size === 0, 2000, 'resources released');
        } finally { await mc.close(); }
    });

    await test('T9 无未处理拒绝', async () => {
        await sleep(300);
        assert.strictEqual(unhandled.length, 0, 'unhandled rejections: ' + unhandled.map(String).join(' | '));
    });

    const failed = results.filter((r) => !r.ok);
    console.log('----');
    console.log('TOTAL ' + results.length + ' PASS ' + (results.length - failed.length) + ' FAIL ' + failed.length);
    if (failed.length) { process.exitCode = 1; }
})();
