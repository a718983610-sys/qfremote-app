'use strict';
// QFRemote 桥接线 U-6 实际取消补正 —— 隔离实施（2026-12-07，未合入、未部署）。
//
// 依据：GAP-D staging 裁决（QFR-300-BRIDGE-GAPD-STAGING-APPLICATION-20261206-001）
// §8.3 补正三项：①实际 AbortController；②取消后状态机；③取消后重试与幂等。
// 合同：SHARED-CONTRACT-V2 §8.3（opening 取消必须真正终止底层等待、请求及
// socket，不只是 Promise.race() 提前返回）、§8.1（关闭顺序）、§8.5（旧任务
// 失效与资源回收）、§9.1（状态枚举）、§9.2（关闭原因枚举）。
//
// 本文件是候选 kvm.js `KvmSession.connect()` 连接建立序列的最小可运行子集：
// 步骤与候选逐项对应（login → control WS → authcookie → nodes 可见性核查 →
// relay WS → tunnel 消息 → 配对等待），但全部等待改为事件驱动＋AbortSignal
// 贯穿，取消时真正销毁在途请求/socket/定时器并回收已取得的资源。
//
// 与候选的两处有意差异（REPORT.md 有完整登记）：
//  (a) 配对判定：候选由桌面二进制协议解析置 paired/screenW；本子集以 relay
//      上首个 agent 应答消息作为配对信号。桌面协议解析属 P2 范围，不在
//      「连接建立与取消」冻结范围内（裁决 §3.1 对 P2_040 复测的范围冻结）。
//  (b) 控制通道在 CONNECTING 期间被对端关闭时，本子集立即以 CONTROL_CLOSED
//      拒绝在途等待（候选仅记 ctrlClosed 标志、等待各自超时）；这是生命周期
//      收敛，不改变报文语义。
//
// 状态机（connectState 为独立字段，不扩展合同 §9.1 的 session.state 枚举；
// 映射关系见 state getter 与 REPORT.md 对应表）：
//   IDLE → CONNECTING → LIVE → CLOSING → CLOSED
//   CONNECTING → CANCELLING → CANCELLED（cancel() 或外部 signal 或硬期限）
//   CONNECTING → FAILED（非取消类失败，资源同样全量回收）
//   CANCELLED／FAILED／CLOSED → CONNECTING（重试；新代次、先回收后建立）
const mc = require('./mc-session');

const AUTHCOOKIE_TIMEOUT_MS = 8000; // 沿用候选 kvm.connect() 的 8 秒
const NODES_TIMEOUT_MS = 8000;      // 沿用候选 kvm.connect() 的 8 秒
const DEFAULT_CONNECT_TIMEOUT_MS = 30000; // 沿用候选 kvm.connect(timeoutMs = 30000)
const CTRL_PING_INTERVAL_MS = 29000;      // 沿用候选控制通道 29 秒 ping

function abortError(reason) {
    if (reason instanceof Error) return reason;
    const e = new Error('CONNECT_ABORTED: connection attempt aborted');
    e.name = 'AbortError'; e.code = 'ABORT_ERR';
    return e;
}
function cancelError(reasonText) {
    const e = new Error('CONNECT_CANCELLED: ' + (reasonText || 'cancelled by caller'));
    e.name = 'AbortError'; e.code = 'CONNECT_CANCELLED';
    return e;
}
function isAbortError(e) {
    return !!e && (e.name === 'AbortError' || e.code === 'ABORT_ERR' || e.code === 'CONNECT_CANCELLED' || e.code === 'OPEN_TIMEOUT');
}
// 逐字复制候选 kvm.js 的 parseVisibleNodes（节点可见性判定语义不变）。
function parseVisibleNodes(nodesMsg) {
    const out = [];
    const nodes = nodesMsg && nodesMsg.nodes;
    if (!nodes || typeof nodes !== 'object') return out;
    for (const meshId of Object.keys(nodes)) {
        const arr = nodes[meshId];
        if (!Array.isArray(arr)) continue;
        for (const n of arr) { if (n && typeof n._id === 'string') out.push(n._id); }
    }
    return out;
}

class ConnectSession {
    // Shared cancellation lifecycle; does not establish a transport or confer authority.
    static cancellation(parent, onCancel = () => {}, mapReason = r => r) {
        const c = new AbortController();
        const abort = r => { if (!c.signal.aborted) { try { onCancel(); } finally { c.abort(r); } } };
        const receive = () => abort(mapReason(parent.reason));
        if (parent) {
            if (parent.aborted) receive();
            else parent.addEventListener('abort', receive, { once: true });
        }
        return { signal: c.signal, abort, detach() { if (parent) parent.removeEventListener('abort', receive); } };
    }

    constructor({ nodeid, creds, base = null, onEvent = null } = {}) {
        if (!nodeid) throw new Error('ConnectSession: nodeid required');
        if (!creds || !creds.user || !creds.pass) throw new Error('ConnectSession: creds {user, pass} required');
        this.nodeid = nodeid;
        this.creds = creds;
        this.base = base; // null → mc-session 默认 BASE；隔离测试指向本地假服务器
        this.onEvent = typeof onEvent === 'function' ? onEvent : null;

        this.connectState = 'IDLE';
        this.cancelled = false;   // 映射候选 bridge 会话 sess.cancelled
        this.generation = 0;      // 每次连接尝试递增（合同 §1.2：新尝试不复用旧资源）
        this.cancelReason = null; // ABORT_ERR／CONNECT_CANCELLED／OPEN_TIMEOUT
        this.lastError = null;
        this.paired = false;
        this.nodesSeen = [];
        this.ctrlClosed = false;
        this.ctrl = null;         // 当前尝试的 control WS（LIVE 后保持）
        this.relay = null;        // 当前尝试的 relay WS（LIVE 后保持）
        this._attempt = null;
        this._inflight = null;
    }

    // 合同 §9.1 的 session.state 映射视图（不扩展枚举本身）。
    get state() {
        switch (this.connectState) {
            case 'CONNECTING': case 'CANCELLING': return 'opening';
            case 'LIVE': return 'live';
            case 'CLOSING': return 'closing';
            default: return 'idle'; // IDLE／CANCELLED／FAILED／CLOSED
        }
    }

    _log(ev, extra = {}) { if (this.onEvent) { try { this.onEvent({ t: Date.now(), ev, ...extra }); } catch (e) {} } }
    _setState(s) { this.connectState = s; this._log('connect-state', { state: s, generation: this.generation }); }

    snapshot() {
        const a = this._attempt;
        return {
            connectState: this.connectState, state: this.state,
            cancelled: this.cancelled, generation: this.generation,
            cancelReason: this.cancelReason,
            hasCtrl: !!this.ctrl, hasRelay: !!this.relay,
            pendingWaiters: a ? a.waiters.size : 0,
            ctrlPingActive: !!(a && a.ctrlPing),
            attemptCleanedUp: a ? a.cleanedUp : null,
        };
    }

    // 公开 connect()：记录在途 Promise 供 cancel 后等待结算（settled()）。
    connect(opts = {}) {
        const p = this._connect(opts);
        this._inflight = p;
        p.catch(() => {}); // 防未处理拒绝；调用方仍从返回的 p 取得结果
        return p;
    }
    async settled() { if (this._inflight) { try { await this._inflight; } catch (e) {} } }

    async _connect(opts = {}) {
        // 幂等（裁决 §8.3③）：已 LIVE 时重复 connect 直接返回现有会话，
        // 不重复建会话、不重复占用资源。
        if (this.connectState === 'LIVE') { this._log('connect-idempotent-live', { generation: this.generation }); return this; }
        // 并发 connect 拒绝：同一时刻只允许一个连接尝试，杜绝双份资源。
        if (this.connectState === 'CONNECTING' || this.connectState === 'CANCELLING' || this.connectState === 'CLOSING') {
            const e = new Error('CONNECT_IN_PROGRESS: a connect/close attempt is already in flight');
            e.code = 'CONNECT_IN_PROGRESS';
            throw e;
        }
        // 重试前先全量回收上一尝试残留（若有），不带半开状态进入新尝试。
        if (this._attempt) { await this._cleanupAttempt(this._attempt); this._attempt = null; this.ctrl = null; this.relay = null; }

        const external = opts.signal || null;
        const controller = ConnectSession.cancellation(external, undefined, abortError);
        const attempt = {
            controller, cleanedUp: false, waiters: new Set(),
            ctrlPing: null, ctrl: null, relay: null,
            cookieHeader: '', authCookie: '', relayCookie: '',
        };
        this._attempt = attempt;
        this.generation += 1;
        this.cancelled = false; this.cancelReason = null; this.lastError = null;
        this.paired = false; this.ctrlClosed = false;
        this._setState('CONNECTING');

        // abort 瞬间拒绝全部在途等待（authcookie／nodes／配对）：取消必须立即
        // 生效，不得等等待自身的超时到点才结算。
        controller.signal.addEventListener('abort', () => {
            this._rejectWaiters(attempt, abortError(controller.signal.reason));
        }, { once: true });
        // 硬期限（合同 §8.3／§十：ACK 后连接阶段硬上限的 connect 段）：期限到点
        // abort 本尝试——真正终止底层请求/socket，而不是 Promise.race 提前返回
        // 后任由旧连接在后台继续建立（P2_040 缺陷本体）。
        const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_CONNECT_TIMEOUT_MS;
        const deadlineTimer = setTimeout(() => {
            const e = new Error('OPEN_TIMEOUT: connect did not complete within ' + timeoutMs + ' ms');
            e.code = 'OPEN_TIMEOUT';
            controller.abort(e);
        }, timeoutMs);
        if (deadlineTimer.unref) deadlineTimer.unref();

        const signal = controller.signal;
        const mcOpts = { signal }; if (this.base) mcOpts.base = this.base;
        try {
            // 步骤 1：登录（候选 kvm.connect 首步；mc.login）。
            const login = await mc.login(this.creds.user, this.creds.pass, mcOpts);
            if (!login.jar.size) throw new Error('AUTH_FAIL: login issued no xid');
            attempt.cookieHeader = login.cookieHeader;
            this._throwIfAborted(signal);

            // 步骤 2：控制通道 WS（候选 mc.connectControl）。
            attempt.ctrl = await mc.connectControl(attempt.cookieHeader, mcOpts);
            this.ctrl = attempt.ctrl;
            this._throwIfAborted(signal);
            this._wireCtrl(attempt);
            attempt.ctrlPing = setInterval(() => { try { attempt.ctrl.sendText(JSON.stringify({ action: 'ping' })); } catch (e) {} }, CTRL_PING_INTERVAL_MS);
            if (attempt.ctrlPing.unref) attempt.ctrlPing.unref();

            // 步骤 3：authcookie（候选以 100 ms 轮询等待；本子集改为事件驱动
            // 可取消等待，语义与期限不变）。
            attempt.ctrl.sendText(JSON.stringify({ action: 'authcookie' }));
            const authMsg = await this._waitFor(attempt, (m) => m.action === 'authcookie', AUTHCOOKIE_TIMEOUT_MS, 'CONTROL_FAIL: no authcookie');
            attempt.authCookie = authMsg.cookie || ''; attempt.relayCookie = authMsg.rcookie || '';
            if (!attempt.authCookie) throw new Error('CONTROL_FAIL: no authcookie');
            this._throwIfAborted(signal);

            // 步骤 4：节点可见性核查（只读；候选同款判定）。
            attempt.ctrl.sendText(JSON.stringify({ action: 'nodes' }));
            const nodesMsg = await this._waitFor(attempt, (m) => m.action === 'nodes', NODES_TIMEOUT_MS, 'CONTROL_FAIL: no nodes reply');
            this.nodesSeen = parseVisibleNodes(nodesMsg);
            if (!this.nodesSeen.includes(this.nodeid)) throw new Error('NODE_NOT_VISIBLE: target nodeid not in control-channel visible set');
            this._throwIfAborted(signal);

            // 步骤 5：relay WS（候选 mc.connectRelay）。
            const tunnelid = Math.random().toString(36).substring(2) + Math.random().toString(36).substring(2);
            attempt.relay = await mc.connectRelay(attempt.cookieHeader, this.nodeid, tunnelid, attempt.authCookie, mcOpts);
            this.relay = attempt.relay;
            this._throwIfAborted(signal);

            // 步骤 6：tunnel 消息（候选同款报文）。
            const rurl = '*/meshrelay.ashx?p=2&nodeid=' + this.nodeid + '&id=' + tunnelid + (attempt.relayCookie ? ('&rauth=' + attempt.relayCookie) : '');
            attempt.ctrl.sendText(JSON.stringify({ action: 'msg', type: 'tunnel', nodeid: this.nodeid, value: rurl, usage: 2 }));

            // 步骤 7：配对等待（子集差异 (a)：以 relay 首个 agent 应答为配对信号）。
            await this._waitPair(attempt, timeoutMs);
            this._throwIfAborted(signal);

            clearTimeout(deadlineTimer);
            controller.detach();
            this.paired = true;
            this._setState('LIVE');
            this._log('connected', { generation: this.generation, nodesSeen: this.nodesSeen.length });
            return this;
        } catch (e) {
            clearTimeout(deadlineTimer);
            controller.detach();
            const aborted = isAbortError(e) || signal.aborted;
            // 取消与失败都走同一全量回收：不得留下半开状态（裁决 §8.3②）。
            await this._cleanupAttempt(attempt);
            if (this._attempt === attempt) this._attempt = null;
            this.ctrl = null; this.relay = null;
            if (aborted) {
                const reason = signal.reason;
                this.cancelled = true;
                this.cancelReason = (reason && reason.code) || 'ABORT_ERR';
                this.lastError = abortError(reason);
                this._setState('CANCELLED');
                throw this.lastError;
            }
            this.lastError = e;
            this._setState('FAILED');
            throw e;
        }
    }

    // 取消在途连接尝试（CONNECTING 时有效）。LIVE 时语义为关闭会话（走
    // close()）；其余状态为幂等无操作。返回是否真正发起了取消/关闭。
    cancel(reasonText) {
        if (this.connectState === 'CONNECTING' && this._attempt) {
            this._setState('CANCELLING');
            this._attempt.controller.abort(cancelError(reasonText));
            return true;
        }
        if (this.connectState === 'LIVE') { this.close().catch(() => {}); return true; }
        return false;
    }

    async close() {
        if (this.connectState === 'CONNECTING') { this.cancel(); await this.settled(); return; }
        if (this.connectState !== 'LIVE') return;
        this._setState('CLOSING');
        if (this._attempt) { await this._cleanupAttempt(this._attempt); this._attempt = null; }
        this.ctrl = null; this.relay = null;
        this.paired = false;
        this._setState('CLOSED');
    }

    _throwIfAborted(signal) { if (signal.aborted) throw abortError(signal.reason); }

    _wireCtrl(attempt) {
        attempt.ctrl.onmessage = (data, isBinary) => {
            if (isBinary) return;
            let m; try { m = JSON.parse(data); } catch (e) { return; }
            if (m.action === 'ping') { try { attempt.ctrl.sendText(JSON.stringify({ action: 'pong' })); } catch (e) {} return; }
            for (const w of [...attempt.waiters]) {
                if (w.kind === 'ctrl' && w.pred(m)) {
                    attempt.waiters.delete(w);
                    if (w.timer) clearTimeout(w.timer);
                    w.res(m);
                }
            }
        };
        attempt.ctrl.onclose = () => {
            this.ctrlClosed = true;
            this._log('control-closed', { generation: this.generation });
            // 子集差异 (b)：CONNECTING 期间控制通道关闭 → 在途等待立即失败，
            // 不悬挂到各自超时。清理路径重复拒绝为无操作（waiter 已 settled）。
            if (this.connectState === 'CONNECTING' || this.connectState === 'CANCELLING') {
                const e = new Error('CONTROL_CLOSED: control channel closed during connect');
                e.code = 'CONTROL_CLOSED';
                this._rejectWaiters(attempt, e);
            }
        };
    }

    _waitFor(attempt, pred, ms, timeoutMsg) {
        return new Promise((resolve, reject) => {
            const w = { kind: 'ctrl', pred, res: resolve, rej: reject, timer: null, settled: false };
            const res0 = resolve, rej0 = reject;
            w.res = (v) => { if (w.settled) return; w.settled = true; res0(v); };
            w.rej = (e) => { if (w.settled) return; w.settled = true; rej0(e); };
            w.timer = setTimeout(() => {
                attempt.waiters.delete(w);
                const e = new Error(timeoutMsg); e.code = 'STEP_TIMEOUT';
                w.rej(e);
            }, ms);
            if (w.timer.unref) w.timer.unref();
            attempt.waiters.add(w);
        });
    }

    _waitPair(attempt, ms) {
        return new Promise((resolve, reject) => {
            const w = { kind: 'pair', res: null, rej: null, timer: null, settled: false };
            w.res = (v) => { if (w.settled) return; w.settled = true; resolve(v); };
            w.rej = (e) => { if (w.settled) return; w.settled = true; reject(e); };
            w.timer = setTimeout(() => {
                attempt.waiters.delete(w);
                const e = new Error('RELAY_TIMEOUT: agent never paired (device offline?)'); e.code = 'STEP_TIMEOUT';
                w.rej(e);
            }, ms);
            if (w.timer.unref) w.timer.unref();
            attempt.waiters.add(w);
            attempt.relay.onmessage = (data, isBinary) => {
                // 子集差异 (a)：首个 agent 应答即配对信号（候选为桌面协议解析）。
                attempt.waiters.delete(w);
                if (w.timer) clearTimeout(w.timer);
                w.res({ data, isBinary });
            };
            attempt.relay.onclose = () => {
                attempt.waiters.delete(w);
                if (w.timer) clearTimeout(w.timer);
                const e = new Error('RELAY_CLOSED: relay closed during pairing');
                e.code = 'RELAY_CLOSED';
                w.rej(e);
            };
        });
    }

    _rejectWaiters(attempt, err) {
        for (const w of [...attempt.waiters]) {
            attempt.waiters.delete(w);
            if (w.timer) clearTimeout(w.timer);
            w.rej(err);
        }
    }

    // 全量回收（幂等）：停 ping 定时器、拒绝并清除全部在途等待、关闭已取得的
    // 双 WS（先 close 帧、再 terminate 强制销毁，确保对端立即观察到关闭）。
    async _cleanupAttempt(attempt) {
        if (!attempt || attempt.cleanedUp) return;
        attempt.cleanedUp = true;
        if (attempt.ctrlPing) { clearInterval(attempt.ctrlPing); attempt.ctrlPing = null; }
        this._rejectWaiters(attempt, abortError(attempt.controller && attempt.controller.signal.reason));
        for (const ws of [attempt.relay, attempt.ctrl]) {
            if (!ws) continue;
            try { ws.close(); } catch (e) {}
            try { ws.terminate(); } catch (e) {}
        }
        attempt.relay = null; attempt.ctrl = null;
        this._log('attempt-cleaned', { generation: this.generation });
    }
}

module.exports = { ConnectSession, parseVisibleNodes, isAbortError };
