'use strict';
// Minimal RFC6455 WebSocket client for Node (zero dependencies, no browser).
// Supports: TLS (wss) with self-signed certs, client frame masking,
// fragmentation reassembly, ping->pong, 16/64-bit payload lengths.
//
// Provenance: adapted from mc-direct/ws.js (2026-10-29 live-proven against
// app.qfremote.top:8443). Byte-level behaviour unchanged; only the header
// comment and the User-Agent string are bridge-specific.
//
// 2026-12-04 P1 实施（隔离候选，未部署；SHARED-CONTRACT §三/§六）：
//  - connect() 增加 WS 升级期限 connectTimeoutMs（默认 WS_CONNECT_TIMEOUT_MS =
//    15,000 ms；原先无期限，服务器无响应时永久挂起）。
//  - sendText/sendBinary 返回 Promise<SendResult>（SENT_ACCEPTED / NOT_SENT_CLOSED /
//    SEND_FAILED / BACKPRESSURED），永不 reject；以 socket.write 回调为准，
//    高于 sendHighWaterMark（默认 1 MiB）时等排空，总等待上限 sendWaitMs（默认 5,000 ms）。
//    注：BACKPRESSURED 仅表示“期限内未确认”，帧可能仍已发出，调用方不得假定未发、
//    不得对非幂等负载盲目重发。
//  - 类内建 Ping/Pong 保活（默认 15 s 间隔 / 10 s 应答诊断期限；不据此关闭；
//    pong 按 4 字节序号匹配）。注：WS 层 Ping/Pong 只验证到 MeshCentral 服务器这一跳，
//    到被控电脑的存活由 kvm.js 的 RTT 探针验证，两者不可互相替代。
//  - keepAlive（默认开）与 socketTimeoutMs（默认 0＝关闭）作用于底层 TCP socket。
//  - close() 幂等；新增 terminate()（强制销毁）；关闭时在途写入以 NOT_SENT_CLOSED 结算。
// 2026-12-04 GAP-C 实施（隔离候选，未部署；裁决 §十七 UG-F04、合同 §5.3）：
//  - 关闭结算改为三态：write 未调用 → NOT_SENT_CLOSED；write 已调用但写回调未确认 →
//    UNKNOWN_OUTCOME（SendResult 新增第五态，裁决 §17.4 明文要求）；write 已调用且写回调
//    已确认 → SENT_ACCEPTED（帧已离开本进程；桥层映射为 SENT_UNCONFIRMED，远端效果仍
//    未证实）。旧“一律 NOT_SENT_CLOSED”是 UG-F04 缺陷行为：write() 已调用后不得假报未发。
//    每等待器跟踪 writeStarted（socket.write 调用前置 true）与 writeConfirmed
//    （写回调无错时置 true）；_checkDrain 关闭分支同理。
// 不变：帧编解码、掩码、分片重组、收到 ping 自动回 pong、onmessage/onclose 赋值式回调、
// connect(url, headers) 导出签名（新增可选第 3 参 opts）。
const https = require('https');
const crypto = require('crypto');
const { performance } = require('perf_hooks');

const WS_CONNECT_TIMEOUT_MS = 15000;      // WS 升级期限（SHARED-CONTRACT §六）
const DEFAULT_SEND_WAIT_MS = 5000;        // 写入等待上限
const DEFAULT_SEND_HIGH_WATER_MARK = 1024 * 1024; // 1 MiB：高于此水位才进入排空等待
const DEFAULT_PING_INTERVAL_MS = 15000;   // Ping 间隔（裁决 Q1(b)）
const DEFAULT_PONG_TIMEOUT_MS = 10000;    // 单次 Pong 应答期限（裁决 Q1(b)）
const DEFAULT_PONG_MISS_LIMIT = 2;        // Legacy diagnostic threshold, never a closure gate.
const DEFAULT_KEEPALIVE_INITIAL_DELAY_MS = 30000;
const DRAIN_POLL_MS = 25;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const MAX_FRAGMENTS = 65536;

function nowMs() { return performance.now(); } // 单调时钟（裁决 Q1(c)）
let _nextSocketId = 1;

// 2026-12-07 U-6 补正（隔离实施，GAP-D 裁决 §8.3①）：connect() 新增
// opts.signal（AbortSignal）支持——abort 时 destroy 在途升级请求（连同
// 底层 socket），使取消真正终止底层连接，而不是仅让上层提前返回。
// 除此一处外与候选原件逐字节一致（见 REPORT.md 对应表）。
function abortErrorFrom(signal) {
    if (signal && signal.reason instanceof Error) return signal.reason;
    const e = new Error('WS_CONNECT_ABORTED: connection attempt aborted');
    e.name = 'AbortError'; e.code = 'ABORT_ERR';
    return e;
}

function connect(urlStr, headers = {}, opts = {}) {
    return new Promise((resolve, reject) => {
        const signal = opts.signal || null;
        if (signal && signal.aborted) { reject(abortErrorFrom(signal)); return; }
        const u = new URL(urlStr);
        const key = crypto.randomBytes(16).toString('base64');
        const connectTimeoutMs = Number.isFinite(opts.connectTimeoutMs) && opts.connectTimeoutMs > 0
            ? opts.connectTimeoutMs : WS_CONNECT_TIMEOUT_MS;
        const req = https.request({
            hostname: u.hostname,
            port: u.port || 443,
            path: u.pathname + u.search,
            method: 'GET',
            rejectUnauthorized: false,
            headers: Object.assign({
                'Connection': 'Upgrade',
                'Upgrade': 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': key,
            }, headers),
        });
        let settled = false;
        const onAbort = () => { req.destroy(abortErrorFrom(signal)); };
        const cleanup = () => {
            clearTimeout(timeout);
            if (signal) signal.removeEventListener('abort', onAbort);
        };
        const done = (fn, val) => { if (settled) return; settled = true; cleanup(); fn(val); };
        const timeout = setTimeout(() => {
            req.destroy(new Error('WS_CONNECT_TIMEOUT: upgrade did not complete within ' + connectTimeoutMs + ' ms'));
        }, connectTimeoutMs);
        if (timeout.unref) timeout.unref();
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        req.on('upgrade', (res, socket, head) => {
            if (settled || (signal && signal.aborted)) {
                socket.destroy();
                if (!settled) done(reject, abortErrorFrom(signal));
                return;
            }
            if (res.statusCode !== 101) { done(reject, new Error('WS upgrade failed: ' + res.statusCode)); socket.destroy(); return; }
            const ws = new WS(socket, head, opts);
            done(resolve, ws);
        });
        req.on('response', (res) => { res.resume(); done(reject, new Error('WS upgrade refused, HTTP ' + res.statusCode)); });
        req.on('error', (err) => { done(reject, err); });
        req.end();
    });
}

class WS {
    constructor(socket, head, opts = {}) {
        this.socket = socket;
        this.id = _nextSocketId++;
        this.buf = Buffer.alloc(0);
        this._partial = null;
        this._early = [];
        this._earlyBytes = 0;
        this.fragBytes = 0;
        this.fragOpcode = -1;
        this.fragChunks = [];
        this.onmessage = null; // (data, isBinary)
        this.onclose = null;
        this.onTransportEvent = typeof opts.onTransportEvent === 'function' ? opts.onTransportEvent : null;
        this.closed = false;
        this._closing = false;
        this._drainWaiters = new Set();
        this._pingTimer = null;
        this._pongTimer = null;
        this._pongMisses = 0;
        this._pingPending = false;
        this._pingSeq = 0;
        this._pingToken = 0;
        this._lastPongAt = null;
        this.pingEnabled = opts.pingEnabled !== false;
        this.pingIntervalMs = Number.isFinite(opts.pingIntervalMs) && opts.pingIntervalMs > 0 ? opts.pingIntervalMs : DEFAULT_PING_INTERVAL_MS;
        this.pongTimeoutMs = Number.isFinite(opts.pongTimeoutMs) && opts.pongTimeoutMs > 0 ? opts.pongTimeoutMs : DEFAULT_PONG_TIMEOUT_MS;
        this.pongMissLimit = Number.isFinite(opts.pongMissLimit) && opts.pongMissLimit > 0 ? Math.floor(opts.pongMissLimit) : DEFAULT_PONG_MISS_LIMIT;
        this.sendWaitMs = Number.isFinite(opts.sendWaitMs) && opts.sendWaitMs >= 0 ? opts.sendWaitMs : DEFAULT_SEND_WAIT_MS;
        this.sendHighWaterMark = Number.isFinite(opts.sendHighWaterMark) && opts.sendHighWaterMark >= 0 ? opts.sendHighWaterMark : DEFAULT_SEND_HIGH_WATER_MARK;
        this.keepAlive = opts.keepAlive !== false;
        this.keepAliveInitialDelayMs = Number.isFinite(opts.keepAliveInitialDelayMs) && opts.keepAliveInitialDelayMs >= 0 ? opts.keepAliveInitialDelayMs : DEFAULT_KEEPALIVE_INITIAL_DELAY_MS;
        this.socketTimeoutMs = Number.isFinite(opts.socketTimeoutMs) && opts.socketTimeoutMs > 0 ? opts.socketTimeoutMs : 0;
        // Short control messages must not wait for a previous small write.
        if (typeof socket.setNoDelay === 'function') socket.setNoDelay(true);
        socket.on('data', (d) => this._feed(d));
        socket.on('close', () => this._emitClose());
        socket.on('error', () => this._emitClose());
        if (this.keepAlive && typeof socket.setKeepAlive === 'function') {
            try { socket.setKeepAlive(true, this.keepAliveInitialDelayMs); } catch (e) {}
        }
        if (this.socketTimeoutMs > 0 && typeof socket.setTimeout === 'function') {
            try {
                socket.setTimeout(this.socketTimeoutMs);
                socket.on('timeout', () => this._onSocketTimeout());
            } catch (e) {}
        }
        if (head && head.length) this._feed(head);
        if (!this.closed && this.pingEnabled) this._startPing();
    }

    // The HTTP upgrade may already contain the relay pairing message. The
    // caller cannot attach a handler until connect() returns its WS.
    get onmessage() { return this._onmessage; }
    set onmessage(handler) {
        this._onmessage = handler;
        if (!handler || !this._early.length) return;
        const early = this._early;
        this._early = [];
        this._earlyBytes = 0;
        for (const [payload, opcode] of early) {
            if (this.closed) break;
            this._deliver(payload, opcode);
        }
    }

    get readyState() { return this.closed ? 3 : 1; } // 3=CLOSED, 1=OPEN（与 ws 包数值一致）

    getStats() {
        return {
            id: this.id, readyState: this.readyState, closed: this.closed,
            queuedBytes: this._queuedBytes(),
            pongMisses: this._pongMisses, lastPongAt: this._lastPongAt,
            pingPending: this._pingPending, drainWaiters: this._drainWaiters.size,
        };
    }

    _emitClose() {
        if (this.closed) return;
        this.closed = true;
        this.buf = Buffer.alloc(0);
        this._partial = null;
        this.fragChunks = [];
        this.fragBytes = 0;
        this._early = [];
        this._earlyBytes = 0;
        this._stopPing();
        // GAP-C (UG-F04 / 合同 §5.3 / 裁决 §17.4)：关闭时按写入确认状态结算在途写入，
        // 不得一律 NOT_SENT_CLOSED——write() 已调用且回调已确认后帧已离开本进程，
        // 再报 NOT_SENT_CLOSED 是假报；write() 已调用但回调未确认时，结果未知。
        for (const w of [...this._drainWaiters]) {
            if (w.timer) clearTimeout(w.timer);
            w.resolve(this._closeSettlement(w));
        }
        this._drainWaiters.clear();
        if (this.onclose) this.onclose();
    }
    // 关闭结算三态（UG-F04 时序表，合同 §5.3）：
    //  - write 未调用 → NOT_SENT_CLOSED（帧确定未发出）；
    //  - write 已调用、回调未确认 → UNKNOWN_OUTCOME（可能已发出，不可假报未发）；
    //  - write 已调用、回调已确认 → SENT_ACCEPTED（帧已离开本进程；桥层映射为
    //    SENT_UNCONFIRMED，远端效果仍未证实）。
    _closeSettlement(w) {
        if (w.writeConfirmed) return { status: 'SENT_ACCEPTED', queuedBytes: this._queuedBytes() };
        if (w.writeStarted) return { status: 'UNKNOWN_OUTCOME', queuedBytes: this._queuedBytes(), error: 'socket closed after write started, delivery unconfirmed' };
        return { status: 'NOT_SENT_CLOSED', error: 'socket closed before write started' };
    }
    _feed(d) {
        if (this.closed || !d.length) return;
        // TLS typically slices a large JPEG into many 16 KiB reads. Reuse
        // scratch space only while assembling a partial WS frame. Once
        // delivered its slices are immutable and cannot be overwritten.
        if (!this.buf.length) this.buf = d;
        else {
            const bytes = this.buf.length + d.length;
            if (!this._partial || this._partial.length < bytes) {
                const capacity = Math.max(bytes, Math.min(MAX_MESSAGE_BYTES, this.buf.length * 2));
                this._partial = Buffer.allocUnsafe(capacity);
                this.buf.copy(this._partial);
            }
            d.copy(this._partial, this.buf.length);
            this.buf = this._partial.subarray(0, bytes);
        }
        while (!this.closed) {
            if (this.buf.length < 2) return;
            const b0 = this.buf[0], b1 = this.buf[1];
            const fin = (b0 & 0x80) !== 0, opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f, off = 2;
            if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (this.buf.length < 10) return; const v = this.buf.readBigUInt64BE(2); if (v > BigInt(MAX_MESSAGE_BYTES)) return this.terminate(); len = Number(v); off = 10; }
            if (opcode >= 8) {
                if (!fin || len > 125 || opcode > 10) return this.terminate();
            } else {
                if (opcode > 2 || (opcode === 0) !== (this.fragOpcode !== -1)) return this.terminate();
                if (this.fragBytes + len > MAX_MESSAGE_BYTES || this.fragChunks.length >= MAX_FRAGMENTS) return this.terminate();
            }
            let maskKey = null;
            if (masked) { if (this.buf.length < off + 4) return; maskKey = this.buf.slice(off, off + 4); off += 4; }
            if (this.buf.length < off + len) return;
            let payload = this.buf.slice(off, off + len);
            this.buf = this.buf.length === off + len ? Buffer.alloc(0) : this.buf.subarray(off + len);
            this._partial = null;
            if (maskKey) { const p = Buffer.alloc(len); for (let i = 0; i < len; i++) p[i] = payload[i] ^ maskKey[i & 3]; payload = p; }
            if (opcode === 9) { this._sendFrame(10, payload); continue; } // ping -> pong
            if (opcode === 10) { this._onPong(payload); continue; } // pong（P1：按序号匹配，见 _onPong）
            if (opcode === 8) { this._emitClose(); try { this.socket.end(); } catch (e) {} return; }
            if (opcode === 0) { // continuation
                this.fragBytes += payload.length;
                this.fragChunks.push(payload);
                if (fin) { const full = Buffer.concat(this.fragChunks, this.fragBytes); this.fragBytes = 0; const op = this.fragOpcode; this.fragChunks = []; this.fragOpcode = -1; this._deliver(full, op); }
                continue;
            }
            // opcode 1 (text) or 2 (binary)
            if (!fin) { this.fragOpcode = opcode; this.fragBytes = payload.length; this.fragChunks = [payload]; continue; }
            this._deliver(payload, opcode);
        }
    }
    _deliver(payload, opcode) {
        if (!this.onmessage) {
            this._earlyBytes += payload.length;
            if (this._early.length >= 128 || this._earlyBytes > MAX_MESSAGE_BYTES) return this.terminate();
            this._early.push([payload, opcode]);
            return;
        }
        if (opcode === 1) this.onmessage(payload.toString('utf8'), false);
        else this.onmessage(payload, true);
    }
    _sendFrame(opcode, payload) {
        if (this.closed) return;
        if (!Buffer.isBuffer(payload)) payload = Buffer.from(payload);
        const mask = crypto.randomBytes(4);
        const len = payload.length;
        let head;
        if (len < 126) { head = Buffer.alloc(2); head[1] = 0x80 | len; }
        else if (len < 65536) { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
        else { head = Buffer.alloc(10); head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(len), 2); }
        head[0] = 0x80 | opcode;
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
        try { this.socket.write(Buffer.concat([head, mask, masked])); } catch (e) {}
    }
    sendText(str) {
        let buf;
        try { buf = Buffer.from(String(str), 'utf8'); } catch (e) { return Promise.resolve({ status: 'SEND_FAILED', error: String((e && e.message) || e) }); }
        return this._sendFrameAsync(1, buf);
    }
    sendBinary(buf) {
        if (!Buffer.isBuffer(buf)) {
            try { buf = Buffer.from(buf); } catch (e) { return Promise.resolve({ status: 'SEND_FAILED', error: String((e && e.message) || e) }); }
        }
        return this._sendFrameAsync(2, buf);
    }
    _sendFrameAsync(opcode, payload) {
        if (this.closed || this.socket.destroyed) {
            return Promise.resolve({ status: 'NOT_SENT_CLOSED', error: 'socket closed' });
        }
        if (!Buffer.isBuffer(payload)) payload = Buffer.from(payload);
        const mask = crypto.randomBytes(4);
        const len = payload.length;
        let head;
        if (len < 126) { head = Buffer.alloc(2); head[1] = 0x80 | len; }
        else if (len < 65536) { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
        else { head = Buffer.alloc(10); head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(len), 2); }
        head[0] = 0x80 | opcode;
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
        const frame = Buffer.concat([head, mask, masked]);
        return new Promise((resolve) => {
            let settled = false;
            let deadlineTimer = null;
            const waiter = { resolve: null, timer: null };
            const settle = (result) => {
                if (settled) return;
                settled = true;
                if (deadlineTimer) clearTimeout(deadlineTimer);
                if (waiter.timer) clearTimeout(waiter.timer);
                this._drainWaiters.delete(waiter);
                resolve(result);
            };
            waiter.resolve = settle;
            waiter.writeStarted = false;   // GAP-C (UG-F04)：socket.write 调用前置 true
            waiter.writeConfirmed = false; // GAP-C (UG-F04)：写回调无错时置 true
            this._drainWaiters.add(waiter);
            // 总期限：写回调确认＋排空等待合计不超过 sendWaitMs；超时按 BACKPRESSURED 结算。
            deadlineTimer = setTimeout(() => {
                this._emit('send-backpressured', { waitedMs: this.sendWaitMs, queuedBytes: this._queuedBytes() });
                settle({ status: 'BACKPRESSURED', queuedBytes: this._queuedBytes(), error: 'send did not complete within ' + this.sendWaitMs + ' ms' });
            }, this.sendWaitMs);
            if (deadlineTimer.unref) deadlineTimer.unref();
            try {
                waiter.writeStarted = true; // GAP-C (UG-F04)：write 已调用，此后关闭不得假报未发
                this.socket.write(frame, (err) => {
                    if (settled) return;
                    if (err) {
                        this._emit('send-failed', { error: String((err && err.message) || err) });
                        settle({ status: 'SEND_FAILED', error: String((err && err.message) || err) });
                        return;
                    }
                    // GAP-C (UG-F04)：写回调确认——帧已离开本进程。此后关闭按 SENT_ACCEPTED 结算。
                    waiter.writeConfirmed = true;
                    // 写回调确认后仍高于水位：在总期限内继续等排空。
                    this._checkDrain(settle, waiter);
                });
            } catch (e) {
                this._emit('send-failed', { error: String((e && e.message) || e) });
                settle({ status: 'SEND_FAILED', error: String((e && e.message) || e) });
            }
        });
    }
    _checkDrain(settle, waiter) {
        // GAP-C (UG-F04)：_checkDrain 只在写回调确认后进入，关闭时按确认状态结算——
        // 正常情况下此处 writeConfirmed 已为 true，结算 SENT_ACCEPTED；用同一
        // _closeSettlement 保持三态一致（不直接写死 NOT_SENT_CLOSED）。
        if (this.closed || this.socket.destroyed) { settle(this._closeSettlement(waiter)); return; }
        if (this._queuedBytes() <= this.sendHighWaterMark) { settle({ status: 'SENT_ACCEPTED', queuedBytes: this._queuedBytes() }); return; }
        waiter.timer = setTimeout(() => this._checkDrain(settle, waiter), DRAIN_POLL_MS);
        if (waiter.timer.unref) waiter.timer.unref();
    }
    _queuedBytes() {
        const n = this.socket.writableLength;
        return typeof n === 'number' && Number.isFinite(n) ? n : 0;
    }
    close() { try { this._sendFrame(8, Buffer.alloc(0)); } catch (e) {} try { this.socket.end(); } catch (e) {} this._emitClose(); }
    terminate() { try { this.socket.destroy(); } catch (e) {} this._emitClose(); }

    _startPing() {
        this._stopPing();
        this._pongMisses = 0;
        this._pingPending = false;
        this._lastPongAt = nowMs();
        this._pingTimer = setInterval(() => this._sendPing(), this.pingIntervalMs);
        if (this._pingTimer.unref) this._pingTimer.unref();
    }
    _stopPing() {
        if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
        if (this._pongTimer) { clearTimeout(this._pongTimer); this._pongTimer = null; }
        this._pingPending = false;
    }
    _sendPing() {
        if (this.closed || this.socket.destroyed) return;
        if (this._pingPending) return; // do not postpone an outstanding deadline
        this._pingSeq = (this._pingSeq + 1) >>> 0;
        this._pingToken = this._pingSeq;
        this._pingPending = true;
        const payload = Buffer.alloc(8);
        payload.writeUInt32BE(this._pingToken, 0);
        payload.writeUInt32BE(Date.now() >>> 0, 4);
        const sentAt = nowMs();
        this._sendFrame(9, payload);
        if (this._pongTimer) clearTimeout(this._pongTimer);
        this._pongTimer = setTimeout(() => {
            if (!this._pingPending) return;
            this._pingPending = false;
            this._notePongMiss('pong-timeout', { waitedMs: Math.round(nowMs() - sentAt) });
        }, this.pongTimeoutMs);
        if (this._pongTimer.unref) this._pongTimer.unref();
    }
    _onPong(payload) {
        this._lastPongAt = nowMs();
        this._pongMisses = 0; // 任何 pong 都证明对端 WS 层存活
        if (this._pingPending && payload && payload.length >= 4 && payload.readUInt32BE(0) === this._pingToken) {
            this._pingPending = false;
            if (this._pongTimer) { clearTimeout(this._pongTimer); this._pongTimer = null; }
            this._emit('pong-received', { matched: true });
        }
        // 非匹配 pong（无在途 ping 或旧 token）：忽略。
    }
    _notePongMiss(reason, extra = {}) {
        this._pongMisses += 1;
        this._emit('pong-timeout', { reason, misses: this._pongMisses, limit: this.pongMissLimit, ...extra });
        // Missing diagnostic replies do not prove socket closure. Keep the
        // connection writable; actual peer close/error still ends it.
    }
    _onSocketTimeout() {
        this._emit('socket-timeout', { socketTimeoutMs: this.socketTimeoutMs });
        // Inactivity is observation metadata, not user disconnection.
    }
    _emit(ev, extra = {}) {
        if (this.onTransportEvent) {
            try { this.onTransportEvent({ t: Date.now(), ev, socketId: this.id, ...extra }); } catch (e) {}
        }
    }
}

module.exports = {
    connect, WS,
    WS_CONNECT_TIMEOUT_MS,
    DEFAULT_SEND_WAIT_MS, DEFAULT_SEND_HIGH_WATER_MARK,
    DEFAULT_PING_INTERVAL_MS, DEFAULT_PONG_TIMEOUT_MS, DEFAULT_PONG_MISS_LIMIT,
};
