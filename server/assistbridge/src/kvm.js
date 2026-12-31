'use strict';
// KVM session for the assistant control bridge.
//
// Adapted from mc-direct/desktop-test.js and the Step-0 fixture harness
// lib/bridge-harness.js (both live-proven against app.qfremote.top:8443 on
// 2026-10-29). Bridge-specific additions:
//   - full-frame tracking: the (0,0) tile is the agent's full-screen JPEG
//     (verified 1920x1088 on recorded 2026-10-29 tiles); snapshot() returns
//     that frame as-is (server has no JPEG codec, so no rescale/re-encode
//     in this build — see frame-assembler.js; maxw/q are validated and the
//     actual width/quality are reported in the response headers).
//   - screenState heuristic (unknown/locked/desktop), conservative: any
//     doubt reads as non-desktop and input stays off.
//   - input lock query is sent at init (viewer parity); cmd 87 replies are
//     parsed per the viewer source (5 bytes, lock = byte 4 != 0) and tracked
//     as inputLocked (null until the first reply arrives).
//   - onTile/onEvent callbacks feed the audit/replay recorders.
//
// Input discipline (DESIGN §6.1/§6.2, harness-proven byte vectors):
//   - move 50 ms throttle, keep-last-point; any down/up/click/key first
//     synchronously flushes the pending move (F27).
//   - click = flush + down + up, serial.
//   - key sequences end with a forced keyup sweep of all modifier VKs.
//   - KEYUNICODE cmd 85: UTF-16 code unit, big-endian by default; the
//     byte order is UNPROVEN until the fixture single-char test (0d) —
//     flip with unicodeLE=true only on fixture evidence.
//   - P4 (ruling QFR-ASSISTBRIDGE-INPUT-FIX-RULING-20261123-001 §七 Q6):
//     one logical character = exactly one Unicode scalar, via
//     utf16UnitsForScalar(); a surrogate pair is emitted inside ONE
//     logical action (high then low, back-to-back, no wait between the
//     two code units). A lone surrogate is rejected BEFORE any frame is
//     emitted (zero-frame fail-closed). Multi-scalar sequences (skin-tone
//     modifiers, ZWJ combinations) are NOT_VERIFIED for agent-side
//     recombination — each scalar is emitted separately and the combined
//     rendering must be validated separately; never claim it supported.
//   - unicodeLE stays false in this candidate (ruling §二: flipping the
//     byte order without 0d evidence is DENIED).
//
// R1 重写（2026-11-24，裁决 QFR-300-BRIDGE-COMBO-MOUSE-GATE-RULING-20261124-001）：
//   - MISC-1：删 Atomics.wait 同步阻塞，keyCombo 改为非阻塞异步
//     （await setTimeout Promise），dwell 默认 20 ms 可配 0/10/20/40，
//     主键按下时长 PRIMARY_HOLD_MS 独立可配（默认 0 ms）；取消/失败/
//     关闭时受控释放修饰键，绝不盲目重发组合键。
//   - MISC-2：三处扫尾 Win 扩展抬起 3 核对保留（见 PATCH-NOTES-R1.md）。
//   - MISC-0：发端白名单在 bridge-hotkey.js，本文件不涉及。
//   - 本文件为离线候选，未部署；live 桥未动。
// 2026-12-04 GAP-C 实施（隔离候选，未部署；裁决 §十七 UG-F01/UG-F04/UG-F05、合同 §五/§六）：
//  - InputChannel._emit 改为 async：await 真实 Promise<SendResult>，统一消费 status 字段；
//    undefined / 缺失 status / 未知 status 一律记 UNKNOWN_OUTCOME（新 frameStats.unknown 桶），
//    永不默认 SENT_ACCEPTED（UG-F01；合同 §5.1）。遗留 { sendResult } 形状仅作向后兼容接受。
//  - _emitOrThrow / down / up / click / key / keyTap / keyCombo / _emitCodeUnit /
//    keyUnicodeChar / typeUnicode / releaseAllModifiers / releaseOne / releaseHeld /
//    flush / _flushOrThrow 一律改 async，调用方全部 await（见 CALL-GRAPH.md）；
//    move() 保持同步（只排队），其 50 ms 定时器回调处理 async flush 的 Promise。
//  - refresh() 与初始化扫尾的 fire-and-forget sendBinary 不动（P1 永不 reject，
//    无未捕获风险；刷新发送结算是 UG-F03，属 GAP-B）。
//  - SEND_RESULTS 新增第五态 UNKNOWN_OUTCOME（裁决 §17.4 明文要求；合同 §5.1 四态表
//    须补一行，见 IMPLEMENTATION-REPORT.md §合同修订提案，非本线默改）。
// R4 F03: abort the caller's wait, consume late results, never replay a send.
// A shared refresh retains its existing attempt; settleInitialFrame owns only
// its opening waiter. Physical send withdrawal is never claimed by this helper.
function waitOpeningSignal(value, signal) {
    if (!signal) return Promise.resolve(value);
    return new Promise((resolve, reject) => {
        let done = false;
        const finish = (fn, arg) => { if (done) return; done = true; signal.removeEventListener('abort', abort); fn(arg); };
        const abort = () => { const e = new Error('opening refresh wait aborted'); e.name = 'AbortError'; e.code = 'ABORT_ERR'; finish(reject, e); };
        Promise.resolve(value).then(v => finish(resolve, v), e => finish(reject, e));
        if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    });
}
const crypto = require('crypto');
const { tileRole } = require('./frame-assembler');
const { encodeMouseWheel, normalizeWheel } = require('./input-wheel');
const { acceptChunk } = require('./stream-bridge');
const { ConnectSession } = require('./connect-session');
const mc = require('./mc-session');
const wsmod = require('./ws-client');
const { performance } = require('perf_hooks');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function nowMs() { return performance.now(); } // 单调时钟（P1 RTT 超时/探针期限用；回显 time 字段仍用 Date.now() Epoch ms）
// P2 (BRIDGE-IDLE-FREEZE, shared contract §三): monotonic clock for ALL
// deadline math in the frame zone. process.hrtime.bigint() is immune to
// wall-clock jumps (NTP corrections, manual changes). Date.now() is used
// ONLY for audit-facing timestamps (capturedAt etc.). Never use Date.now()
// to decide whether a frame is fresh or a refresh has timed out.
// MERGE NOTE (impl-merged): nowMs (P1, perf_hooks) and nowMonoMs (P2,
// hrtime.bigint) coexist; each is used only inside its own line's code
// (P1: RTT engine; P2: frame freshness). Both are monotonic.
const nowMonoMs = () => Number(process.hrtime.bigint() / 1000000n);
// Staging initial values (ruling §十二; NOT production-optimal values).
const P2_MAX_FRESH_MS = 30000;       // normal cached-frame max freshness
const P2_REFRESH_VERIFY_MS = 12000;  // active refresh verification deadline
const P2_REFRESH_MAX_CONCURRENT = 1; // one refresh verification per session
const P2_REFRESH_FAIL_CLOSE = 2;     // consecutive failures before P3 closes
const P2_INITIAL_FRAME_MS = 15000;   // initial full-frame verification deadline
// MISC-1-R1 重写（裁决 QFR-300-BRIDGE-COMBO-MOUSE-GATE-RULING-20261124-001 Q2）：
// 旧版 sleepSync 用 Atomics.wait 同步阻塞 Node 主线程，裁决已否决，
// 本版已彻底删除（全文件无 Atomics.wait、无任何同步阻塞等待）。
// dwell 改为非阻塞异步等待：修饰键按下后 await dwell 再按主键，
// 主键 tap 后再 await dwell 再抬修饰键（见 InputChannel.keyCombo）。
//   COMBO_DWELL_MS：帧间 dwell，默认 20 ms（staging 起始测试值）。
//     环境变量 COMBO_DWELL_MS 可配，对照值 0 / 10 / 20 / 40；
//     非法值回落默认，钳制 0..1000 ms。置 0 即回零停顿旧行为。
//   PRIMARY_HOLD_MS：主键本身按下时长，与 dwell 分开的独立变量
//     （裁决 Q2 明确要求单独核查）。默认 0 ms（主键 down/up 背靠背，
//     与 v2 行为一致）；环境变量 PRIMARY_HOLD_MS 可配，对照值 0 / 10 / 20。
// 两变量也可由 InputChannel 构造选项 comboDwellMs / primaryHoldMs
// 按实例覆盖（测试与 staging 用）；未传则取本模块默认值。
function envMs(name, def) {
    const raw = process.env[name];
    if (raw == null || raw === '') return def;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 0) return def;
    return Math.min(n, 1000);
}
const COMBO_DWELL_MS = envMs('COMBO_DWELL_MS', 20);
const PRIMARY_HOLD_MS = envMs('PRIMARY_HOLD_MS', 0);
function hashBuf(b) { return crypto.createHash('md5').update(b).digest('hex'); }

const B = (...bytes) => Buffer.from(bytes);
const shortBE = (x) => B((x >> 8) & 0xFF, x & 0xFF);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

// ---------------- protocol encoders (pure; offline-tested) ----------------
function makeEnc(unicodeLE) {
    return {
        compression: (intervalMs = 100) => Buffer.concat([B(0x00, 0x05, 0x00, 0x0A, 1, 50), shortBE(1024), shortBE(intervalMs)]), // JPEG q50 / scale 1024
        unpause: () => B(0x00, 0x08, 0x00, 0x05, 0x00),
        inputLockQuery: () => B(0x00, 87, 0x00, 0x05, 0x02),
        getDisplays: () => B(0x00, 0x0E, 0x00, 0x04),
        refresh: () => B(0x00, 0x06, 0x00, 0x04),
        key: (up, kc) => B(0x00, 0x01, 0x00, 0x06, up, kc), // up: 0 down, 1 up, 3 ex-up, 4 ex-down
        keyUnicode: (action, codeUnit) => { // action: 0 down, 1 up; codeUnit: UTF-16 code unit
            const cu = unicodeLE ? B(codeUnit & 0xFF, (codeUnit >> 8) & 0xFF) : shortBE(codeUnit);
            return Buffer.concat([B(0x00, 85, 0x00, 0x07, action), cu]);
        },
        mouse: (btn, x, y) => Buffer.concat([B(0x00, 0x02, 0x00, 0x0A, 0x00, btn), shortBE(x), shortBE(y)]),
        // MeshCentral wheel packet: command 2, size 0x0C, button 0, x, y, i16 delta.
        mouseWheel: (x, y, delta) => encodeMouseWheel(x, y, delta),
    };
}
const VK = { SHIFT: 16, CTRL: 17, ALT: 18, LWIN: 91, RWIN: 92, ENTER: 13, ESC: 27, TAB: 9, SPACE: 32, BACKSPACE: 8, F12: 123 };
const MODIFIER_VKS = [VK.SHIFT, VK.CTRL, VK.ALT, VK.LWIN, VK.RWIN];

// ---------------- UTF-16 scalar interface (P4, ruling §七 Q6) ----------------
// Exactly one Unicode scalar -> its UTF-16 code units (in order).
//   utf16UnitsForScalar('A')  -> [0x0041]
//   utf16UnitsForScalar('中') -> [0x4E2D]
//   utf16UnitsForScalar('😀') -> [0xD83D, 0xDE00]
// Rejects, by throwing TypeError BEFORE any frame is emitted:
//   - non-string input                 -> 'invalid-unicode'
//   - '' or multi-scalar strings       -> 'expected-one-unicode-scalar'
//   - lone high/low surrogates         -> 'unpaired-surrogate'
// Callers MUST validate with this function (or an equivalent scalar check)
// before emitting; never split a scalar's code units across two logical
// actions and never emit a lone surrogate. Multi-scalar sequences (skin-tone
// modifiers, ZWJ combinations) are outside this interface: each scalar is
// handled separately and agent-side recombination is NOT_VERIFIED.
function utf16UnitsForScalar(ch) {
    if (typeof ch !== 'string') {
        throw new TypeError('invalid-unicode');
    }
    const scalars = [...ch];
    if (scalars.length !== 1) {
        throw new TypeError('expected-one-unicode-scalar');
    }
    const cp = ch.codePointAt(0);
    if (cp >= 0xD800 && cp <= 0xDFFF) {
        throw new TypeError('unpaired-surrogate');
    }
    const units = [];
    for (let i = 0; i < ch.length; i++) {
        units.push(ch.charCodeAt(i));
    }
    return units;
}

// ---------------- input channel (§6.1 throttle + F27 flush) ----------------
// ---------------- input channel (§6.1 throttle + F27 flush) ----------------
// P4 (BRIDGE-IDLE-FREEZE, ruling QFR-300-BRIDGE-IDLE-FREEZE-20261204-001
// §13–§15, TASK-P4): every frame written through this channel is
// classified (SEND_RESULTS) and counted (frameStats). A delayed move is
// PENDING until its frame is actually accepted by the transport — it must
// never be recorded as sent before that. Send failures are returned, never
// swallowed; callers that need fail-fast use _emitOrThrow().
const SEND_RESULTS = Object.freeze({
    SENT_ACCEPTED: 'SENT_ACCEPTED', // transport accepted the write (NOT proof the target executed it)
    NOT_SENT_CLOSED: 'NOT_SENT_CLOSED', // channel closed before any byte was written
    SEND_FAILED: 'SEND_FAILED', // write attempted, result unclear
    BACKPRESSURED: 'BACKPRESSURED', // write buffered, not yet flushed
    // GAP-C (裁决 §17.4)：write 已开始但结果无法确证，或发送返回值缺失/格式未知。
    // 永不升级为 SENT_ACCEPTED、永不自动重放。
    UNKNOWN_OUTCOME: 'UNKNOWN_OUTCOME',
});
class InputSendError extends Error {
    constructor(sendResult, message, extra = {}) {
        super(message || ('input-send-failed: ' + sendResult));
        this.name = 'InputSendError';
        this.code = 'INPUT_SEND_FAILED';
        this.sendResult = sendResult;
        this.sendError = extra.sendError || null;
        this.partial = extra.partial || null;
    }
}
class InputChannel {
    constructor(sendBinary, { throttleMs = 50, screenW = 1920, screenH = 1080, unicodeLE = false, onEmit = null, comboDwellMs = null, primaryHoldMs = null, onSendError = null, beforeFlush = null, epochProvider = null } = {}) {
        this.send = sendBinary; this.throttleMs = throttleMs;
        this.screenW = screenW; this.screenH = screenH;
        this.pendingMove = null; this.timer = null; this.onEmit = onEmit;
        this.enc = makeEnc(unicodeLE);
        // MISC-1-R1：实例级 dwell / 主键按下时长覆盖（staging 对照用）；
        // 未传则取模块默认值 COMBO_DWELL_MS / PRIMARY_HOLD_MS。
        this.comboDwellMs = comboDwellMs == null ? COMBO_DWELL_MS : Math.max(0, Math.min(1000, Math.floor(comboDwellMs)));
        this.primaryHoldMs = primaryHoldMs == null ? PRIMARY_HOLD_MS : Math.max(0, Math.min(1000, Math.floor(primaryHoldMs)));
        this._comboAborted = false; // MISC-1-R1：会话关闭/取消时由 abortCombo() 置位，中断在途 combo
        // P4: send-result accounting. frameStats is cumulative for the
        // channel lifetime; bridge.js diffs snapshots around each batch
        // to get exact per-batch frame counts.
        // GAP-C: 新增 unknown 桶——发送结果无法确证的帧（见 _emit）。
        this.frameStats = { attempted: 0, accepted: 0, failed: 0, backpressured: 0, unknown: 0 };
        this._moveLedger = []; // last 100 move entries { id, x, y, status, sendResult, at, settledAt }
        this._moveSeq = 0;
        this._inputClosed = false; // set by markInputClosed(); after this, no frame is written
        this.onSendError = typeof onSendError === 'function' ? onSendError : null;
        // P4: gate consulted by flush() before a delayed move is emitted
        // (timer fire or F27 flush). () => { ok, reason? } | boolean.
        // Supplied by bridge.js per session (liveness + cancel + session
        // identity). Absent, the move is emitted (backward compatible).
        // A failed gate discards the move instead of sending it.
        // GAP-A (UG-F02 / contract §8.2 + §1.4 capture-value rule): flush()
        // passes the move's CREATION-time inputEpoch to beforeFlush, so the
        // gate can reject a move whose epoch has since been bumped by a
        // queue-clear. epochProvider is supplied by the bridge (via
        // KvmSession.getInputEpoch); when absent the captured epoch is
        // null and the gate falls back to the pre-GAP-A behaviour.
        this.beforeFlush = typeof beforeFlush === 'function' ? beforeFlush : null;
        this._epochProvider = typeof epochProvider === 'function' ? epochProvider : null;
        this.lastMoveSendFailure = null; // last delayed-move failure (timer path), for audit
        this.lastReleaseResults = null; // last releaseAllModifiers() per-key results
    }
    frameStatsSnapshot() { return { ...this.frameStats }; }
    pendingMoveStatus() {
        if (!this.pendingMove) return null;
        const e = this._moveLedger.find((m) => m.id === this.pendingMove.id);
        return e ? { ...e } : { id: this.pendingMove.id, x: this.pendingMove.x, y: this.pendingMove.y, status: 'PENDING' };
    }
    moveLedger() { return this._moveLedger.map((m) => ({ ...m })); }
    // Classify one write. Never throws for a send failure — the result is
    // returned so the caller can map it to the outcome taxonomy. Only
    // programmer errors from onEmit propagate.
    // GAP-C (UG-F01 / 合同 §5.1)：底层 send 是 Promise<SendResult>（P1 ws-client
    // 合同形状：{ status }）。本函数 await 真实发送结果并统一消费 status 字段：
    //  - status === 'SENT_ACCEPTED' → accepted；
    //  - status 为其余四态 → 按态记 failed/backpressured（NOT_SENT_CLOSED 记 failed）；
    //  - 返回 undefined、缺失 status、status 未知 → UNKNOWN_OUTCOME（记 unknown 桶），
    //    永不默认 SENT_ACCEPTED——旧“undefined 即成功”是 UG-F01 缺陷本身。
    // 遗留 { sendResult } 形状仅作向后兼容接受（P1 旧接口）；布尔 false → BACKPRESSURED
    // （Node socket.write 语义）。同步抛错 → SEND_FAILED。返回值仍为
    // { sendResult, error }（桥层 _emitBatchAction 按 sendResult 消费，不改形状）。
    async _emit(kind, buf) {
        if (this.onEmit) this.onEmit(kind, buf);
        if (this._inputClosed) return { sendResult: 'NOT_SENT_CLOSED', error: 'input-channel-closed' };
        this.frameStats.attempted++;
        let r;
        try { r = await this.send(buf); } catch (e) {
            this.frameStats.failed++;
            return { sendResult: 'SEND_FAILED', error: String(e && e.message || e).slice(0, 120) };
        }
        if (r && typeof r === 'object' && typeof r.status === 'string') {
            if (r.status === 'SENT_ACCEPTED') this.frameStats.accepted++;
            else if (r.status === 'BACKPRESSURED') this.frameStats.backpressured++;
            else if (r.status === 'UNKNOWN_OUTCOME') this.frameStats.unknown++;
            else if (SEND_RESULTS[r.status]) this.frameStats.failed++;
            else { this.frameStats.unknown++; return { sendResult: 'UNKNOWN_OUTCOME', error: 'unknown send status: ' + String(r.status).slice(0, 60) }; }
            return { sendResult: r.status, error: r.error ? String(r.error).slice(0, 120) : null };
        }
        if (r && typeof r === 'object' && typeof r.sendResult === 'string') {
            // 遗留形状（P1 旧接口）：仅兼容接受，不作为新合同。
            if (r.sendResult === 'SENT_ACCEPTED') this.frameStats.accepted++;
            else if (r.sendResult === 'BACKPRESSURED') this.frameStats.backpressured++;
            else this.frameStats.failed++;
            return { sendResult: r.sendResult, error: r.error ? String(r.error).slice(0, 120) : null };
        }
        if (r === false) { this.frameStats.backpressured++; return { sendResult: 'BACKPRESSURED' }; }
        // undefined / null / 其他非对象返回值：结果无法确证，记 UNKNOWN_OUTCOME。
        this.frameStats.unknown++;
        return { sendResult: 'UNKNOWN_OUTCOME', error: 'send returned no usable result' };
    }
    async _emitOrThrow(kind, buf, partial = null) {
        const r = await this._emit(kind, buf);
        if (r.sendResult !== 'SENT_ACCEPTED') {
            throw new InputSendError(r.sendResult, 'input-send-failed: ' + r.sendResult, { sendError: r.error, partial });
        }
        return r;
    }
    _attachPartial(e, partial) { if (e && !e.partial) e.partial = partial; return e; }
    _emitMove(m) { return this._emit('move', this.enc.mouse(0x00, clamp(m.x, 0, this.screenW - 1), clamp(m.y, 0, this.screenH - 1))); }
    _ledgerPush(entry) {
        this._moveLedger.push(entry);
        if (this._moveLedger.length > 100) this._moveLedger.splice(0, this._moveLedger.length - 100);
        return entry;
    }
    _settleMove(entry, status, sendResult, error = null) {
        entry.status = status; entry.sendResult = sendResult; entry.error = error; entry.settledAt = Date.now();
        return entry;
    }
    move(x, y) {
        // Delayed move: PENDING until the frame is actually accepted.
        // Never counted as sent at queue time (BF-F05 / BF-T21).
        // Each move() call gets its own ledger entry: when a new move
        // replaces a still-pending one (keep-last-point), the older entry
        // is settled SUPERSEDED — it was never sent and must never be
        // counted as emitted. Only the latest coords go out, once.
        if (this._inputClosed) return { status: 'DROPPED', sent: false, reason: 'input-closed' };
        if (this.pendingMove) {
            const old = this._moveLedger.find((m) => m.id === this.pendingMove.id);
            if (old) this._settleMove(old, 'SUPERSEDED', null, 'superseded-by-new-move');
        }
        const id = ++this._moveSeq;
        // GAP-A (§1.4 capture-value rule): record the inputEpoch this move
        // was created under. flush() must check THIS value, never re-read
        // the current epoch — otherwise a queue-clear between queueing and
        // flushing would silently re-validate a stale move.
        const epoch = this._epochProvider ? this._epochProvider() : null;
        this.pendingMove = { id, x, y, epoch };
        this._ledgerPush({ id, x, y, status: 'PENDING', sendResult: null, error: null, at: Date.now(), settledAt: null, epoch });
        if (!this.timer) {
            this.timer = setTimeout(() => {
                this.timer = null;
                // GAP-C: flush() 现为 async——定时器回调不得丢弃其 Promise（未捕获
                // 拒绝会崩进程；旧同步调用在 _emit 改 async 后会读到 Promise 而非结果）。
                this.flush().then((r) => {
                    // Timer path must never throw (uncaught in setTimeout would
                    // crash the bridge process): record and notify instead.
                    if (r.flushed && r.sendResult !== 'SENT_ACCEPTED') this._recordFlushFailure(r);
                }).catch((e) => {
                    this._recordFlushFailure({ flushed: false, moveId: null, sendResult: 'SEND_FAILED', error: String((e && e.message) || e).slice(0, 120) });
                });
            }, this.throttleMs);
        }
        return { status: 'PENDING', moveId: id, sent: false };
    }
    _recordFlushFailure(r) {
        this.lastMoveSendFailure = { ...r, at: Date.now() };
        if (this.onSendError) { try { this.onSendError(this.lastMoveSendFailure); } catch (e) {} }
    }
    async flush() { // F27: flush pending move before any key-class action
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (!this.pendingMove) return { flushed: false, moveId: null, sendResult: null, error: null, epoch: null };
        const m = this.pendingMove; this.pendingMove = null;
        const entry = this._moveLedger.find((e) => e.id === m.id);
        // P4 gate (d): before a delayed move is emitted (timer fire or
        // F27 flush), re-check the bridge-supplied gate. A failed gate
        // discards the move instead of sending it into a dead, cancelled,
        // or replaced session (BF-T21/T24). No frame is written.
        // GAP-A: the gate receives the move's creation-time inputEpoch
        // (m.epoch); a stale epoch fails with 'input-epoch-mismatch'.
        if (this.beforeFlush) {
            let g;
            try { g = this.beforeFlush(m.epoch ?? null); } catch (e) { g = { ok: false, reason: 'gate-check-threw' }; }
            const ok = g && typeof g === 'object' ? !!g.ok : !!g;
            if (!ok) {
                const reason = (g && typeof g === 'object' && g.reason) ? String(g.reason) : 'gate-failed';
                if (entry) this._settleMove(entry, 'DROPPED', 'NOT_SENT_CLOSED', reason);
                return { flushed: false, moveId: m.id, sendResult: 'NOT_SENT_CLOSED', error: reason, gateFailed: true, gateReason: reason, epoch: m.epoch ?? null };
            }
        }
        const r = await this._emitMove(m);
        if (entry) this._settleMove(entry, r.sendResult === 'SENT_ACCEPTED' ? 'SENT' : 'FAILED', r.sendResult, r.error);
        return { flushed: true, moveId: m.id, sendResult: r.sendResult, error: r.error || null, epoch: m.epoch ?? null };
    }
    async _flushOrThrow() {
        const r = await this.flush();
        if (r.gateFailed) {
            // GAP-C: 门禁失败即零帧发出（待发 move 已丢弃为 DROPPED），
            // 批应干净停止（CANCELLED），绝不能记 UNKNOWN_OUTCOME——
            // 旧按原因子集分流（部分门禁原因走 InputSendError → 批记
            // UNKNOWN）是错的：未发送的动作不得记效果未知。全部
            // 门禁原因一律映射为 INPUT_CANCELLED，e.gateReason 原样保留
            // 合同原因码，供调用方登记。
            const e = new Error('combo-aborted: session cancelled or closed mid-batch'); e.code = 'INPUT_CANCELLED'; e.gateReason = r.gateReason; throw e;
        }
        if (r.flushed && r.sendResult !== 'SENT_ACCEPTED') {
            throw new InputSendError(r.sendResult, 'input-send-failed: pending-move ' + r.sendResult,
                { sendError: r.error, partial: { framesAccepted: 0, framesAttempted: 1, failedFrame: 'move' } });
        }
        return r;
    }
    // Drop the pending move without sending it. Used on batch cancel and
    // session close so a stale move can never fire into a dead session
    // (BF-T21 / BF-T24). Returns the dropped entry, or null.
    discardPendingMove(reason) {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (!this.pendingMove) return null;
        const m = this.pendingMove; this.pendingMove = null;
        const entry = this._moveLedger.find((e) => e.id === m.id);
        if (entry) this._settleMove(entry, 'DROPPED', 'NOT_SENT_CLOSED', reason || 'discarded');
        return entry ? { ...entry } : { id: m.id, x: m.x, y: m.y, status: 'DROPPED', sendResult: 'NOT_SENT_CLOSED', error: reason || 'discarded' };
    }
    // Close the input channel for further writes (after the modifier sweep
    // in KvmSession.close()). Split from discardPendingMove on purpose:
    // the sweep must still be able to send while the relay is open.
    markInputClosed() { this._inputClosed = true; }
    closeInput() {
        const dropped = this.discardPendingMove('input-closed');
        this.markInputClosed();
        return { pendingMoveDropped: dropped };
    }
    // Every frame is sent via _emitOrThrow: a send failure throws a
    // classified InputSendError (never silently dropped). click/keyTap are
    // multi-frame actions: if the second frame fails after the first was
    // accepted, the error carries partial { framesAccepted, failedFrame }
    // so the caller can record PARTIAL instead of pretending zero sent.
    async down(btn, x, y) { await this._flushOrThrow(); return this._emitOrThrow('down', this.enc.mouse(btn, clamp(x, 0, this.screenW - 1), clamp(y, 0, this.screenH - 1))); }
    async up(btn, x, y) { await this._flushOrThrow(); return this._emitOrThrow('up', this.enc.mouse(btn, clamp(x, 0, this.screenW - 1), clamp(y, 0, this.screenH - 1))); }
    async click(x, y, btn = 0x02, upBtn = 0x04) { // click = move + down + up serial
        // Field bug 2026-12-26: a click only moved the cursor because the
        // pointer-move packet was never emitted; MeshAgent applies a button
        // event to the current cursor position on some builds. Always place
        // the pointer first, then press and release at the same coordinates.
        try {
            await this._flushOrThrow();
            await this._emitOrThrow('click-move', this.enc.mouse(0x00, clamp(x, 0, this.screenW - 1), clamp(y, 0, this.screenH - 1)));
        } catch (e) { throw this._attachPartial(e, { framesAccepted: 0, framesAttempted: 1, failedFrame: 'move' }); }
        try { await this.down(btn, x, y); } catch (e) { throw this._attachPartial(e, { framesAccepted: 1, framesAttempted: 2, failedFrame: 'down' }); }
        try { return await this.up(upBtn, x, y); } catch (e) { throw this._attachPartial(e, { framesAccepted: 2, framesAttempted: 3, failedFrame: 'up' }); }
    }
    async wheel(x, y, delta) { await this._flushOrThrow(); return this._emitOrThrow('wheel', this.enc.mouseWheel(clamp(x, 0, this.screenW - 1), clamp(y, 0, this.screenH - 1), delta)); }
    async key(up, kc) { await this._flushOrThrow(); return this._emitOrThrow('key', this.enc.key(up, kc)); }
    async keyTap(kc, { extended = false } = {}) {
        try { await this.key(extended ? 4 : 0, kc); } catch (e) { throw this._attachPartial(e, { framesAccepted: 0, framesAttempted: 1, failedFrame: 'key-down' }); }
        try { return await this.key(extended ? 3 : 1, kc); } catch (e) { throw this._attachPartial(e, { framesAccepted: 1, framesAttempted: 2, failedFrame: 'key-up' }); }
    }
    // MISC-1-R1：会话关闭/取消时中断在途 combo。只置标志位，不直接发帧；
    // keyCombo 在每个 await 之后检查标志，看到即走受控清理路径。
    // 标志位按单次 combo 有效：keyCombo 入口复位，关闭后本通道不再发 combo。
    abortCombo() { this._comboAborted = true; }
    keyCombo(modVks, kc, opts = {}) { // modifiers down (caller order) -> dwell -> main key down/hold/up -> dwell -> modifiers up (reverse) -> sweep
        // 异步 combo：全程 await 非阻塞 sleep，绝不阻塞 Node 主线程。
        // 调用方（bridge.js _enqueueInput）经同一会话独占输入队列串行
        // 调用本方法：一个 combo 的全部按下、等待、抬起连续完成，期间
        // 其他键盘/鼠标/文字动作不得插入（队列保证，见 bridge.js）。
        // opts.isCancelled：() => boolean，bridge 层传入（队列取消 /
        // 会话关闭 / 会话非 live 即 true）；另有本通道 abortCombo() 标志。
        // opts.onGateCheck：() => { ok, reason? }，bridge 层传入（代际＋
        // 健康＋取消）；每个 await 之后重查，失败即走受控清理并抛错。
        // opts.dwellMs / opts.primaryHoldMs：单次调用覆盖（测试用）。
        // 返回 { outcome:'OK', modifiers, vk, dwellMs, primaryHoldMs,
        // sendStats, partial:false, sweepResults }。sendStats 为本次
        // combo 实际发送帧数差值（accepted/failed/backpressured）。
        // 发送失败/取消/会话关闭时：先受控释放已按下的修饰键（逆序抬起
        // ＋全量扫尾），把清理结果挂在 error.comboCleanup、发送统计挂在
        // error.comboSendStats 上再原错抛出，由 bridge 层登记真实结果；
        // 绝不盲目重复整个组合键。
        const dwellMs = opts.dwellMs != null ? Math.max(0, Math.min(1000, Math.floor(opts.dwellMs))) : this.comboDwellMs;
        const primaryHoldMs = opts.primaryHoldMs != null ? Math.max(0, Math.min(1000, Math.floor(opts.primaryHoldMs))) : this.primaryHoldMs;
        const isCancelled = () => this._comboAborted || (typeof opts.isCancelled === 'function' && opts.isCancelled());
        const cancelledErr = () => { const e = new Error('combo-aborted: session cancelled or closed mid-combo'); e.code = 'INPUT_CANCELLED'; return e; };
        // P4: after every dwell the combo re-checks continuation eligibility
        // through the bridge-supplied gate (generation + health + cancel),
        // not just the local abort flag. Absent a gate, isCancelled alone
        // decides (backward compatible). A gate failure releases the held
        // keys first (same as the cancelled path) and throws with
        // e.gateReason so the caller can tell it apart from a cancel.
        const gateCheck = typeof opts.onGateCheck === 'function' ? opts.onGateCheck : null;
        const checkGate = () => {
            if (!gateCheck) return { ok: true };
            try { const g = gateCheck(); return g && typeof g === 'object' ? g : { ok: !!g }; }
            catch (e) { return { ok: false, reason: 'gate-check-threw' }; }
        };
        const gateErr = (reason) => { const e = cancelledErr(); e.gateReason = reason || 'input-gate-failed'; return e; };
        const fs0 = this.frameStatsSnapshot();
        const comboSendStats = () => {
            const s1 = this.frameStatsSnapshot();
            return { attempted: s1.attempted - fs0.attempted, accepted: s1.accepted - fs0.accepted, failed: s1.failed - fs0.failed, backpressured: s1.backpressured - fs0.backpressured, unknown: (s1.unknown || 0) - (fs0.unknown || 0) };
        };
        const held = []; // 已按下、尚未正常抬起的修饰键（逆序释放用）
        const cleanup = { attempted: false, releasedModifiers: [], releaseResults: [], sweepAttempted: false, sweepResults: null, sweepError: null };
        // Release one held modifier, recording its real send result instead
        // of assuming it. Never throws: a failed release is recorded, and
        // the remaining releases still run (cleanup_attempted must never be
        // mistaken for remote_key_release_confirmed — see §三).
        // GAP-C: key() 现为 async，此处 await 真实发送结果再记录。
        const releaseOne = async (up, kc) => {
            try { await this.key(up, kc); return { vk: kc, sendResult: 'SENT_ACCEPTED', error: null }; }
            catch (e) { return { vk: kc, sendResult: (e && e.sendResult) || 'SEND_FAILED', error: String(e && e.message || e).slice(0, 120) }; }
        };
        const releaseHeld = async () => {
            cleanup.attempted = true;
            for (const m of [...held].reverse()) {
                const r = await releaseOne(m === VK.LWIN || m === VK.RWIN ? 3 : 1, m);
                cleanup.releaseResults.push(r);
                if (r.sendResult === 'SENT_ACCEPTED') cleanup.releasedModifiers.push(m);
            }
            held.length = 0;
            cleanup.sweepAttempted = true;
            try { cleanup.sweepResults = await this.releaseAllModifiers(); } catch (e) { cleanup.sweepError = String(e && e.message || e).slice(0, 120); }
        };
        this._comboAborted = false; // 本次 combo 开始，中断标志复位
        return (async () => {
            try {
                if (isCancelled()) throw cancelledErr();
                for (const m of modVks) { await this.key(m === VK.LWIN || m === VK.RWIN ? 4 : 0, m); held.push(m); }
                await sleep(dwellMs); // MISC-1-R1：修饰键按下后非阻塞停一下再按主键
                if (isCancelled()) throw cancelledErr();
                { const g = checkGate(); if (!g.ok) throw gateErr(g.reason); }
                await this.key(0, kc); // 主键按下（与 v2 keyTap 一致：非扩展按下）
                if (primaryHoldMs > 0) await sleep(primaryHoldMs); // MISC-1-R1：主键本身按下时长（独立变量，与 dwell 分开核查）
                if (isCancelled()) {
                    try { await this.key(1, kc); } catch (e) { /* 主键抬起失败仍按取消走，清理在 catch 里补 */ }
                    throw cancelledErr();
                }
                { const g = checkGate(); if (!g.ok) { try { await this.key(1, kc); } catch (e) { /* 主键抬起失败仍按取消走，清理在 catch 里补 */ } throw gateErr(g.reason); } }
                await this.key(1, kc); // 主键抬起
                await sleep(dwellMs); // MISC-1-R1：主键 tap 后非阻塞停一下再抬修饰键
                if (isCancelled()) throw cancelledErr();
                { const g = checkGate(); if (!g.ok) throw gateErr(g.reason); }
                for (const m of [...modVks].reverse()) await this.key(m === VK.LWIN || m === VK.RWIN ? 3 : 1, m);
                held.length = 0; // 修饰键已正常抬起
                const sweepResults = await this.releaseAllModifiers(); // §6.2 全量扫尾（MISC-2：Win 用扩展抬起 3）
                return { outcome: 'OK', modifiers: [...modVks], vk: kc, dwellMs, primaryHoldMs, sendStats: comboSendStats(), partial: false, sweepResults };
            } catch (e) {
                // 受控清理：只释放本次 combo 实际按下的修饰键，不重发组合键。
                if (held.length) await releaseHeld();
                else {
                    // 修饰键已正常抬起、或尚未按下：仍补一次全量扫尾
                    // （覆盖扫尾本身抛错导致后半修饰键未抬起的情况），
                    // 扫尾帧是幂等 keyup，重复发无害。
                    cleanup.attempted = true; cleanup.sweepAttempted = true;
                    try { cleanup.sweepResults = await this.releaseAllModifiers(); } catch (e2) { cleanup.sweepError = String(e2 && e2.message || e2).slice(0, 120); }
                }
                e.comboCleanup = cleanup;
                // P4 (TASK-P4 §三): the three cleanup states, kept apart:
                // cleanup_attempted — we tried to release the keys;
                // cleanup_transport_accepted — whether the transport
                // accepted every release/sweep frame (per-key results in
                // releaseResults/sweepResults; null when no release frame
                // was ever attempted); remote_key_release_confirmed — the
                // remote actually released the keys. The last is ALWAYS
                // false here: no MeshCentral ack for the release is ever
                // observed, so it must never be claimed.
                {
                    const allRelease = [...(cleanup.releaseResults || []), ...(cleanup.sweepResults || [])];
                    cleanup.states = {
                        cleanup_attempted: !!cleanup.attempted,
                        cleanup_transport_accepted: allRelease.length ? allRelease.every((r) => r.sendResult === 'SENT_ACCEPTED') : null,
                        remote_key_release_confirmed: false,
                    };
                }
                e.comboSendStats = comboSendStats();
                throw e;
            }
        })();
    }
    async _emitCodeUnit(cu) { // one UTF-16 code unit: cmd 85 down + up, back-to-back
        try { await this._emitOrThrow('unicode', this.enc.keyUnicode(0, cu)); }
        catch (e) { throw this._attachPartial(e, { framesAccepted: 0, framesAttempted: 1, failedFrame: 'unicode-down' }); }
        try { await this._emitOrThrow('unicode', this.enc.keyUnicode(1, cu)); }
        catch (e) { throw this._attachPartial(e, { framesAccepted: 1, framesAttempted: 2, failedFrame: 'unicode-up' }); }
    }
    async keyUnicodeChar(ch) {
        // P4: exactly ONE Unicode scalar per logical action. A surrogate
        // pair is emitted as its two code units inside this one call, in
        // order, with no wait between them (ruling §八 Q8 pacing: no wait
        // is inserted inside a surrogate pair). Validation happens BEFORE
        // flush/emit, so a rejected input emits zero frames.
        const units = utf16UnitsForScalar(ch);
        await this._flushOrThrow();
        for (const cu of units) await this._emitCodeUnit(cu);
    }
    // QF-27 (adopted, P4-adapted): walk the string by UTF-16 code-unit
    // index — for (let i = 0; i < str.length; i++) — NOT for...of, which
    // would hand an emoji to keyUnicodeChar as one code point and, under
    // the old charCodeAt(0) implementation, drop the low surrogate.
    // ADAPTATION (deliberate, recorded): the dispatch is per SCALAR, not
    // per code unit. A high surrogate is paired with the following low
    // surrogate and sent as ONE keyUnicodeChar() call; a literal QF-27
    // `this.keyUnicodeChar(str[i])` per code unit would now throw on the
    // lone halves (by design — lone surrogates must never be emitted).
    // The whole string is pre-validated scalar-by-scalar, so a string
    // containing a lone surrogate emits ZERO frames (fail-closed).
    async typeUnicode(str) {
        if (typeof str !== 'string') throw new TypeError('invalid-unicode');
        for (const s of [...str]) utf16UnitsForScalar(s); // pre-validate
        let emittedScalars = 0;
        for (let i = 0; i < str.length; i++) {
            const cu = str.charCodeAt(i);
            try {
                if (cu >= 0xD800 && cu <= 0xDBFF) {
                    // High surrogate: the next unit is its low half (the
                    // pre-validation above already proved it exists and pairs).
                    await this.keyUnicodeChar(str[i] + str[i + 1]);
                    i++;
                } else {
                    await this.keyUnicodeChar(str[i]);
                }
                emittedScalars++;
            } catch (e) {
                // Mid-string failure: keep the frame-level partial (if any)
                // and add the scalar-level progress, so the caller can
                // report PARTIAL at both levels instead of zero sent.
                if (e && typeof e === 'object') {
                    e.partial = { ...(e.partial || {}), scalarsAccepted: emittedScalars, failedScalarIndex: emittedScalars };
                }
                throw e;
            }
        }
        await this.releaseAllModifiers();
    }
    // File bytes go out on the same emit path as keys. Integrity is
    // checked before any frame is written. This does not insert a
    // character interval or a combo dwell.
    async sendFileFrame(frame, state) {
        const payload = frame && Buffer.isBuffer(frame.payload) ? frame.payload : Buffer.alloc(0);
        const accepted = acceptChunk(state || { nextSeq: 1, segments: {} }, {
            segment: 'file',
            seq: frame && frame.seq,
            bytes: frame && frame.bytes,
            sha256: frame && frame.sha256,
            payload,
            complete: !!(frame && frame.complete),
        });
        if (!accepted.ok) {
            const err = new Error('file-frame-rejected');
            err.code = accepted.code;
            err.integrity = true;
            throw err;
        }
        await this._flushOrThrow();
        await this._emitOrThrow('file', payload);
        return { ok: true, sha256: accepted.sha256, state: accepted.state };
    }
    // MISC-2（R1 核对保留，未改编码）：Win 用扩展抬起 (3)，与 keyCombo
    // 内一致；其余修饰键仍用普通抬起 (1)。三处扫尾见 PATCH-NOTES-R1.md。
    // 裁决 Q3：1 有效 3 无效时不得擅自改回 1，须实测证据＋重新验证。
    // P4: the sweep never throws for a send failure; it returns the
    // per-key send results so the caller can tell
    // cleanup_transport_accepted apart from remote_key_release_confirmed
    // (the latter needs a MeshCentral ack, which this sweep cannot see).
    async releaseAllModifiers() {
        const results = [];
        for (const kc of MODIFIER_VKS) {
            const r = await this._emit('key', this.enc.key(kc === VK.LWIN || kc === VK.RWIN ? 3 : 1, kc));
            results.push({ vk: kc, sendResult: r.sendResult, error: r.error || null });
        }
        this.lastReleaseResults = results;
        return results;
    } // §6.2 forced sweep at sequence end
}

// ---------------- KVM session ----------------
// Parse a control-channel `nodes` reply into the flat list of visible node
// ids. Wire shape (probed live 2026-11-09 against qf-assistsvc):
//   { action: 'nodes', nodes: { <meshId>: [ { _id: 'node//…', type: 'node', … } ] } }
// The top-level keys are MESH ids, NOT node ids — an earlier version of this
// check compared the target against the mesh keys and always failed.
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

class KvmSession {
    // P1 选项（SHARED-CONTRACT §三/§六；全部有默认值，bridge.js 现有构造调用无需改动）：
    //  - rttIntervalMs（默认 10,000）：RTT 探针发送间隔（沿用 0b 定版 10 s）。
    //  - rttResponseTimeoutMs（默认 8,000）：单次探针应答期限（裁决 Q1(a)）。
    //  - rttMissToDegraded/Suspect/Close（默认 1/2/3）：连续未应答阈值。
    //  - rttDeathEnabled（默认 false）：RTT 死亡关闭门控。BF-T03 协议能力核查完成
    //    且 staging 报文确认前必须保持 false；为 true 时连续 3 次未应答关闭会话，
    //    为 false 时只标记 SUSPECT、不关闭（见 _updateRttHealth）。
    // P2 选项：onFullFrame（默认 null）：每次 (0,0) 全帧到达回调（见下文初始化处）。
    // GAP-A (U-1 / contract §1.5 + §8.2): getInputEpoch (default null) —
    // () => current session inputEpoch, supplied by the bridge at session
    // open. It is forwarded to the InputChannel as epochProvider so a
    // delayed move captures its creation-time epoch (contract §1.4
    // capture-value rule). It is NOT a gate by itself; the beforeFlush
    // gate is installed by the bridge after connect (option (b)).
    constructor({ nodeid, creds, throttleMs = 50, unicodeLE = false, onTile = null, onEvent = null, onFullFrame = null,
        onAgentText = null,
        rttIntervalMs = 10000, rttResponseTimeoutMs = 8000,
        rttMissToDegraded = 1, rttMissToSuspect = 2, rttMissToClose = 3,
        rttDeathEnabled = false, getInputEpoch = null, base = null } = {}) {
        if (!nodeid || !/^node\/\//.test(nodeid)) throw new Error('nodeid must be a full node// id');
        this.nodeid = nodeid;
        this.creds = creds;
        // MG-09 接线（裁决 §5.2）：mc 层 base 覆盖（默认 null → mc-session
        // 默认 BASE）。仅供隔离测试指向本地假服务器；生产路径不传。
        this._base = base || null;
        this.throttleMs = throttleMs;
        this.unicodeLE = unicodeLE;
        this.onTile = onTile;   // (tile) => void; tile = {x, y, jpeg, hash, seq, t}
        this.onEvent = onEvent; // (event) => void; event = {t, ev, ...}
        this.onAgentText = onAgentText; // (text) => void; cmd 17 or a console frame, never a transport accept
        // GAP-A: epoch provider for delayed-move capture (see above).
        this._getInputEpoch = typeof getInputEpoch === 'function' ? getInputEpoch : null;
        this.rttIntervalMs = rttIntervalMs;
        this.rttResponseTimeoutMs = rttResponseTimeoutMs;
        this.rttMissToDegraded = rttMissToDegraded;
        this.rttMissToSuspect = rttMissToSuspect;
        this.rttMissToClose = rttMissToClose;
        this.rttDeathEnabled = rttDeathEnabled;
        // GAP-B（裁决 §九 U-3／合同 V2 §二 2.1）：RTT 协议能力资格（U-7 OPEN，
        // staging 报文／协议源码核查通过前恒为 UNVERIFIED）；对端错误首次胜出
        // 的关闭原因；控制通道已关闭标志；最近一次 RTT 应答是否匹配本会话。
        this.rttQualification = 'UNVERIFIED'; // UNVERIFIED | VERIFIED（U-7 关闭前不得置 VERIFIED）
        this.ctrlClosed = false;               // 控制通道已关闭（对端关闭事件）
        this.ctrlWaiters = [];                 // ctrl 请求等待者（connect 时重置）
        this._clipboardQueue = Promise.resolve(); // 剪贴板请求串行化（回复不回显 sessionid）
        this._closeReason = null;              // 首次对端错误胜出的关闭原因（§九枚举内）
        this._peerError = false;               // 是否发生过对端错误（relay/ctrl 关闭或 RTT 死亡）
        this._resourceStateAfterPeerError = null; // null | 'pending-cleanup' | 'cleaned'
        this._lastRttReplySessionMatch = false; // 最近一次 RTT 应答是否匹配本会话
        // RTT 健康状态（P1 产生，P3/P4 消费；见 healthSnapshot()）：
        this.rttWaiters = new Map(); // time(Epoch ms) -> { sentAtMono, timer }
        this._rttInFlight = null;    // { time, sentAtMono, timer }：最多 1 个在途探针
        this.rttMisses = 0;          // 连续未应答次数
        this.rttState = 'unknown';   // unknown | ok | degraded | suspect
        this.lastRttMs = null; this.lastRttAt = 0;
        this.rttReplyTypes = { string: 0, number: 0, other: 0 }; // 按 ctrlChannel 类型计数的应答
        this._rttUnmatched = 0;      // 未匹配任何在途探针的 rtt 应答数
        this._inputPausedByHealth = false; // SUSPECT 时置 true（暂停输入的信号，执行由 P3 负责）
        this._wsOpts = { onTransportEvent: (e) => this._onTransportEvent(e) }; // 透传给 ctrl/relay WS
        // P2: (frame) => void, fired on EVERY (0,0) full-frame arrival,
        // whether or not the pixels changed; frame = {seq, t, tMono, hash,
        // changed}. Exposed for P3/P4 (refresh verification consumers).
        this.onFullFrame = onFullFrame;
        this.enc = makeEnc(unicodeLE);
        this.tiles = new Map(); // "x,y" -> {x, y, hash, seq, jpegLen}
        this.fullFrame = null;  // {jpeg: Buffer, hash, w, h, t} — a real full-screen tile, not a strip
        this.lastRegion = null; // last (0,0) tile that was not a full screen
        this.tileSeq = 0; this.tileMsgs = 0; this.tileBytes = 0;
        this.lastTileAt = 0; this.firstTileAt = 0; this.lastFullRefreshAt = 0;
        // P2 (BF-F02, ruling §4.2): the three times are tracked separately.
        //   - _lastFullFrameMono/_lastFullFrameWall: last (0,0) frame ARRIVAL,
        //     whether or not the pixels changed (the freshness clock).
        //   - contentChangedAt: wall ms when the (0,0) pixels last changed.
        //   - _lastRefreshRequestedMono/_lastRefreshRequestedWall: last
        //     refresh() request (null until the first request — never 0).
        //   - _lastRefreshVerifiedMono/_lastRefreshVerifiedWall: last time a
        //     refresh request was verified by a post-request (0,0) frame
        //     (null until the first verification — never 0).
        // Mono values drive all deadline math; wall values are audit output.
        this._lastFullFrameMono = null; this._lastFullFrameWall = null; this._lastFullFrameSeq = null;
        this._lastTileMono = null;
        this.contentChangedAt = null;
        this._lastRefreshRequestedMono = null; this._lastRefreshRequestedWall = null;
        this._lastRefreshVerifiedMono = null; this._lastRefreshVerifiedWall = null;
        // P2: refresh verification state. _refreshWaiters = [{seqAfter, res}]
        // resolved when a (0,0) frame with seq >= seqAfter arrives.
        // consecutiveRefreshFailures counts consecutive refresh() verification
        // failures; P3 closes the session at P2_REFRESH_FAIL_CLOSE (2).
        this._refreshWaiters = [];
        this._refreshInFlight = null;
        this.consecutiveRefreshFailures = 0;
        this.lastRefreshError = null; // error code of the last failed refresh, else null
        // P2: session generation bound by P3 at session open (shared
        // contract §二). null until bound; snapshot() reports it as-is.
        this.sessionGeneration = null;
        this.screenW = 0; this.screenH = 0;
        this.paired = false; this.closed = false; this.closeAt = 0;
        this.inputLocked = null; // null = not yet reported by the agent; true/false once cmd 87 arrives
        this.changeWaiters = [];
        this._openingWaiters = new Set();
        this.input = null;
        this._partialCommand = null;
        this.carry = Buffer.alloc(0); // binary reassembly buffer (also usable pre-connect, e.g. in tests)
    }
    _log(ev, extra = {}) { if (this.onEvent) this.onEvent({ t: Date.now(), ev, ...extra }); }

    // MG-09 接线（裁决 §5.2，路线 B）：connect 接收实际 abort 入参。
    //   connect(timeoutMs = 30000)                    旧签名（兼容保留）
    //   connect({ signal, deadlineMonoMs, timeoutMs, base })
    //     signal: AbortSignal（外部取消源；bridge 每 opening 一个
    //       AbortController）。传入后全程实际消费，绝非装饰参数。
    //     deadlineMonoMs: 统一绝对期限（单调时钟 ms；bridge 在合法 ACK
    //       完成后起算 T_ACK + 90000）。每阶段剩余预算
    //       T_remaining = max(0, deadlineMonoMs - nowMono)，各阶段同时
    //       遵守原有独立超时上限（登录 5s／WS 升级 15s／authcookie 8s／
    //       nodes 8s／配对 timeoutMs）。期限到点即 abort 本尝试并全量
    //       回收，底层不得在外层返回超时后继续创建合法会话。
    //     timeoutMs: 配对等待独立上限（默认 30000，沿用原语义）。
    //     base: mc 层 base 覆盖（隔离测试用；默认取构造 base）。
    // 取消完成的判据是底层实际终止／回收：login HTTP 请求被 destroy、
    // WS 升级请求被 destroy、已建 WS 被 close+terminate、ctrlPing 与
    // 全部等待定时器被清除、迟到结果被 _connectDead 守卫丢弃。
    async connect(timeoutMsOrOpts = 30000) {
        const opts = (timeoutMsOrOpts && typeof timeoutMsOrOpts === 'object') ? timeoutMsOrOpts : { timeoutMs: timeoutMsOrOpts };
        const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 30000;
        const externalSignal = opts.signal || null;
        const deadlineMonoMs = Number.isFinite(opts.deadlineMonoMs) ? opts.deadlineMonoMs : null;
        const base = opts.base || this._base || null;
        // 本次尝试的内部取消源：外部 signal + 统一期限二者任一触发即
        // abort。全部底层调用与等待只消费这一个 signal。
        const remainingMs = () => deadlineMonoMs == null ? Infinity : Math.max(0, deadlineMonoMs - nowMonoMs());
        const stageBudget = (capMs) => Math.max(0, Math.min(capMs, remainingMs()));
        const abortError = (reason) => {
            if (reason instanceof Error) return reason;
            const e = new Error('CONNECT_ABORTED: kvm connect aborted');
            e.name = 'AbortError'; e.code = 'ABORT_ERR';
            return e;
        };
        const openTimeoutError = () => {
            const e = new Error('OPEN_TIMEOUT: kvm connect did not complete within the unified deadline');
            e.code = 'OPEN_TIMEOUT'; e.name = 'AbortError';
            return e;
        };
        const throwIfAborted = () => { if (signal.aborted) throw abortError(signal.reason); };
        // X2-R7 §3.2 (wiring R07 flake): every stage budget below is
        // min(stage cap, remaining unified-deadline budget). When the
        // unified deadline is the binding cap, a stage timer can wake
        // a fraction of a millisecond before the bridge/kvm deadline
        // timers fire (pairDl == deadlineMonoMs, but the sleep expiry
        // and the deadline timers are computed from floored mono
        // readings), so the stage threw a bare RELAY_TIMEOUT /
        // CONTROL_FAIL and the bridge mapped it to 502 instead of the
        // 504 open-timeout the same instant represents. Classify by
        // the binding constraint: if the unified deadline has been
        // reached, the failure IS the open timeout; a stage cap that
        // fires while deadline budget remains keeps its own error
        // (e.g. RELAY_TIMEOUT before a 90s deadline stays 502).
        const stageTimeoutError = (msg) => (deadlineMonoMs != null && remainingMs() <= 0)
            ? openTimeoutError() : new Error(msg);
        // 迟到结果守卫：本尝试一旦取消／失败／超时即置位；此后到达的
        // 配对信号（'c'）与屏幕尺寸（cmd 7）一律丢弃，不得建立旧会话。
        // 成功连接时复位为 false；下一次 connect 开始时同样复位。
        // R3：置位须与 ctl.abort 同步（abortConnect），不得等到 connect()
        // 的 catch 跑 cleanupAttempt() 才置位——桥 R3-01 解耦后 504 先回、
        // 清理后置，迟到配对信号会在窗口内被接受（接线 R07 实证）。
        this._connectDead = false;
        const ctl = ConnectSession.cancellation(externalSignal, () => { this._connectDead = true; }, abortError);
        const signal = ctl.signal;
        const abortConnect = ctl.abort;
        this._connectSeq = (this._connectSeq || 0) + 1;
        const connectSeq = this._connectSeq;
        let opening = true;
        const onChannelLoss = (reason) => {
            if (opening && !this._connectDead) abortConnect(new Error(reason));
            this._wakeOpening();
        };
        let deadlineTimer = null;
        if (deadlineMonoMs != null) {
            const d = remainingMs();
            if (d <= 0) { abortConnect(openTimeoutError()); }
            else {
                deadlineTimer = setTimeout(() => abortConnect(openTimeoutError()), d);
                if (deadlineTimer.unref) deadlineTimer.unref();
            }
        }
        // 失败／取消全量回收（幂等）：停 ctrlPing 与 RTT、拒收并清除
        // 全部 ctrl 等待器、close+terminate 已建 WS、清期限定时器、
        // 解除外部 signal 监听、置迟到守卫、清空通道引用。
        const cleanupAttempt = () => {
            opening = false;
            if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
            ctl.detach();
            this._connectDead = true;
            if (this.ctrlPing) { clearInterval(this.ctrlPing); this.ctrlPing = null; }
            this._stopRtt();
            if (this.ctrlWaiters) {
                for (const w of [...this.ctrlWaiters]) { if (w.timer) clearTimeout(w.timer); if (w.rej) w.rej(abortError(signal.reason)); }
                this.ctrlWaiters = [];
            }
            for (const ws of [this.relay, this.ctrl]) {
                if (!ws) continue;
                try { ws.close(); } catch (e) {}
                try { ws.terminate(); } catch (e) {}
            }
            this.relay = null; this.ctrl = null;
        };
        // Register the waiter before writing. Both control replies can
        // arrive in either order or in a single TLS read. Each waiter owns
        // its removal, including abort and peer-close paths.
        const waitResponse = (channel, pred, capMs, timeoutMsg) => new Promise((resolve, reject) => {
            const w = { channel, pred };
            const finish = (fn, value) => {
                if (w.settled) return;
                w.settled = true;
                clearTimeout(w.timer);
                signal.removeEventListener('abort', onAbort);
                const index = this.ctrlWaiters.indexOf(w);
                if (index >= 0) this.ctrlWaiters.splice(index, 1);
                fn(value);
            };
            const onAbort = () => finish(reject, abortError(signal.reason));
            w.res = value => finish(resolve, value);
            w.rej = error => finish(reject, error);
            if (signal.aborted) return onAbort();
            this.ctrlWaiters.push(w);
            signal.addEventListener('abort', onAbort, { once: true });
            w.timer = setTimeout(() => w.rej(stageTimeoutError(
                typeof timeoutMsg === 'function' ? timeoutMsg() : timeoutMsg)), stageBudget(capMs));
            if (w.timer.unref) w.timer.unref();
        });
        const notify = (channel, message) => {
            for (const w of [...this.ctrlWaiters]) {
                if (w.channel === channel && w.pred(message)) w.res(message);
            }
        };
        const sendControl = async (msg) => {
            const result = await this.ctrl.sendText(JSON.stringify(msg));
            if (result && result.status && result.status !== 'SENT_ACCEPTED') {
                throw new Error('CONTROL_FAIL: control write ' + result.status);
            }
        };
        const mcOpts = () => {
            const o = { signal };
            if (base) o.base = base;
            return o;
        };
        const wsOpts = () => {
            const o = { ...this._wsOpts, signal };
            if (base) o.base = base;
            return o;
        };
        try {
            throwIfAborted();
            // 步骤 1：HTTP 登录（mc.login 消费 signal；timeoutMs 为阶段
            // 上限与剩余预算的较小者，期限 abort 为主、HTTP 超时为备）。
            const login = await mc.login(this.creds.user, this.creds.pass, { ...mcOpts(), timeoutMs: stageBudget(5000) });
            if (!login.jar.size) throw new Error('AUTH_FAIL: login issued no xid');
            throwIfAborted();
            this.cookieHeader = login.cookieHeader;
            // 步骤 2：控制通道 WS（ws-client.connect 消费 signal；升级
            // 期限 min(15000, 剩余预算)）。
            this.ctrl = await mc.connectControl(this.cookieHeader, { ...wsOpts(), connectTimeoutMs: stageBudget(15000) });
            throwIfAborted();
            this.authCookie = ''; this.relayCookie = '';
            this.ctrlWaiters = [];
            this.ctrl.onclose = () => {
                if (this._connectSeq !== connectSeq || this._connectDead) return;
                this.ctrlClosed = true;
                this._notePeerError('control-closed');
                onChannelLoss('CONTROL_FAIL: control closed during opening');
                this._log('control-closed');
            };
            if (this.ctrl.closed) throw new Error('CONTROL_FAIL: control already closed');
            this.ctrl.onmessage = (data, isBinary) => {
                if (isBinary || this._connectSeq !== connectSeq || this._connectDead) return;
                let m; try { m = JSON.parse(data); } catch (e) { return; }
                if (!m || typeof m !== 'object') return;
                if (m.action === 'ping') { this.ctrl.sendText(JSON.stringify({ action: 'pong' })); return; }
                // The host module's SendCommand fallback returns over the
                // account control channel. Never accept a console message
                // for a different device or without the full node identity.
                if (!opening && m.action === 'msg' && m.type === 'console' &&
                    m.nodeid === this.nodeid && typeof m.value === 'string' &&
                    m.value.length <= 4096 && typeof this.onAgentText === 'function') {
                    try {
                        const receipt = JSON.parse(m.value);
                        if (receipt && receipt.qfHostReceipt === true) this.onAgentText(m.value);
                    } catch { /* unrelated console traffic */ }
                    return;
                }
                if (this.ctrlWaiters.length) notify('ctrl', m);
            };
            this.ctrlPing = setInterval(() => { try { this.ctrl.sendText(JSON.stringify({ action: 'ping' })); } catch (e) {} }, 29000);
            // The read-only nodes query is independent of the relay cookie.
            // Both results and target visibility remain mandatory.
            const [auth, nodesMsg] = await Promise.all([
                waitResponse('ctrl', m => m.action === 'authcookie', 8000, 'CONTROL_FAIL: no authcookie'),
                waitResponse('ctrl', m => m.action === 'nodes', 8000, 'CONTROL_FAIL: no nodes reply'),
                sendControl({ action: 'authcookie' }),
                sendControl({ action: 'nodes' }),
            ]);
            this.authCookie = auth.cookie || '';
            this.relayCookie = auth.rcookie || '';
            if (!this.authCookie) throw new Error('CONTROL_FAIL: no authcookie');
            throwIfAborted();
            this.nodesSeen = parseVisibleNodes(nodesMsg);
            if (!this.nodesSeen.includes(this.nodeid)) throw new Error('NODE_NOT_VISIBLE: target nodeid not in control-channel visible set');
            throwIfAborted();
            // Relay connect (four steps, mc-direct README §3).
            const tunnelid = Math.random().toString(36).substring(2) + Math.random().toString(36).substring(2);
            this.relay = await mc.connectRelay(this.cookieHeader, this.nodeid, tunnelid, this.authCookie, { ...wsOpts(), connectTimeoutMs: stageBudget(15000) });
            throwIfAborted();
            const rurl = '*/meshrelay.ashx?p=2&nodeid=' + this.nodeid + '&id=' + tunnelid + (this.relayCookie ? ('&rauth=' + this.relayCookie) : '');
            this._partialCommand = null;
            this.carry = Buffer.alloc(0);
            this.relay.onclose = () => {
                if (this._connectSeq !== connectSeq || this._connectDead) return;
                this.closed = true;
                this.closeAt = Date.now();
                this._stopRtt();
                this._notePeerError('relay-closed');
                onChannelLoss('RELAY_CLOSED: relay closed during pairing');
                this._log('relay-closed');
            };
            if (this.relay.closed) throw new Error('RELAY_CLOSED: relay already closed');
            const paired = waitResponse('relay', () => this.paired && this.screenW > 0 && this.screenH > 0,
                timeoutMs, () => this.paired ? 'RELAY_TIMEOUT: no screen size' : 'RELAY_TIMEOUT: agent never paired (device offline?)');
            this.relay.onmessage = (data, isBinary) => {
                if (this._connectSeq !== connectSeq || this._connectDead || this.closed) return;
                this._onRelay(data, isBinary);
                if (opening) notify('relay');
            };
            const tunnel = sendControl({ action: 'msg', type: 'tunnel', nodeid: this.nodeid, value: rurl, usage: 2 });
            this._startRtt();
            await Promise.all([paired, tunnel]);
            throwIfAborted();
            if (this.closed || this.ctrlClosed) throw new Error('CONTROL_FAIL: peer closed during pairing');
            if (remainingMs() <= 0) throw openTimeoutError();
            opening = false;
            // GAP-A: forward the bridge-supplied epoch provider so delayed
            // moves capture their creation-time inputEpoch (contract §1.4).
            this.input = new InputChannel((buf) => this.relay.sendBinary(buf), { throttleMs: this.throttleMs, screenW: this.screenW, screenH: this.screenH, unicodeLE: this.unicodeLE, epochProvider: this._getInputEpoch });
            if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
            ctl.detach();
            this._log('connected', { screenW: this.screenW, screenH: this.screenH, nodesSeen: this.nodesSeen.length });
            return this;
        } catch (e) {
            // 取消／失败一律全量回收：不得留下半开通道、定时器或等待器；
            // 不得让迟到结果在事后建立旧会话。
            cleanupAttempt();
            // X2-R7 §3.2: login/WS stage timeouts (HTTP_TIMEOUT /
            // WS_CONNECT_TIMEOUT) run on stageBudget-capped timers and
            // can likewise beat the deadline timers by <1ms when the
            // unified deadline is the binding cap; same classification
            // as stageTimeoutError above.
            if (deadlineMonoMs != null && remainingMs() <= 0 && e
                && (e.code === 'STEP_TIMEOUT'
                    || /^(HTTP_TIMEOUT|WS_CONNECT_TIMEOUT|RELAY_TIMEOUT|CONTROL_FAIL):/.test(String(e.message || '')))) {
                throw openTimeoutError();
            }
            throw e;
        }
    }

    // ---- P1: RTT 探针引擎（裁决 Q1(a)＋(c)；BF-T03 门控见 rttDeathEnabled）----
    // 探针发送仍用数值型 ctrlChannel: 102938（与 MeshCentral 自身 agent-redir-ws
    // 0.1.1 L91/L95 一致）；应答匹配接受数值型与字符串两种（见 _onRelay 注释）。
    // 期限一律用单调时钟；回显 time 字段用 Date.now() Epoch ms（agent 原样回显）。
    _pollInputPermission(relay, attempt=0) {
        clearTimeout(this._inputPermissionTimer);
        this._inputPermissionTimer=null;
        if (!relay || relay !== this.relay || relay.closed || this.closed ||
            this.ctrlClosed || this.inputLocked !== null) return;
        // Query only (cmd 87, mode 2). Missing replies are common during
        // pairing. A late answer, transport change or close stops retries.
        try { Promise.resolve(relay.sendBinary(this.enc.inputLockQuery())).catch(()=>{}); } catch {}
        if (this.inputLocked !== null || this.closed) return;
        // Gate3 isolated evidence (2027-01-01): the Linux agent never
        // replies to cmd 87 (no input-lock implementation), while frames
        // flow and direct mouse/key input works. Refusing input forever
        // on "unknown" makes every Linux host uncontrollable. After the
        // full retry ladder with live tiles, treat no-reply as unlocked;
        // hosts that do implement cmd 87 (Windows) reply within the
        // ladder, so a real lock is still enforced. A late cmd 87 reply
        // still overrides this via _handleCommand.
        if (attempt >= 4 && this.tileSeq > 0) {
            this.inputLocked = false;
            this._log('input-lock-assumed-unlocked-no-reply', { attempt, tileSeq: this.tileSeq });
            return;
        }
        this._inputPermissionTimer=setTimeout(()=>this._pollInputPermission(relay,attempt+1),
            [200,500,1200,3000][attempt] || 10000);
        this._inputPermissionTimer.unref?.();
    }
    _startRtt() {
        this._stopRtt();
        this.rttWaiters = new Map();
        this.rttMisses = 0;
        this.rttState = 'unknown';
        this._rttInFlight = null;
        this._inputPausedByHealth = false;
        this.rttKeepalive = setInterval(() => this._rttTick(), this.rttIntervalMs);
        if (this.rttKeepalive.unref) this.rttKeepalive.unref();
        this._rttTick(); // 首个探针立即发（沿用原行为）
    }
    _stopRtt() {
        if (this.rttKeepalive) { clearInterval(this.rttKeepalive); this.rttKeepalive = null; }
        if (this.rttWaiters) for (const w of this.rttWaiters.values()) { if (w.timer) clearTimeout(w.timer); }
        if (this.rttWaiters) this.rttWaiters.clear();
        this._rttInFlight = null;
    }
    _rttTick() {
        if (this.closed || !this.relay) return;
        if (this._rttInFlight) return; // 最多 1 个在途探针：上一轮未应答时不再叠加
        const t = Date.now();
        const sentAtMono = nowMs();
        const timer = setTimeout(() => this._onRttTimeout(t), this.rttResponseTimeoutMs);
        if (timer.unref) timer.unref();
        this._rttInFlight = { time: t, sentAtMono, timer };
        this.rttWaiters.set(t, { sentAtMono, timer });
        this.relay.sendText(JSON.stringify({ ctrlChannel: 102938, type: 'rtt', time: t })).then((r) => {
            if (r.status !== 'SENT_ACCEPTED') this._log('rtt-probe-not-sent', { status: r.status });
        });
    }
    _onRttTimeout(t) {
        const w = this.rttWaiters.get(t);
        if (!w) return;
        this.rttWaiters.delete(t);
        if (this._rttInFlight && this._rttInFlight.time === t) this._rttInFlight = null;
        this.rttMisses += 1;
        this._updateRttHealth();
    }
    _noteRttReply(time) {
        const probe = this._rttInFlight;
        if (!probe || probe.time !== time) return;
        this._rttInFlight = null;
        const rttMs = Math.max(0, Math.round(nowMs() - probe.sentAtMono));
        this.lastRttMs = rttMs; this.lastRttAt = Date.now();
        // GAP-B：匹配应答记最近一次 RTT 应答匹配本会话（供 rttReplySessionMatch）。
        this._lastRttReplySessionMatch = true;
        this.rttMisses = 0;
        this._inputPausedByHealth = false;
        if (this.rttState !== 'ok') { this.rttState = 'ok'; this._log('rtt-recovered', { rttMs }); }
    }
    _updateRttHealth() {
        const n = this.rttMisses;
        if (n >= this.rttMissToClose) {
            if (this.rttState !== 'suspect') { this.rttState = 'suspect'; this._log('rtt-suspect', { misses: n }); }
            this._inputPausedByHealth = true;
            if (this.rttDeathEnabled) {
                this._log('rtt-death-close', { misses: n, reason: 'rtt-no-response' });
                this._closeFromRtt();
            } else {
                // 门控关闭：BF-T03 未核查前只标记 SUSPECT，不关闭。
                this._log('rtt-death-gated', { misses: n, note: 'rttDeathEnabled=false; close withheld pending BF-T03 staging confirmation' });
            }
        } else if (n >= this.rttMissToSuspect) {
            if (this.rttState !== 'suspect') { this.rttState = 'suspect'; this._log('rtt-suspect', { misses: n }); }
            this._inputPausedByHealth = true; // SUSPECT：暂停输入的信号，执行由 P3 负责
        } else if (n >= this.rttMissToDegraded) {
            // GAP-B（UG-T10／合同 V2 §三 3.2）：首次 RTT 超时即置 DEGRADED 并
            // 暂停输入（_inputPausedByHealth=true）；原实现只在 SUSPECT 时才置。
            this._inputPausedByHealth = true;
            if (this.rttState !== 'degraded') { this.rttState = 'degraded'; this._log('rtt-degraded', { misses: n }); }
        }
    }
    // GAP-B（合同 V2 §二 2.1）：对端错误首次胜出记录。closeReason 首次写入后不
    // 再覆盖（先发生的错误决定关闭原因）；同时把对端错误后资源状态置为
    // 'pending-cleanup'，close() 完成清理后改为 'cleaned'。
    _notePeerError(kind) {
        this._peerError = true;
        if (this._closeReason == null) this._closeReason = kind;
        if (this._resourceStateAfterPeerError == null) this._resourceStateAfterPeerError = 'pending-cleanup';
    }
    _closeFromRtt() {
        if (this.closed) return;
        // GAP-B：RTT 死亡关闭的原因为合同 §九枚举的 'health-rtt-timeout'
        //（原 'rtt-no-response' 仅为内部审计事件名，不入健康快照）。
        this._notePeerError('health-rtt-timeout');
        this.close().catch(() => {});
    }
    // WS 层传输事件（Ping/Pong 超时、背压、发送失败、socket 超时）：记入会话事件流，
    // 供 bridge.js 审计与 P2/P5 故障注入观察；P1 不在此处改会话生命周期。
    _onTransportEvent(e) {
        this._log('transport-' + e.ev, { socketId: e.socketId, reason: e.reason, misses: e.misses });
    }
    // 传输健康快照（P1 产生，P2/P3/staging 消费；只读，不改状态）。
    // GAP-B（合同 V2 §二 2.1）：补齐 6 个字段。ctrlConnected/relayConnected 由
    // 各通道 getStats()（readyState===1 且 closed!==true）导出；rttState 未验证
    // 时强制 UNKNOWN；rttReplyVerified 要求资格 VERIFIED 且已有匹配应答。
    healthSnapshot() {
        const ctrlStats = this.ctrl ? this.ctrl.getStats() : null;
        const relayStats = this.relay ? this.relay.getStats() : null;
        const ctrlConnected = !!(ctrlStats && ctrlStats.readyState === 1 && ctrlStats.closed !== true);
        const relayConnected = !!(relayStats && relayStats.readyState === 1 && relayStats.closed !== true);
        return {
            paired: this.paired, closed: this.closed,
            rttState: this.rttQualification === 'VERIFIED' ? this.rttState : 'UNKNOWN',
            rttMisses: this.rttMisses,
            lastRttMs: this.lastRttMs,
            lastRttAt: this.lastRttAt,
            rttInFlight: this._rttInFlight ? this._rttInFlight.time : null,
            rttWaiters: this.rttWaiters ? this.rttWaiters.size : 0,
            rttReplyTypes: { ...this.rttReplyTypes },
            rttUnmatched: this._rttUnmatched,
            inputPausedByHealth: !!this._inputPausedByHealth,
            rttDeathEnabled: !!this.rttDeathEnabled,
            ctrl: ctrlStats,
            relay: relayStats,
            // GAP-B 补齐字段（合同 V2 §二 2.1，6 项）：
            ctrlConnected,
            relayConnected,
            rttReplyVerified: this.rttQualification === 'VERIFIED' && !!this._lastRttReplySessionMatch,
            rttReplySessionMatch: !!this._lastRttReplySessionMatch,
            closeReason: this._closeReason != null ? this._closeReason : (this.closed ? 'relay-closed' : (this.ctrlClosed ? 'control-closed' : null)),
            resourceStateAfterPeerError: this._resourceStateAfterPeerError,
            // GAP-B：RTT 协议能力资格（合同 V2 §二 2.3，14＋6 之外的独立字段）：
            rttQualification: this.rttQualification,
        };
    }

    // The caller owns the entitlement check. Command 5 requests a timer
    // from the agent. Acceptance by our socket does not measure host FPS.
    // Only one write and one replaceable target can be outstanding, so a
    // downgrade cannot be overwritten later by a slow earlier upgrade.
    setVideoRate(targetFps) {
        const intervalMs = Math.round(1000 / targetFps);
        const result = (ok, status) => ({ ok, targetFps, intervalMs, status });
        if (!Number.isInteger(targetFps) || targetFps < 1 || targetFps > 60) {
            return Promise.resolve({ ok: false, status: 'BAD_FPS' });
        }
        const relay = this.relay, generation = this.sessionGeneration;
        const active = () => relay && this.relay === relay && !relay.closed && this.paired &&
            !this.closed && !this.ctrlClosed && this.sessionGeneration === generation;
        if (!active()) return Promise.resolve(result(false, 'NOT_SENT_CLOSED'));
        const matches = job => job && job.relay === relay && job.generation === generation && job.targetFps === targetFps;
        if (matches(this._nextRate)) return this._nextRate.promise;
        if (this._nextRate) {
            this._nextRate.supersede();
            this._nextRate = null;
        }
        if (matches(this._changingRate)) return this._changingRate.promise;
        let finish;
        const promise = new Promise(resolve => { finish = resolve; });
        const job = {
            promise, targetFps, relay, generation,
            supersede: () => finish(result(false, 'SUPERSEDED')),
            start: async () => {
                this._changingRate = job;
                try {
                    if (!active()) return finish(result(false, 'NOT_SENT_CLOSED'));
                    if (this._rateRelay === relay && this._rateInterval === intervalMs) {
                        return finish(result(true, 'UNCHANGED'));
                    }
                    // An uncertain write invalidates the cached timer.
                    this._rateInterval = null;
                    const sent = await relay.sendBinary(this.enc.compression(intervalMs));
                    if (!active()) return finish(result(false, 'SESSION_CLOSED'));
                    if (!sent || sent.status !== 'SENT_ACCEPTED') {
                        return finish(result(false, sent && sent.status || 'UNKNOWN_OUTCOME'));
                    }
                    this._rateRelay = relay;
                    this._rateInterval = intervalMs;
                    finish(result(true, sent.status));
                } catch {
                    finish(result(false, 'SEND_FAILED'));
                } finally {
                    this._changingRate = null;
                    const next = this._nextRate;
                    this._nextRate = null;
                    if (next) next.start();
                }
            },
        };
        if (this._changingRate) this._nextRate = job;
        else job.start();
        return promise;
    }

    // Ask the host module to execute and answer. The send itself is not a
    // receipt. Stock MeshAgent does not answer until qf-host-receipt.js is
    // loaded on that computer and its injector returns executed:true.
    async requestHostOp(op, delivery = {}) {
        delivery.uncertain = false;
        if (!op || !op.opId || !this.relay) return false;
        const payload = {
            type: 'qfHostOp',
            opId: String(op.opId),
            kind: op.kind || '',
            x: Number.isFinite(Number(op.x)) ? Number(op.x) : 0,
            y: Number.isFinite(Number(op.y)) ? Number(op.y) : 0,
            code: op.code == null ? null : op.code,
        };
        // Wheel needs its signed step on the host operation; without it the
        // host injector can only move the pointer (field bug 2026-12-26).
        if (op.kind === 'wheel') {
            const w = normalizeWheel(op);
            if (w.ok) { payload.deltaY = op.deltaY; payload.steps = w.steps; payload.delta = w.delta; }
        }
        const text = JSON.stringify(payload);
        try {
            let sent;
            if (typeof this.relay.sendText === 'function') {
                delivery.uncertain = true;
                sent = this.relay.sendText(text);
            }
            else if (typeof this.relay.sendBinary === 'function') {
                const body = Buffer.from(text, 'utf8');
                const frame = Buffer.alloc(4 + body.length);
                frame.writeUInt16BE(17, 0);
                frame.writeUInt16BE(frame.length, 2);
                body.copy(frame, 4);
                delivery.uncertain = true;
                sent = this.relay.sendBinary(frame);
            }
            else return false;
            // ws-client resolves SendResult. Only SENT_ACCEPTED means the
            // numbered host op left this process; NOT_SENT/UNKNOWN/backpressure
            // must not be reported as "sent, awaiting timeout".
            const result = await sent;
            delivery.uncertain = !result || !['NOT_SENT_CLOSED', 'SENT_ACCEPTED'].includes(result.status);
            return !!result && result.status === 'SENT_ACCEPTED';
        } catch (e) { return false; }
    }

    _onRelay(data, isBinary) {
        // MG-09 接线：本尝试已取消／失败／超时后到达的任何中继消息
        // （含迟到配对信号）一律丢弃，不得建立旧会话。成功连接期间
        // _connectDead 为 false，本守卫不影响正常中继流量。
        if (this._connectDead) return;
        if (!isBinary) {
            const s = String(data);
            if (s === 'c' || s === 'cr') {
                if (!this.paired) { this.paired = true; this.relay.sendText(JSON.stringify({ type: 'options' })); this.relay.sendText('2'); }
                return;
            }
            if (s[0] === '~') { this._log('module-text', { text: s.slice(0, 100) }); return; }
            try {
                const m = JSON.parse(s);
                if (!m || typeof m !== 'object') return;
                if (m.qfHostReceipt === true) {
                    if (typeof this.onAgentText === 'function') {
                        try { this.onAgentText(s); } catch (e) { /* receipt parser must not break the kvm loop */ }
                    }
                    return;
                }
                if (m.type === 'console' && typeof m.value === 'string' && m.msg == null) m.msg = m.value;
                if (m.type === 'console' && typeof m.msg === 'string') {
                    this._log('console', { msg: String(m.msg).slice(0, 160) });
                    if (m.msg.trim().startsWith('{') && typeof this.onAgentText === 'function') {
                        try { this.onAgentText(m.msg); } catch (e) { /* receipt parser must not break the kvm loop */ }
                    }
                    return;
                }
                // ctrlChannel 类型容忍（BF-T03 静态核查结论）：
                //  - 发送方用数值型 102938（与 MeshCentral 自身 agent-redir-ws-0.1.1.js
                //    L91/L95 一致）；MeshCentral 服务端（meshrelay.js / meshdesktopmultiplex.js
                //    L562）与 agent-redir-ws L103 均用宽松比较（== / !=），即上下游均不
                //    保证该字段为字符串；服务端不回显、不归一化 RTT（静态核查）。
                //  - 应答的真实性由回显的毫秒 time 与在途探针精确匹配保证，而非字段类型；
                //    因此数值型与字符串均接受，并按类型计数（供 staging 确认实际回显类型）。
                //  - 若 staging 证实 agent 回显为其他形态，以 staging 结论为准再收紧。
                const cc = m.ctrlChannel;
                if (cc === '102938' || cc === 102938) {
                    if (m.type === 'rtt') {
                        if (cc === '102938') this.rttReplyTypes.string += 1; else this.rttReplyTypes.number += 1;
                        if (typeof m.time !== 'number') { this._log('rtt-bad-time', { time: String(m.time).slice(0, 32) }); }
                        else {
                            const w = this.rttWaiters.get(m.time);
                            if (w) { clearTimeout(w.timer); this.rttWaiters.delete(m.time); this._noteRttReply(m.time); }
                            // GAP-B：未匹配任何在途探针的应答记最近一次不匹配本会话。
                            else { this._rttUnmatched += 1; this._lastRttReplySessionMatch = false; }
                        }
                    }
                    else if (m.type === 'ping') { this.relay.sendText('{"ctrlChannel":"102938","type":"pong"}'); }
                } else if (cc != null && m.type === 'rtt') {
                    // 非 102938 的 rtt：不匹配、不擅自放行，只记诊断（BF-T03 证据）。
                    this._log('rtt-type-mismatch', { ctrlChannel: String(cc).slice(0, 32), time: m.time });
                }
            } catch (e) { /* non-JSON text ignored */ }
            return;
        }
        this._feedBinary(data);
    }

    _feedBinary(data) {
        // WS hands off immutable payloads. Keep the usual single-message
        // command zero-copy. For a split jumbo, grow only the unfinished
        // command geometrically instead of copying its prefix every read.
        if (!this.carry.length) this.carry = data;
        else {
            const bytes = this.carry.length + data.length;
            if (!this._partialCommand || this._partialCommand.length < bytes) {
                const capacity = Math.max(bytes, Math.min(0xffffff + 8, this.carry.length * 2));
                this._partialCommand = Buffer.allocUnsafe(capacity);
                this.carry.copy(this._partialCommand);
            }
            data.copy(this._partialCommand, this.carry.length);
            this.carry = this._partialCommand.subarray(0, bytes);
        }
        for (;;) {
            if (!this.carry.length) {
                this.carry = Buffer.alloc(0); // release even an empty slice of a large payload
                return;
            }
            if (this.carry.length < 4) return;
            const cmd = (this.carry[0] << 8) + this.carry[1], size = (this.carry[2] << 8) + this.carry[3];
            if (cmd === 27 && size === 8) { // jumbo wrapper
                if (this.carry.length < 12) return;
                const realSize = (this.carry[5] << 16) + (this.carry[6] << 8) + this.carry[7];
                if (this.carry.length < realSize + 8) return;
                this._partialCommand = null;
                const inner = this.carry.slice(8, 8 + realSize);
                const icmd = (this.carry[8] << 8) + this.carry[9];
                this._handleCommand(inner, icmd, realSize);
                this.carry = this.carry.slice(8 + realSize); continue;
            }
            if (size < 4 || size > this.carry.length) {
                if (size > this.carry.length && size < 8 * 1024 * 1024) return; // wait for more (fragmented command)
                this._partialCommand = null;
                this.carry = Buffer.alloc(0); return; // padding/garbage: drop
            }
            this._partialCommand = null;
            const view = this.carry.slice(0, size);
            this._handleCommand(view, cmd, size);
            this.carry = this.carry.slice(size);
            if (this.carry.length >= 4) { const nz = (this.carry[2] << 8) + this.carry[3]; if (nz === 0 && this.carry.slice(0, Math.min(8, this.carry.length)).every((b) => b === 0)) { this.carry = this.carry.slice(Math.min(8, this.carry.length)); } }
        }
    }

    _handleCommand(view, cmd, cmdsize) {
        if (cmd === 3) { // tile
            if (cmdsize <= 8) return;
            const x = (view[4] << 8) + view[5], y = (view[6] << 8) + view[7];
            const jpeg = view.slice(8, cmdsize);
            const h = hashBuf(jpeg); const key = x + ',' + y;
            const prev = this.tiles.get(key);
            const changed = !prev || prev.hash !== h;
            const seq = this.tileSeq; // seq assigned to THIS tile
            const tMono = nowMonoMs(), tWall = Date.now();
            if (changed || !prev) {
                this.tiles.set(key, { x, y, hash: h, seq, jpegLen: jpeg.length });
            }
            if (x === 0 && y === 0) {
                this._wakeOpening();
                const role = tileRole(jpeg, this.screenW, this.screenH);
                if (role.role === 'region') {
                    if (changed) this._snapshotDeltaDirty = true;
                    this.lastRegion = {
                        w: role.size.width, h: role.size.height, strip: role.strip === true,
                        at: tWall, seq, x, y,
                    };
                    this.tiles.set(key, { x, y, hash: h, seq, jpegLen: jpeg.length, w: role.size.width, h: role.size.height });
                    this.tileSeq++; this.tileMsgs++; this.tileBytes += jpeg.length; this.lastTileAt = tWall; this._lastTileMono = tMono;
                    if (!this.firstTileAt) this.firstTileAt = this.lastTileAt;
                    if (this.onTile) this.onTile({ x, y, jpeg, hash: h, seq, t: this.lastTileAt, changed, region: true, encodedWidth: role.size.width, encodedHeight: role.size.height, strip: role.strip === true });
                    if (changed) this._notifyChange(x, y, this.lastTileAt);
                    return;
                }
                if (role.role === 'keyframe') {
                    this.lastRegion = null;
                    this._snapshotDeltaDirty = false;
                    this._keyframeSource = { seq, generation: this.sessionGeneration, relay: this.relay };
                }
                // P2 (BF-F02, ruling §4.2): the (0,0) tile is the agent's
                // full-screen frame. Its ARRIVAL is recorded on EVERY
                // receipt, whether or not the pixels changed — the old code
                // only updated fullFrame.t when the hash changed, so a
                // static desktop's capturedAt went stale while fresh frames
                // kept arriving. Three times stay separate:
                //   - arrival (this block): last (0,0) receipt, any content;
                //   - contentChangedAt: only when the hash changes;
                //   - lastRefreshVerifiedAt: only when a pending refresh is
                //     verified by this post-request frame (below).
                // fullFrame.t keeps its legacy meaning (content capture
                // time) for backward compatibility; it must NEVER be used
                // as the liveness/freshness clock.
                if (changed || !this.fullFrame) {
                    this.fullFrame = { jpeg: Buffer.from(jpeg), hash: h, w: this.screenW, h: this.screenH, t: tWall };
                    this.contentChangedAt = tWall;
                }
                this._lastFullFrameMono = tMono; this._lastFullFrameWall = tWall; this._lastFullFrameSeq = seq;
                this._resolveRefreshWaiters(seq, tMono, tWall, h, changed);
                if (this.onFullFrame) { try { this.onFullFrame({ seq, t: tWall, tMono, hash: h, changed }); } catch (e) {} }
            }
            if ((x !== 0 || y !== 0) && changed) this._snapshotDeltaDirty=true;
            this.tileSeq++; this.tileMsgs++; this.tileBytes += jpeg.length; this.lastTileAt = tWall; this._lastTileMono = tMono;
            if (!this.firstTileAt) this.firstTileAt = this.lastTileAt;
            if (this.onTile) this.onTile({ x, y, jpeg, hash: h, seq, t: this.lastTileAt, changed });
            if (changed) this._notifyChange(x, y, this.lastTileAt);
            return;
        }
        if (cmd === 7) { // screen size -> init sequence (viewer parity)
            // MG-09 接线：迟到屏幕尺寸不得建立旧会话（见 _onRelay 守卫）。
            if (this._connectDead) return;
            const nextW = (view[4] << 8) + view[5], nextH = (view[6] << 8) + view[7];
            if (cmdsize < 8 || !nextW || !nextH) return;
            if (nextW !== this.screenW || nextH !== this.screenH) {
                this.tiles.clear();
                // A resolution change must not relabel the previous JPEG as the
                // new geometry. On Windows the work area can grow by 96 px
                // when the taskbar hides (1920x984 -> 1920x1080): keeping the
                // old frame while reporting the new height returned that old
                // image as a complete snapshot and its bottom 96 px were
                // missing. Drop the old baseline, mark delta tiles as stale and
                // wait for a real keyframe of the new size.
                const hadFrame = !!(this.fullFrame || this._lastFullFrameMono != null || this._snapshotDeltaDirty || this.lastRegion);
                this.screenW = nextW; this.screenH = nextH;
                if (this.onScreenSize) this.onScreenSize(nextW, nextH);
                if (this.input) { this.input.screenW = nextW; this.input.screenH = nextH; }
                if (hadFrame) {
                    this.fullFrame = null;
                    this.lastRegion = null;
                    this._snapshotDeltaDirty = true;
                    this._lastFullFrameMono = null;
                    this._lastFullFrameWall = null;
                    this._lastFullFrameSeq = null;
                    this._lastTileMono = null;
                    this.contentChangedAt = null;
                    this._screenGeometryEpoch = (this._screenGeometryEpoch || 0) + 1;
                    this._log('screen-size-changed', { w: nextW, h: nextH, geometryEpoch: this._screenGeometryEpoch });
                }
            }
            if (!this.initSent) {
                this.initSent = true;
                const rk = this.relay;
                rk.sendBinary(this.enc.compression()); rk.sendBinary(this.enc.unpause()); this._pollInputPermission(rk);
                for (const kc of [16, 17, 18, 91, 92, 16]) rk.sendBinary(this.enc.key(kc === 91 || kc === 92 ? 3 : 1, kc)); // MISC-2（R1 核对保留）：初始化扫尾，Win 用扩展抬起 3
                rk.sendBinary(this.enc.getDisplays());
            }
            return;
        }
        if (cmd === 17) {
            const text = view.slice(4, cmdsize).toString('utf8');
            this._log('agent-message', { text: text.slice(0, 160) });
            if (typeof this.onAgentText === 'function') {
                try { this.onAgentText(text); } catch (e) { /* receipt parser must not break the kvm loop */ }
            }
            return;
        }
        if (cmd === 65) { this._log('agent-alert', { text: view.slice(4, cmdsize).toString('utf8').slice(0, 160) }); return; }
        if (cmd === 87) { // MNG_KVM_INPUT_LOCK — viewer-proven (agent-desktop-0.0.2.js:304-310):
            // reply is exactly 5 bytes; lock state is byte 4 (non-zero = locked).
            if (cmdsize === 5) {
                clearTimeout(this._inputPermissionTimer);
                this._inputPermissionTimer=null;
                const locked = view[4] !== 0;
                if (this.inputLocked !== locked) { this.inputLocked = locked; this._log('input-lock-changed', { locked }); }
            } else { this._log('input-lock-reply', { len: cmdsize }); }
            return;
        }
        if (cmd === 11 || cmd === 12 || cmd === 14 || cmd === 18 || cmd === 82 || cmd === 88) return; // known, ignore
        this._log('other-cmd', { cmd, size: cmdsize });
    }

    _notifyChange(x, y, t) {
        for (let i = this.changeWaiters.length - 1; i >= 0; i--) {
            const w = this.changeWaiters[i];
            if (w.region && !w.region(x, y)) continue;
            this.changeWaiters.splice(i, 1); clearTimeout(w.timer); w.res({ t, x, y });
        }
    }
    waitChange(region, timeoutMs) {
        return new Promise((res) => {
            const w = { region, res }; this.changeWaiters.push(w);
            w.timer = setTimeout(() => { const i = this.changeWaiters.indexOf(w); if (i >= 0) { this.changeWaiters.splice(i, 1); res(null); } }, timeoutMs);
        });
    }
    _wakeOpening() {
        for (const wake of this._openingWaiters || []) wake();
    }
    _waitOpening(ms, signal) {
        return new Promise(resolve => {
            const wake = () => {
                clearTimeout(timer);
                this._openingWaiters.delete(wake);
                if (signal) signal.removeEventListener('abort', wake);
                resolve();
            };
            const timer = setTimeout(wake, ms);
            this._openingWaiters.add(wake);
            if (signal) signal.addEventListener('abort', wake, { once: true });
        });
    }
    // Gate3 (2027-01-01): host clipboard via the MC control channel.
    // Agent protocol (meshcore getclip/setclip): request
    // {action:'msg',type:'setclip',nodeid,data,sessionid} replies
    // {type:'setclip',success:true,nodeid} (sessionid is not echoed);
    // getclip replies {type:'getclip',data,nodeid}.
    // Verified against the isolated Linux agent + Xvfb session: setclip
    // lands in the X selection, getclip returns it. Before this, the
    // bridge clipboard route always reported agentApply=NOT_RUN.
    _ctrlRequest(msg, pred, timeoutMs = 5000) {
        if (!this.ctrl || this.ctrl.closed || this.ctrlClosed) return Promise.reject(new Error('clipboard: control channel closed'));
        return new Promise((resolve, reject) => {
            const w = { channel: 'ctrl', pred, settled: false };
            const finish = (fn, v) => {
                if (w.settled) return; w.settled = true; clearTimeout(w.timer);
                const i = this.ctrlWaiters.indexOf(w); if (i >= 0) this.ctrlWaiters.splice(i, 1);
                fn(v);
            };
            w.res = v => finish(resolve, v);
            w.rej = e => finish(reject, e);
            w.timer = setTimeout(() => w.rej(new Error('clipboard: agent reply timeout')), timeoutMs);
            if (w.timer.unref) w.timer.unref();
            this.ctrlWaiters.push(w);
            Promise.resolve(this.ctrl.sendText(JSON.stringify(msg))).then(r => {
                if (r && r.status && r.status !== 'SENT_ACCEPTED') w.rej(new Error('clipboard: control write ' + r.status));
            }).catch(e => w.rej(e));
        });
    }
    _queueClipboard(fn) {
        // Replies carry type+nodeid only (no sessionid echo), so clipboard
        // requests must not overlap or a reply could resolve the wrong call.
        const run = this._clipboardQueue.then(fn, fn);
        this._clipboardQueue = run.then(() => {}, () => {});
        return run;
    }
    setClipboard(text) {
        return this._queueClipboard(async () => {
            const sessionid = 'qfclip-' + Math.random().toString(36).substring(2);
            const reply = await this._ctrlRequest(
                { action: 'msg', type: 'setclip', nodeid: this.nodeid, data: String(text), sessionid },
                m => m.action === 'msg' && m.type === 'setclip' && m.nodeid === this.nodeid);
            if (reply.success !== true) throw new Error('clipboard: agent did not confirm setclip');
            return true;
        });
    }
    getClipboard() {
        return this._queueClipboard(async () => {
            const sessionid = 'qfclip-' + Math.random().toString(36).substring(2);
            const reply = await this._ctrlRequest(
                { action: 'msg', type: 'getclip', nodeid: this.nodeid, sessionid },
                m => m.action === 'msg' && m.type === 'getclip' && m.nodeid === this.nodeid);
            return typeof reply.data === 'string' ? reply.data : null;
        });
    }
    async settle(quietMs, maxMs, signal = null) {
        // Internal quiet-wait only (monotonic clock). Settle is NOT a
        // freshness/refresh verification criterion (ruling §3.5, §12.1):
        // quiet alone never proves a new frame arrived. No tile ever
        // received => nothing to wait for (matches the old behaviour where
        // lastTileAt=0 made the quiet check pass immediately).
        if (this._lastTileMono == null) return;
        const start = nowMonoMs();
        for (;;) {
            const now = nowMonoMs();
            const wait = Math.min(start + maxMs - now, this._lastTileMono + quietMs - now);
            if (wait <= 0 || this.closed || this.ctrlClosed) return;
            await waitOpeningSignal(sleep(Math.min(100, wait)), signal);
        }
    }
    // P2: resolve pending refresh verifications whose request predates this
    // (0,0) frame. Attribution is ordering-based: the MeshCentral KVM tile
    // protocol (cmd 3) carries no request id, so a frame is attributable to
    // a refresh request iff its tile sequence is >= the sequence recorded
    // AFTER the refresh command was sent (single-threaded send, no tile
    // handler can interleave). Residual limitation (recorded honestly): a
    // spontaneous screen-change tile arriving in the same window also
    // satisfies the check — but it is equally valid freshness evidence
    // (the agent is alive and sending a current full frame), so it cannot
    // produce a false "fresh" verdict on a dead desktop: a dead desktop
    // sends no tiles at all and the refresh times out (BF-T15).
    _resolveRefreshWaiters(seq, tMono, tWall, hash, changed) {
        if (!this._refreshWaiters.length) return;
        const done = this._refreshWaiters.filter((w) => seq >= w.seqAfter);
        if (!done.length) return;
        this._refreshWaiters = this._refreshWaiters.filter((w) => seq < w.seqAfter);
        this._lastRefreshVerifiedMono = tMono; this._lastRefreshVerifiedWall = tWall;
        for (const w of done) w.res({ seq, tMono, tWall, hash, changed });
    }
    // P2 (BF-F01, ruling §3.5, §12.1): a refresh is verified ONLY by a
    // (0,0) full frame arriving AFTER the refresh request was sent.
    // Sending the cmd-6 request, or waiting for the tile stream to go
    // quiet, is NOT verification. On success resolves
    // { verified: true, seq, frameAgeMs, verifiedAt } (verifiedAt = wall
    // ms of the verifying frame). On failure rejects with an Error whose
    // code is 'FRAME_REFRESH_TIMEOUT' (P3 maps it to HTTP 504
    // frame-refresh-timeout). Concurrency is 1 per session: concurrent
    // refresh() calls return the SAME promise (one cmd-6 sent, one shared
    // verification) — hence this method is deliberately NOT async: an
    // async method would wrap the stored promise in a fresh one and break
    // the identity guarantee.
    // verifyTimeoutMs defaults to the ruling value (12 s); callers MUST NOT
    // pass a shorter value in production paths — the override exists only
    // for isolation tests.
    refresh({ verifyTimeoutMs = P2_REFRESH_VERIFY_MS, signal = null, settleQuietMs = 1500, settleLimitMs = 2000 } = {}) {
        if (!this.relay) return Promise.reject(new Error('not connected'));
        if (this._refreshInFlight) return this._refreshInFlight;
        const inner = (async () => {
            const requestedMono = nowMonoMs(); const requestedWall = Date.now();
            // GAP-B（UG-T14／合同 V2 §七 7.3）：刷新请求身份。attemptSeq 每会话
            // 单调递增；错误对象附 refreshAttempt{attemptSeq, requestMono, generation}。
            const attemptSeq = (this._refreshAttemptSeq = (this._refreshAttemptSeq || 0) + 1);
            // GAP-B（UG-F03／合同 V2 §七 7.3）：必须等 sendBinary 的 Promise
            // 结算后再进刷新等待；同步 throw／拒绝／非接受状态均按归因表映射，
            // 不得把“已调用 socket.write”当作“已发送”。
            const relay = this.relay;
            const generation = this.sessionGeneration;
            let seqAfter;
            try {
                const sendResult = relay.sendBinary(this.enc.refresh());
                // socket.write has been called, but waiting for the write
                // callback / low water mark can outlast the round trip.
                // Capture the boundary now. No verification before acceptance.
                seqAfter = this.tileSeq;
                if (sendResult && typeof sendResult.then === 'function') {
                    const settled = await waitOpeningSignal(sendResult, signal);
                    const sendStatus = settled && settled.status;
                    if (sendStatus === 'NOT_SENT_CLOSED') {
                        const e = new Error('refresh request was not sent: relay closed');
                        e.code = 'REFRESH_NOT_SENT'; e.refreshRequestedAt = requestedWall;
                        e.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                        throw e;
                    }
                    if (sendStatus !== 'SENT_ACCEPTED') {
                        const e = new Error('refresh request transport outcome unknown: ' + String(sendStatus));
                        e.code = 'REFRESH_TRANSPORT_UNKNOWN'; e.refreshRequestedAt = requestedWall;
                        e.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                        throw e;
                    }
                } else if (sendResult !== undefined) {
                    // 非 Promise 的同步返回值（旧桩）：按旧帧验证继续，记 legacy-unverified。
                    this._log('refresh-send-legacy-unverified', { attemptSeq });
                }
                // sendBinary 返回 undefined（旧同步桩）：继续旧帧验证路径。
            } catch (e) {
                if (e && e.code === 'ABORT_ERR') {
                    e.refreshRequestedAt = requestedWall;
                    e.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                    throw e;
                }
                if (e && (e.code === 'REFRESH_NOT_SENT' || e.code === 'REFRESH_TRANSPORT_UNKNOWN')) throw e;
                const err = new Error('refresh request send failed: ' + String((e && e.message) || e));
                err.code = 'REFRESH_TRANSPORT_UNKNOWN'; err.refreshRequestedAt = requestedWall;
                err.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                throw err;
            }
            this.lastFullRefreshAt = requestedWall; // legacy alias (compat)
            this._lastRefreshRequestedMono = requestedMono; this._lastRefreshRequestedWall = requestedWall;
            const verified = await new Promise((resolve, reject) => {
                let done = false;
                const finish = (fn, arg) => { if (done) return; done = true; clearTimeout(timer); clearInterval(closedPoll); if (signal) signal.removeEventListener('abort', onSignalAbort); fn(arg); };
                const w = { seqAfter, res: (info) => finish(resolve, info) };
                const timer = setTimeout(() => {
                    const i = this._refreshWaiters.indexOf(w);
                    if (i >= 0) this._refreshWaiters.splice(i, 1);
                    const e = new Error('frame refresh timed out: no valid full frame arrived after the refresh request');
                    e.code = 'FRAME_REFRESH_TIMEOUT'; e.refreshRequestedAt = requestedWall;
                    // GAP-B（合同 §七 7.1）：等待阶段错误同样附刷新尝试身份。
                    e.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                    finish(reject, e);
                }, verifyTimeoutMs);
                // A refresh in flight when the session closes must not hang
                // for the full verification window: close() is P1's zone and
                // does not notify waiters, so poll the closed flag here.
                const closedPoll = setInterval(() => {
                    if (!this.closed && !this.ctrlClosed) return;
                    const i = this._refreshWaiters.indexOf(w);
                    if (i >= 0) this._refreshWaiters.splice(i, 1);
                    const e = new Error('frame refresh aborted: session closed while waiting for the verifying frame');
                    e.code = 'SESSION_CLOSED'; e.refreshRequestedAt = requestedWall;
                    // GAP-B（合同 §七 7.1）：等待阶段错误同样附刷新尝试身份。
                    e.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                    finish(reject, e);
                }, 100);
                // E01 (MG-09 rework 2, REV.2 supplement, P0): a caller
                // that passes an AbortSignal gets a prompt abort instead
                // of waiting out the verification window. The listener is
                // installed only on the refresh attempt this call created
                // (the shared in-flight promise keeps its identity: a
                // concurrent caller reuses it and its own signal is not
                // attached — documented, not a silent downgrade: during
                // session open no other refresh is in flight).
                const onSignalAbort = () => {
                    const i = this._refreshWaiters.indexOf(w);
                    if (i >= 0) this._refreshWaiters.splice(i, 1);
                    const e = new Error('frame refresh aborted: opening cancelled while waiting for the verifying frame');
                    e.code = 'ABORT_ERR'; e.name = 'AbortError'; e.refreshRequestedAt = requestedWall;
                    e.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                    finish(reject, e);
                };
                if (signal) {
                    if (signal.aborted) { onSignalAbort(); }
                    else signal.addEventListener('abort', onSignalAbort, { once: true });
                }
                // MG-09 rework 3 (R3-03): if the attempt already finished
                // (a pre-aborted signal ran onSignalAbort above, so done is
                // true), do NOT enqueue the waiter — the old code pushed it
                // unconditionally and the dead waiter lingered in
                // _refreshWaiters forever. The same guard covers the
                // abort-vs-registration race (RF04): an abort landing
                // between the listener and this line sets done first.
                if (done) return;
                this._refreshWaiters.push(w);
                // Only reuse a full-size keyframe still valid at acceptance.
                // A strip, resize, changed delta, aborted attempt or old
                // transport must never turn a pending write into a success.
                if (this._lastFullFrameSeq != null && this._lastFullFrameSeq >= seqAfter &&
                    this.relay === relay && this.sessionGeneration === generation &&
                    !this.closed && !this.ctrlClosed && !this._snapshotDeltaDirty &&
                    this.fullFrame && tileRole(this.fullFrame.jpeg, this.screenW, this.screenH).role === 'keyframe') {
                    this._resolveRefreshWaiters(this._lastFullFrameSeq, this._lastFullFrameMono,
                        this._lastFullFrameWall, this.fullFrame.hash, this.contentChangedAt === this._lastFullFrameWall);
                }
            });
            this.consecutiveRefreshFailures = 0; this.lastRefreshError = null;
            // Post-verification settle (stability nicety, NOT the criterion):
            // let trailing delta tiles land so the returned frame is quiet.
            // Bounded by the remaining verification budget so a refresh()
            // call never exceeds the 12 s verification window by much.
            const elapsed = nowMonoMs() - requestedMono;
            const settleBudget = Math.max(0, Math.min(2000, settleLimitMs, verifyTimeoutMs - elapsed));
            if (settleBudget > 0) {
                // Opening may pass a shorter quiet window (the frame was
                // already verified by a post-request full frame); the public
                // default stays 1500 ms for existing callers.
                const quiet = Number.isFinite(settleQuietMs) && settleQuietMs >= 0 ? settleQuietMs : 1500;
                try { await this.settle(quiet, settleBudget, signal); }
                catch (e) {
                    if (e && e.code === 'ABORT_ERR') {
                        e.refreshRequestedAt = requestedWall;
                        e.refreshAttempt = { attemptSeq, requestMono: requestedMono, generation: this.sessionGeneration ?? null };
                    }
                    throw e;
                }
            }
            return { verified: true, seq: verified.seq, frameAgeMs: nowMonoMs() - verified.tMono, verifiedAt: verified.tWall, attemptSeq };
        })();
        const run = inner.then(
            (v) => v,
            (e) => {
                // GAP-B（UG-T14／合同 V2 §七 7.3）：失败时一律置 lastRefreshError
                // 为失败码；仅 FRAME_REFRESH_TIMEOUT 递增连续失败计数（UG-T14：
                // 同一次刷新失败不得重复计数）；REFRESH_NOT_SENT／
                // REFRESH_TRANSPORT_UNKNOWN／SESSION_CLOSED 不计数。
                this.lastRefreshError = (e && e.code) ? e.code : 'REFRESH_TRANSPORT_UNKNOWN';
                if (e && e.code === 'FRAME_REFRESH_TIMEOUT') this.consecutiveRefreshFailures++;
                throw e;
            }
        );
        // Clear the in-flight slot when settled. This cleanup handler is
        // attached before any caller can await `run`, so it always runs
        // before a caller's continuation resumes after `await refresh()`.
        run.then(
            () => { if (this._refreshInFlight === run) this._refreshInFlight = null; },
            () => { if (this._refreshInFlight === run) this._refreshInFlight = null; }
        );
        this._refreshInFlight = run;
        return run;
    }
    // Wait for the initial full frame to settle, then force a refresh so the
    // first snapshot is a complete, quiet frame (0c baseline).
    // P2: the initial verification deadline is 15 s (shared contract §3.5);
    // if no (0,0) frame arrives in that window the promise REJECTS with
    // code 'NO_FRESH_FRAME' instead of silently returning a stale/absent
    // frame. timeoutMs override exists only for isolation tests.
    async settleInitialFrame({ timeoutMs = P2_INITIAL_FRAME_MS, signal = null, initialQuietMs = 2500, settleQuietMs = 1500, acceptInitialKeyframe = false } = {}) {
        // E01 (MG-09 rework 2, REV.2 supplement, P0): accept the
        // opening's AbortSignal so a cancelled opening aborts this wait
        // promptly instead of waiting out the verification window; the
        // signal is also passed through to refresh().
        const throwIfAborted = () => {
            if (signal && signal.aborted) {
                const e = new Error('settleInitialFrame aborted: session closed during open');
                e.code = 'ABORT_ERR'; e.name = 'AbortError';
                throw e;
            }
            if (this.closed || this.ctrlClosed) {
                const e = new Error('session closed before first frame');
                e.code = 'SESSION_CLOSED';
                throw e;
            }
        };
        throwIfAborted();
        const dl = nowMonoMs() + timeoutMs;
        // Some agents send only deltas or no initial tile on a static
        // desktop. Request one verified refresh instead of waiting 15s
        // for unsolicited pixels. Never skip the verification itself.
        const requestBy = initialQuietMs === 0 ? Math.min(dl, nowMonoMs() + 250) : dl;
        const quiet = Number.isFinite(initialQuietMs) && initialQuietMs >= 0 ? initialQuietMs : 2500;
        while (nowMonoMs() < requestBy) {
            throwIfAborted();
            const now = nowMonoMs();
            const hasOrigin = this.tiles.has('0,0') && this._lastTileMono != null;
            if (hasOrigin && now - this._lastTileMono >= quiet) break;
            const wait = hasOrigin ? Math.min(requestBy - now, this._lastTileMono + quiet - now) : requestBy - now;
            await this._waitOpening(wait, signal);
        }
        throwIfAborted();
        if (!this.tiles.has('0,0') && (quiet !== 0 || nowMonoMs() >= dl)) { const e = new Error('no fresh frame: initial full frame did not arrive within the verification deadline'); e.code = 'NO_FRESH_FRAME'; throw e; }
        // A complete keyframe delivered during this handshake already
        // establishes the initial picture. Do not wait up to 12s for the
        // host to resend an identical JPEG. Regions, legacy payloads and
        // stale/replaced sources still require explicit verification.
        const source = this._keyframeSource;
        if (acceptInitialKeyframe && source && source.seq === this._lastFullFrameSeq &&
            source.relay && source.relay === this.relay && !source.relay.closed && this.paired &&
            Number.isInteger(source.generation) && source.generation === this.sessionGeneration &&
            this._lastFullFrameMono != null && nowMonoMs() - this._lastFullFrameMono <= 1000 &&
            this.snapshot({ quietMs: 0 }).frameComplete) return;
        // An active desktop may never go quiet. Bound only the extra delay.
        const settleLimitMs = quiet === 0 && Number.isFinite(settleQuietMs) ? settleQuietMs : 2000;
        await waitOpeningSignal(this.refresh({ signal, settleQuietMs, settleLimitMs, verifyTimeoutMs: Math.max(1, Math.min(P2_REFRESH_VERIFY_MS, dl - nowMonoMs())) }), signal);
        throwIfAborted();
    }

    // Snapshot semantics (P2, ruling §十一–§十二): the latest full-frame
    // (0,0) tile, with structural completeness and freshness reported
    // SEPARATELY. frameComplete = structural (a (0,0) frame exists AND
    // the tile stream has been quiet >= quietMs). frameFresh = a trusted
    // full frame arrived within the max-freshness window (30 s). A frame
    // can be complete but stale, or fresh but not yet complete. NEVER
    // derive liveness from capturedAt: on a static desktop capturedAt
    // (content capture time) stays old while fresh frames keep arriving
    // (BF-F02) — the freshness clock is the last (0,0) ARRIVAL.
    // desktopHealth (P2's data-plane view; P2 never emits DEAD — the close
    // decision is P3's): UNKNOWN = no frame ever; DEGRADED = a refresh
    // verification failed (strongest signal); STALE = frame aged past the
    // freshness window; HEALTHY = fresh. Precedence: DEGRADED > STALE >
    // HEALTHY; UNKNOWN only before any frame or any failed refresh.
    snapshot({ quietMs = 1500 } = {}) {
        // Never hand out a JPEG whose geometry no longer matches the current
        // display (for example a 1920x984 frame after a size command reported
        // 1920x1080). A stale baseline is no frame at all; the route will ask
        // for a fresh keyframe instead of silently cropping the bottom.
        const rawFrame = this.fullFrame;
        const f = rawFrame && rawFrame.w === this.screenW && rawFrame.h === this.screenH ? rawFrame : null;
        if (rawFrame && !f) this._snapshotDeltaDirty = true;
        const now = nowMonoMs();
        const quiet = this._lastTileMono != null ? (now - this._lastTileMono) : Infinity;
        const frameComplete = !!(f && !this._snapshotDeltaDirty && quiet >= quietMs);
        const frameAgeMs = this._lastFullFrameMono != null ? (now - this._lastFullFrameMono) : null;
        const frameFresh = !this._snapshotDeltaDirty && frameAgeMs != null && frameAgeMs <= P2_MAX_FRESH_MS;
        const stale = !frameFresh;
        let desktopHealth;
        if (this.consecutiveRefreshFailures > 0) desktopHealth = 'DEGRADED';
        else if (!f) desktopHealth = 'UNKNOWN';
        else if (stale) desktopHealth = 'STALE';
        else desktopHealth = 'HEALTHY';
        return {
            jpeg: f ? f.jpeg : null,
            hash: f ? f.hash : null,
            width: this.screenW, height: this.screenH,
            frameComplete,
            frameFresh,
            stale,
            frameAgeMs,
            capturedAt: f ? f.t : null,
            contentChangedAt: this.contentChangedAt,
            lastTileAt: this.lastTileAt || null,
            lastRefreshRequestedAt: this._lastRefreshRequestedWall,
            lastRefreshVerifiedAt: this._lastRefreshVerifiedWall,
            lastFullRefreshAt: this.lastFullRefreshAt || null,
            desktopHealth,
            sessionGeneration: this.sessionGeneration,
            tileCount: this.tiles.size, tileMsgs: this.tileMsgs, tileBytes: this.tileBytes,
            // GAP-B 补齐字段（合同 V2 §二 2.2，3 项）：
            consecutiveRefreshFailures: this.consecutiveRefreshFailures,
            lastRefreshError: this.lastRefreshError,
            refreshInFlight: !!this._refreshInFlight,
        };
    }

    // GAP-A (U-1, ruling §6.2 + contract §1.5): bind-once generation.
    // First bind of a legal generation: allowed. Rebind of the SAME
    // generation: idempotent, accepted. Rebind to a DIFFERENT generation:
    // rejected (a KVM must never be re-marked as a new session — this
    // subsumes the "no rebind while refresh/input/callbacks are in
    // flight" prohibition, since a different value can never be bound
    // at all and the same value is a no-op). Binding on a closed KVM:
    // rejected. Null / illegal values: rejected, never live-qualified.
    // Called by the bridge at session open, before connect (ruling §6.1).
    setSessionGeneration(n) {
        if (!Number.isInteger(n) || n < 1) throw new Error('sessionGeneration must be a positive integer');
        if (this.closed) throw new Error('sessionGeneration cannot be bound on a closed KVM session');
        if (this.sessionGeneration !== null) {
            if (this.sessionGeneration === n) return this.sessionGeneration;
            throw new Error('sessionGeneration rebind rejected: already bound to ' + this.sessionGeneration + ', got ' + n);
        }
        this.sessionGeneration = n;
        return this.sessionGeneration;
    }

    // Conservative screen-state heuristic (DESIGN §5). Any doubt -> non-desktop.
    // 'unknown': no frame yet. 'locked': frame is (near-)uniform black.
    // 'desktop': a non-uniform frame exists. Input is gated off independently
    // until P5, so this never authorises an action by itself.
    screenState() {
        const f = this.fullFrame;
        if (!f) return 'unknown';
        const b = f.jpeg;
        // Sample the frame bytes: a locked/off screen compresses to a tiny,
        // near-uniform JPEG. Threshold is deliberately conservative.
        if (b.length < 4000) {
            let distinct = 0; const seen = new Set();
            for (let i = 0; i < b.length; i += 97) { seen.add(b[i]); if (seen.size > 24) break; }
            distinct = seen.size;
            if (distinct <= 24) return 'locked';
        }
        return 'desktop';
    }

    async close() {
        clearTimeout(this._inputPermissionTimer);
        this._inputPermissionTimer=null;
        // MISC-1-R1（关闭扫尾，第三处）：先中断在途 combo（置位后 keyCombo
        // 在下一个 await 边界走受控清理），再清输入节流定时器并丢弃待发
        // 延迟鼠标（P4：关闭时未发出的 move 不得事后发出、不得计入
        // emitted），再发修饰键扫尾（此时中继仍开、扫尾帧能发出），最后
        // 标记输入通道已关闭（此后任何 _emit 均为 NOT_SENT_CLOSED）。
        // 顺序不可颠倒：先 markInputClosed 会导致扫尾帧被拒发。
        // abortCombo / 丢弃 / 扫尾均 best-effort，不阻塞关闭。
        for (const w of this.changeWaiters || []) { clearTimeout(w.timer); w.res(null); }
        this.changeWaiters = [];
        try { this.input && this.input.abortCombo(); } catch (e) {}
        let pendingMoveDropped = null;
        try { if (this.input) pendingMoveDropped = this.input.discardPendingMove('session-closed'); } catch (e) {}
        let releaseResults = null;
        // GAP-C: releaseAllModifiers() 现为 async——必须 await 扫尾完成后再
        // markInputClosed，否则 markInputClosed 会抢在扫尾帧发出前置位，
        // 后 4 个修饰键被拒发（NOT_SENT_CLOSED）。扫尾仍 best-effort：
        // 2 秒未完成即放行关闭（后台扫尾继续跑，其后帧按通道状态诚实结算），
        // 不阻塞关闭。
        try {
            if (this.input) {
                let timeout;
                try {
                    releaseResults = await Promise.race([
                        this.input.releaseAllModifiers(),
                        new Promise(resolve => { timeout = setTimeout(() => resolve(null), 2000); }),
                    ]);
                } finally { clearTimeout(timeout); }
            }
        } catch (e) {}
        try { if (this.input) this.input.markInputClosed(); } catch (e) {}
        // P4: the close record states exactly what happened — a dropped
        // pending move is DROPPED (never SENT), the sweep results are per
        // key (cleanup_transport_accepted at best, never
        // remote_key_release_confirmed — no ack is observed here).
        this.inputCloseStats = { pendingMoveDropped, releaseResults };
        try { this.relay && this.relay.sendText('{"ctrlChannel":"102938","type":"close"}'); } catch (e) {}
        this._stopRtt(); // P1：停探针间隔＋清全部在途探针定时器（原先只停间隔，waiter 定时器无、
        // 应答停后条目无限累积；见调查 E1）。ctrl/relay WS 各自的 Ping 定时器由其 close() 停。
        clearInterval(this.ctrlPing);
        try { this.relay && this.relay.close(); } catch (e) {}
        try { this.ctrl && this.ctrl.close(); } catch (e) {}
        this.closed = true; this.closeAt = Date.now();
        this._wakeOpening();
        // GAP-B（合同 V2 §二 2.1）：对端错误后资源状态由 'pending-cleanup' 改为 'cleaned'。
        if (this._peerError) this._resourceStateAfterPeerError = 'cleaned';
        await sleep(200);
    }
    // MG-09 rework 3 (R3-02): fencing probe — true only when this session's
    // underlying transport is provably destroyed, so the bridge can fence
    // (FENCED) an old resource whose close() itself never settled. True in
    // exactly two cases: (a) close() ran to completion or the relay peer
    // closed it (this.closed); (b) a connect attempt was cancelled/failed
    // and its cleanupAttempt destroyed both channels (this._connectDead
    // with both refs nulled — _connectDead is reset on the next connect
    // and on success, so a stale true cannot leak across attempts).
    // Anything else — including "close() was never called" — is false:
    // the absence of proof is UNKNOWN, never FENCED.
    isTransportDestroyed() {
        if (this.closed === true) return true;
        if (this._connectDead === true && this.relay == null && this.ctrl == null) return true;
        return false;
    }
}

module.exports = { makeEnc, VK, MODIFIER_VKS, InputChannel, KvmSession, hashBuf, parseVisibleNodes, utf16UnitsForScalar, COMBO_DWELL_MS, PRIMARY_HOLD_MS, SEND_RESULTS, InputSendError };
