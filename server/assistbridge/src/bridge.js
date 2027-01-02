'use strict';
// Assistant control bridge — main service (DESIGN §5, §8).
//
// Loopback-only HTTP+JSON service (UDS preferred, TCP 127.0.0.1 fallback).
// No public listener. Authenticated by bridge tokens (sha256 hashes only,
// see tokens.js). One session at a time, whitelist-only target, fail-closed
// notify gate at open, full audit + replay record per session.
//
// State machine: idle -> opening -> live -> closing -> idle.
// The open check-and-set happens SYNCHRONOUSLY before the first await, so
// two concurrent opens cannot both pass the single-session check.
// Idle timeout 120 s (no input/snapshot call), absolute max 30 min, cooling
// 5 min after local-kill / owner-remote-kill. /kill also writes the
// persistent DISABLED flag (clearing it requires a human deleting the file).
//
// Control surface (mouse/key/text/file) stays closed until controlEnabled
// is explicitly on. /text is no longer a blanket 403: a checked per-key
// string is sent through the existing input queue. A bad hash sends nothing.
// The queue stays serial and does not retry an unknown send. The old
// 20ms/200ms trial floor is no longer inserted between keys or batches.
//
// Nothing in this file logs a credential, cookie, or token value.
//
// R1 重写（2026-11-24，裁决 QFR-300-BRIDGE-COMBO-MOUSE-GATE-RULING-20261124-001）：
//   - MISC-1-R1：_emitBatchAction 改为异步，await kvm.js 的异步 keyCombo；
//     同一会话的 /key、/batch、/mouse 全部走同一独占输入队列串行执行，
//     一个 combo 的全部按下、等待、抬起连续完成，期间其他键盘/鼠标/
//     文字动作不得插入；不同会话互不阻塞（每会话独立队列）。
//   - 取消/超时/发送失败/会话关闭时：队列在动作边界停住，combo 走受控
//     清理释放修饰键并登记真实结果（input-cancelled /
//     input-unknown-outcome，含 comboCleanup），绝不盲目重发组合键。
//   - MISC-3：combo 审计行（单键路由＋批量审计）保留 modifiers＋vk；
//     权限/校验拒绝记 key-refused / batch-refused / mouse-refused，
//     与“已发出”（key/batch 审计行＋changed）和“效果未知”
//     （input-unknown-outcome）四态区分。
//   - 本文件为离线候选，未部署；live 桥未动。
// 2026-12-04 GAP-C 实施（隔离候选，未部署；裁决 §十七 UG-F01/UG-F04/UG-F05、§十八 GAP-C、合同 §四/§五/§六）：
//  - _inputGateCheck 扩为九项共同检查入口（合同 §4.5），失败原因取合同
//    11 码；旧 'session-not-live'／'input-cancelled'／'transport-closed'
//    三个门禁原因码退役（HTTP 错误串与审计事件名不在此列）。
//  - 三路由（mouse/key/batch）入队前各加一次门检查，失败为 REFUSED（零帧）。
//  - beforeFlush 钩子改走同一 _inputGateCheck（合同 §8）。
//  - _emitBatchAction 各步 await 真实异步发送（UG-F01）；批末 end-flush await。
//  - 三路由结局恒 SENT_UNCONFIRMED（UG-F05；changed 不产生 EFFECT_VERIFIED）。
//  - sendStats/steps 新增 unknown/framesUnknown 桶（UG-F04 结算口径）。
// 已验证身份、且两个通道仍可写时，RTT/画面状态只作观测。
// strictInputHealth=true 可切回严格准入；不会改写 RTT 资格。
const http = require('http');
const { ConnectSession } = require('./connect-session');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { loadConfig, saveConfigPatch, isValidNodeId, DEFAULTS } = require('./config');
const { TokenStore, extractToken } = require('./tokens');
const { AuditLog, textDetail, keyDetail, mouseDetail, snapshotDetail } = require('./audit');
const { Outbox } = require('./notify');
const { SessionReplay } = require('./replay');
const { KvmSession, COMBO_DWELL_MS, PRIMARY_HOLD_MS, InputSendError } = require('./kvm');
const { zoneOf, snapshotResponse, ordinarySnapshotDecision, mapPointer } = require('./frame-assembler');
const { normalizeWheel } = require('./input-wheel');
const { handleAiSession, reviewFastAuthority } = require('./ai-fast-routes');
const mcSession = require('./mc-session');
const { ClipboardChannel, buildDragPlan, negotiateAudio, publicClipboardView } = require('./session-channels'); // 补改线3：剪贴板/拖拽/音频协议层
const { decideOpenGrant } = require('./bridge-grant');
const { acceptChunk, observeFrame, observePermission } = require('./stream-bridge');
const { classifyOpenFailure, publicOpenFailure, openingTimings } = require('./open-failure');
const { createSessionQueue } = require('./session-queue');
const { QfcoreChannel, resolveTransport, setConfiguredTransport } = require('./qfcore-channel');

const VERSION = '1.1.0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Visual feedback is optional and never an execution receipt. Let the KVM
// own the sole timer so a timeout removes its waiter from the channel too.
function observeChange(kvm, body, fallback = 0) {
    const ms = body.waitMs == null ? fallback : Math.max(0, Math.min(2000, Math.floor(Number(body.waitMs) || 0)));
    return ms > 0 ? kvm.waitChange(null, ms) : null;
}

// P3 (BRIDGE-IDLE-FREEZE, 裁决 QFR-300-BRIDGE-IDLE-FREEZE-20261204-001)：
// 单调时钟——全部期限判定一律用单调源；Date.now() 只用于审计时间戳
// （共享合同 §三）。系统时间校准／跳变不得产生错误判定。
const monoMs = () => Number(process.hrtime.bigint() / 1000000n);

// P3：租约「等待原因」封闭枚举草案（TASK-P3 §八：裁决未给封闭枚举，
// 本线先登记草案、不得自行扩大到任意字符串；枚举本身待父线核对后定稿）。
// 取值对应裁决 §10.1 的例子：启动软件等待加载、编译等待结果、下载等待、
// 应用合法处理等待、批量任务、诊断等待。
const LEASE_REASONS = new Set(['software-startup', 'compile', 'download', 'batch-processing', 'app-wait', 'diagnostics']);

// P3：计入恢复退避的健康失败关闭原因（共享合同 §七）。安全拒绝类
// （notify-ack-timeout、权限拒绝、设备不在白名单、人工 kill 等）
// 不得作为普通网络故障自动重试（裁决 §7.3），不计入。
const HEALTH_FAILURE_REASONS = new Set(['health-rtt-timeout', 'health-pong-timeout', 'relay-closed', 'refresh-failed', 'open-failed', 'open-timeout', 'control-closed']);

// GAP-B（裁决 §十 10.4）：同一会话内两次刷新尝试之间的最短退避（3 秒）。
// 与恢复申请退避（_recoverOpen）、人工 kill 冷却（killCooldownMs）三者
// 不得互相替代。模块常量，不入 config（裁决定值，不得由配置改小）。
const REFRESH_RETRY_MIN_GAP_MS = 3000;

// ---------- P3: 服务端输入校验与串行 pacing ----------
// 裁决 QFR-ASSISTBRIDGE-INPUT-FIX-RULING-20261123-001 §三 Q2、§五 Q4、
// §六 Q5、§九 P3。只改 bridge.js 校验层与队列层；编码成帧是 kvm.js
// 的事（P4 线），此处不改编码逻辑。
// G2 返修（本线，2026-11-23）：P4 STATUS-PATCH-SPEC.md 的 status
// 回显补丁落到本文件（见 _capabilityStatus）；G2-02 pacing 尾部毛刺
// 修复见 P3_TIMER_GUARD_MS（1→5ms）。
//
// Pacing（2026-12-23）：裁决 §五 Q4 的 20ms/200ms 是试验下限，不是已证明
// 的最优值。父线要求点击和按键回显压到实测最低。批与批、键与键不再
// 额外 sleep。队列仍串行，发送失败不自动重发，文本批上限仍是 40。
const P3_CHAR_INTERVAL_MS = 0;
const P3_BATCH_INTERVAL_MS = 0;
const P3_TEXT_BATCH_MAX_ACTIONS = 40;
const P3_TIMER_GUARD_MS = 0;
// 画面冻结观察。只记在健康节拍上，不参与空闲或绝对时长裁决。
const FRAME_WATCH_MS = 30000;

// P4 (BRIDGE-IDLE-FREEZE, TASK-P4 §二/§三): seven-layer input outcome
// taxonomy. The layers are distinct states, not synonyms:
//   REFUSED — rejected before any frame was emitted (validation / gate /
//     lock / control-disabled). Zero frames out, counted as refused.
//   NOT_SENT — cancelled before the frame was emitted. Zero frames out.
//   QUEUED — accepted into the queue / delayed, not yet emitted (a move
//     still inside its throttle window). NOT a sent action.
//   SENT_UNCONFIRMED — frames accepted by the transport; no evidence the
//     target executed them. This is the honest ceiling for a fire-and-
//     forget input: `ok: true` in a response means "accepted by the
//     bridge", never "the remote action certainly ran".
//   UNKNOWN_OUTCOME — send failed mid-batch; whether the frames reached
//     the target is unknowable. Never auto-replayed.
//   PARTIAL — some frames accepted, some not (cancel/failure after a
//     prefix was already sent). The accepted prefix is recorded exactly;
//     it is never re-reported as zero sent.
//   EFFECT_VERIFIED — a screen change was observed after the action
//     (bounded wait). `changed` means only "the screen changed", never
//     "the intended effect happened".
const INPUT_OUTCOMES = Object.freeze({
    REFUSED: 'REFUSED',
    NOT_SENT: 'NOT_SENT',
    QUEUED: 'QUEUED',
    SENT_UNCONFIRMED: 'SENT_UNCONFIRMED',
    UNKNOWN_OUTCOME: 'UNKNOWN_OUTCOME',
    PARTIAL: 'PARTIAL',
    EFFECT_VERIFIED: 'EFFECT_VERIFIED',
});

// 裁决 §三 Q2 原文逐字实现：合法修饰键集合与校验函数。
// 16=Shift, 17=Ctrl, 18=Alt, 91=LWin, 92=RWin。
const VALID_MODIFIERS = new Set([16, 17, 18, 91, 92]);

function validModifiers(modifiers) {
  return Array.isArray(modifiers)
    && modifiers.length >= 1
    && modifiers.length <= 4
    && modifiers.every(v =>
      Number.isInteger(v) &&
      VALID_MODIFIERS.has(v)
    )
    && new Set(modifiers).size === modifiers.length;
}

// 裁决 §三 Q2：主键 vk 限定为合法整数虚拟键码，并由命令白名单决定
// 是否允许执行——不是任何 0～255 整数都应在所有权限下被放行。
// 白名单只收有明确用途的键；未列入的一律拒绝（fail-closed）。
// 逐项理由：
//   A–Z (65–90)：标准快捷键字母，Ctrl+A 全选、Ctrl+C 复制、Ctrl+V 粘贴、
//     Ctrl+X 剪切、Ctrl+Z 撤销、Ctrl+S 保存等均属此类；P2 新增的
//     bridge-hotkey.js 只映射此类快捷键。
//   0–9 (48–57)：Ctrl+数字切换标签页 / 应用内编号功能等。
//   F1–F12 (112–123)：应用与系统功能快捷键。
//   9 Tab：Ctrl+Tab 切换、Alt+Tab 切换窗口类组合；
//   13 Enter：Ctrl+Enter 提交；
//   27 Esc：取消 / 关闭类组合；
//   32 Space：Ctrl+Space 等输入法 / 选择类组合；
//   8 Backspace、46 Delete、45 Insert、36 Home、35 End、
//   33 PageUp、34 PageDown、37–40 方向键：编辑与导航类组合。
// 明确排除：修饰键自身作主键 (16/17/18/91/92，无意义)、VK 0（无键）、
// OEM 标点键（187/189 等，键码随键盘布局而变，未经明确决定不放行）、
// VK_PACKET (231)、IME 专用键、鼠标键、保留/未定义区段。
const ALLOWED_COMBO_VK = new Set([
    // A–Z
    65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80,
    81, 82, 83, 84, 85, 86, 87, 88, 89, 90,
    // 0–9
    48, 49, 50, 51, 52, 53, 54, 55, 56, 57,
    // F1–F12
    112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123,
    // 编辑与导航
    9, 13, 27, 32, 8, 46, 45, 36, 35, 33, 34, 37, 38, 39, 40,
]);

// /key 与 /batch 共用的 combo 校验（裁决 §三 Q2）：修饰键合法
// （validModifiers）且主键为白名单内的合法整数虚拟键码。
function isValidCombo(modifiers, vk) {
    return validModifiers(modifiers)
        && Number.isInteger(vk)
        && ALLOWED_COMBO_VK.has(vk);
}

// OPEN-1（2026-11-24 组合级权限门，Line D §1）：服务端唯一批准的
// 14 项精确配对清单。isValidCombo 只校验“修饰键集合 × 主键集合”
// 的交叉（放行 1,890 种），本清单把放行收紧为精确配对；清单放
// 代码常量，不放配置文件，不热加载。只批准 LWin（91），RWin（92）
// 组合一律拒绝；vk:76 是 L（不是 V，V 是 86）。
const COMBO_POLICY_VERSION = 'allowlist-v1-15';
const APPROVED_COMBOS = new Set([
    '17:65', '17:67', '17:86', '17:88', '17:90', '17:89', '17:83', '17:70',
    '17,16:90', '91:82', '18:115', '17,16:27', '91:66', '17:76',
    // 2026-12-26 field fix: Ctrl+T (new tab / reopen closed tab) was
    // rejected as bad-key-params even though T is in ALLOWED_COMBO_VK.
    '17:84',
]);

// 修饰键归一化：先过 validModifiers，再按固定优先级排序
// Ctrl(17) → Shift(16) → Alt(18) → LWin(91) → RWin(92)。
// 规范化只用于查表与审计，不改变执行时的按键顺序（通过门之后
// 仍按调用方原顺序传给 kvm.input.keyCombo）。非法输入返回 null。
const MODIFIER_ORDER = { 17: 0, 16: 1, 18: 2, 91: 3, 92: 4 };
function normalizeModifiers(modifiers) {
    if (!validModifiers(modifiers)) return null;
    return [...modifiers].sort((a, b) => MODIFIER_ORDER[a] - MODIFIER_ORDER[b]);
}

function comboKey(modifiers, vk) {
    return modifiers.join(',') + ':' + vk;
}

// OPEN-1 精确配对门：叠加在 isValidCombo 之上（isValidCombo 本身
// 一字不改，使“结构非法”与“配对未批准”返回不同原因码）。
function isApprovedCombo(modifiers, vk) {
    if (!isValidCombo(modifiers, vk)) return false;
    return APPROVED_COMBOS.has(comboKey(normalizeModifiers(modifiers), vk));
}

// 单 tap 主键：只限定为合法整数虚拟键码（1–255；0 不是真实按键）。
// tap 不套 combo 白名单：审计所见的合法单键（如 F5/F6、PgDn 等）
// 均在此范围内；combo 的白名单收紧只针对组合键主键。
function isValidTapVk(vk) {
    return Number.isInteger(vk) && vk >= 1 && vk <= 255;
}

// 裁决 §七 Q6：统一 Unicode 动作校验——恰好一个 Unicode 标量值，
// 不再用 char.length === 1（Emoji 长度为 2 会被旧规则误拒，孤立
// 代理项长度为 1 却会被旧规则误放）。[...ch] 按码点切分；
// codePointAt 落在代理区 (0xD800–0xDFFF) 即为孤立代理项，拒绝。
// 编码成帧仍是 kvm.js 的事，此处只做校验层。
function isSingleUnicodeScalar(ch) {
    if (typeof ch !== 'string') return false;
    if ([...ch].length !== 1) return false;
    const cp = ch.codePointAt(0);
    if (cp >= 0xD800 && cp <= 0xDFFF) return false; // 孤立高/低代理项
    return true;
}

const HOST_RECEIPT_STATUSES = new Set(['executed', 'rejected', 'timeout', 'takeover', 'interrupted']);

function parseHostReceipt(raw) {
    let obj = raw;
    if (typeof raw === 'string') {
        const text = raw.trim();
        if (!text.startsWith('{')) return null;
        try { obj = JSON.parse(text); } catch (e) { return null; }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    if (obj.qfHostReceipt !== true) return null;
    const opId = typeof obj.opId === 'string' ? obj.opId : '';
    const status = typeof obj.status === 'string' ? obj.status : '';
    if (!opId || !HOST_RECEIPT_STATUSES.has(status) || obj.host !== true) return null;
    const accepted = status === 'executed' && obj.accepted === true && obj.host === true;
    return { qfHostReceipt: true, opId, status, host: true, accepted };
}

class Bridge {
    constructor(cfg, deps = {}) {
        // Fill any missing key from DEFAULTS: a caller that builds cfg by
        // hand (tests, minimal config files) must never leave a path
        // undefined — _persistCooling would silently write nowhere.
        this.cfg = Object.assign({}, DEFAULTS, cfg);
        // Gate-8 M3 wiring: transport selection is resolved once here
        // (env QFR_BRIDGE_TRANSPORT wins over config.transport, default
        // 'legacy' = production behaviour unchanged) and registered
        // process-wide so mc-session's legacy-dial guard also honours a
        // config-file-only transport:'qfcore'. In qfcore mode business
        // routes go through QfcoreChannel (see _handleQfcore); a
        // misconfigured channel is kept as an honest error surfaced by
        // those routes, never a silent legacy fallback.
        this.transport = resolveTransport(this.cfg);
        setConfiguredTransport(this.transport);
        this._qfcore = null;
        this._qfcoreError = null;
        if (this.transport === 'qfcore') {
            try { this._qfcore = deps.qfcoreChannel || QfcoreChannel.fromConfig(this.cfg); }
            catch (e) { this._qfcoreError = e; }
        }
        this.tokens = new TokenStore(cfg.tokensPath);
        const grantFile=cfg.leaControlGrantsFile || process.env.QFR_LEA_BRIDGE_GRANTS_FILE;
        if (grantFile) {
            const policy = ['product-session','../product-session','../../product-session']
                .map(dir=>path.resolve(__dirname,dir,'lea-bridge-grant.cjs')).find(f=>fs.existsSync(f));
            if (!policy) throw Error('Missing product-session/lea-bridge-grant.cjs');
            this._localGrants=require(policy).createGrantFile(grantFile,cfg.leaControlSecret || process.env.QFR_LEA_BRIDGE_SECRET);
        }
        // Preserve the grant identity without a token or digest on the
        // serialized session, including when an id is reused on rotation.
        this._liveGrantHashes = new WeakMap();
        this.audit = new AuditLog(cfg.auditDir);
        this.outbox = new Outbox(cfg.outboxPath, cfg.acksPath);
        this.fastAuthority = deps.fastAuthority;
        this.kvmFactory = deps.kvmFactory || ((opts) => new KvmSession(opts));
        this.session = null;          // null | {id, nodeId, tokenId, state, kvm, replay, openedAt, lastActivityAt, counters, observeTokenId}
        this.coolingUntil = 0;
        this._restoreCooling(); // a restart must not dodge the cooling window
        this.startedAt = Date.now();
        this.snapshotChain = Promise.resolve(); // serialize snapshots (global concurrency 1)
        this._snapshotPending = 0; // bounded queue: never let refresh waiters pile up forever
        this._wlQueue = Promise.resolve(); // QF-24（DS round 1）：串行化加白读-改-写
        this.lastSnapshotAt = 0;
        this._timer = null;
        // P3 (BRIDGE-IDLE-FREEZE)：会话代次序列（单调递增，自 1 起，与
        // sessionId 共同构成会话身份；旧回调不得写入新会话，裁决 §8.2）。
        this._generationSeq = 0;
        // P3：正在进行的 _closeSession promise（BF-F04 竞态守卫：关闭
        // 完成前新会话不得取得执行资格；_routeOpen 遇此守卫即 409）。
        this._closeInFlight = null;
        // R4 F01: multiple independent resource responsibilities. _fence below
        // is only the latest settled record for old diagnostic consumers.
        this._fence = null; // legacy last-record diagnostics only; never an admission authority
        // R4 F01: independent resource/attempt responsibility; unresolved records
        // are never evicted by time, success on another node, or capacity pressure.
        this._resourceFences = new Map();
        this._resourceFenceKeys = new WeakMap();
        this._resourceFenceSeq = 0;
        this._resourceFenceLimit = 256;
        // MG-09 rework 3 (R3-02): the session whose cleanup is currently in
        // flight (for the 409 session-closing detail). Set at _closeSession
        // entry, cleared when its async body finishes.
        this._closingSess = null;
        // MG-09 rework 3 (R3-08): snapshot of the most recent opening's
        // event timeline { sessionId, generation, nodeId, timeline } for
        // tests to read (T01..T11 recorded on the bridge; T08/T12..T14 are
        // test-side). Updated when the terminal settlement is fixed and
        // again when the cleanup settles.
        this._lastTimeline = null;
        // P3：恢复退避记账（裁决 §7.3）：nodeId -> { failures: [{atMono, reason}] }。
        this._recovery = new Map();
        // P3：最近一次关闭记录（含重连建议，供 /status 回显，BF-T05）。
        this._lastClosed = null;
        // A reconnecting client may have missed the final stream line or be
        // using snapshots only. Remember intentional stops for that token.
        this._manualStops = new Map();
        // Fair single-session queue: notice only; authentication, ACK and all
        // gates still run for a promoted waiter. See session-queue.js.
        this._openQueue = createSessionQueue({ ttlMs: 15000 });
        this._lastOpenFailure = null;
        this._hostReceipts = new Map();
        this._hostSent = new Set();
        // 2026-12-26 field fix: a real host round trip (relay + injectInput)
        // regularly exceeds 200 ms, so every fast op ended as a 409 TIMEOUT.
        // The caller may override through bridge cfg. A late receipt is still
        // never counted as success after the deadline (waiter already resolved).
        const configuredDeadline = this.cfg && Number.isFinite(Number(this.cfg.hostReceiptDeadlineMs))
            ? Number(this.cfg.hostReceiptDeadlineMs) : 1200;
        this._hostReceiptDeadlineMs = Math.max(50, Math.min(10000, configuredDeadline));
    }

    // ---------- lifecycle ----------
    start() {
        this.audit.purgeOld();
        SessionReplay.purgeOld(this.cfg.replayDir, this.cfg.replayRetentionDays);
        // Remove a stale UDS socket from a previous run.
        try { if (fs.existsSync(this.cfg.sockPath)) fs.unlinkSync(this.cfg.sockPath); } catch (e) {}
        this.server = http.createServer((req, res) => this._handle(req, res));
        this.server.on('error', (e) => { console.error('[bridge] server error', e.message); process.exit(1); });
        this.server.listen(this.cfg.sockPath, () => {
            try { fs.chmodSync(this.cfg.sockPath, 0o600); } catch (e) {}
            console.log('[bridge] listening on UDS ' + this.cfg.sockPath);
        });
        this.tcpServer = http.createServer((req, res) => this._handle(req, res));
        this.tcpServer.on('error', (e) => { console.error('[bridge] tcp server error', e.message); process.exit(1); });
        this.tcpServer.listen(this.cfg.tcpPort, '127.0.0.1', () => {
            console.log('[bridge] listening on loopback 127.0.0.1:' + this.cfg.tcpPort);
        });
        this._timer = setInterval(() => this._tick(), 10000);
        this.audit.append('bridge-started', { version: VERSION, controlEnabled: !!this.cfg.controlEnabled, whitelistCount: (this.cfg.whitelist || []).length });
    }

    async stop() {
        clearInterval(this._timer);
        if (this.session) await this._closeSession('bridge-stop');
        this.audit.writeAnchor();
        try { this.server && this.server.close(); } catch (e) {}
        try { this.tcpServer && this.tcpServer.close(); } catch (e) {}
        try { if (fs.existsSync(this.cfg.sockPath)) fs.unlinkSync(this.cfg.sockPath); } catch (e) {}
    }

    // P3 (BRIDGE-IDLE-FREEZE)：_tick 是健康检查节拍，不只是超时回收。
    // 每 10 秒：opening 阶段 90 秒硬上限；live 会话按顺序检查——
    // 健康（P1/P2 信号）→绝对上限→租约到期→空闲（仅有效活动续命）。
    // 期限一律用单调时钟（monoMs），不用 Date.now() 做判定。
    _tick() {
        const sess = this.session;
        if (!sess) return;
        const nowMono = monoMs();
        // opening 阶段纳入 90 秒硬上限（共享合同 §三 3.5；裁决 §8.1）。
        // MG-09 接线（裁决 §5.3）：期限自合法 ACK 完成后起算，ACK 等待
        // 本身不消耗预算；ACK 完成后用 sess.connectDeadlineMono，ACK
        // 前（尚未起算）沿用 openStartedMono + openHardTimeoutMs 兜底。
        if (sess.state === 'opening') {
            const openDl = sess.connectDeadlineMono || (sess.openStartedMono + this.cfg.openHardTimeoutMs);
            if (nowMono > openDl) {
                this._closeSession('open-timeout', sess).catch(() => {});
            }
            return;
        }
        if (sess.state !== 'live') return;
        if (sess.transport === 'qfcore') {
            // QFCore sessions have no legacy kvm/health planes; only the
            // local absolute/idle ceilings apply, closed locally.
            if (nowMono - sess.openedAtMono > this.cfg.maxSessionMs) { this._closeQfcoreSession('max-duration'); return; }
            if (nowMono - sess.lastEffectiveActivityMono > this.cfg.idleTimeoutMs) { this._closeQfcoreSession('idle-timeout'); return; }
            return;
        }
        if (!this._grantActive(sess)) {
            this._closeSession('authorization-revoked', sess).catch(() => {});
            return;
        }
        reviewFastAuthority(this,sess);
        // 1. 消费 P1/P2 健康信号：唯一适配层（GAP-B；合同 V2 §三）。
        // 适配层判定关闭（closeRequired）时立即关闭（§10.5），不等下个周期。
        const health = this._unifiedHealthAdapter(sess);
        this._noteFrameAndPermission(sess);
        if (health.closeRequired) {
            this._actOnHealthClose(sess, health);
            return;
        }
        // 2. 绝对会话上限（与空闲／租约独立计时，裁决 §九–§十）。
        if (nowMono - sess.openedAtMono > this.cfg.maxSessionMs) { this._closeSession('max-duration', sess).catch(() => {}); return; }
        // 3. 租约到期即回收（截图调用不得续命，BF-T09）。
        if (sess.lease && nowMono > sess.lease.expiresAtMono) { this._closeSession('lease-expired', sess).catch(() => {}); return; }
        // 4. 空闲回收：只计有效活动（可信新鲜画面／有效输入／租约续期）。
        if (nowMono - sess.lastEffectiveActivityMono > this.cfg.idleTimeoutMs) { this._closeSession('idle-timeout', sess).catch(() => {}); return; }
        // 4.5 后台共享刷新验证（GAP-B；合同 §七 7.2、§十 10.2）：桌面 STALE/
        // DEGRADED 且无在途刷新且退避已过时，启动后台共享刷新（fire-and-forget，
        // 不续命、不阻塞 _tick；结算后重跑适配层，第二次有效失败即关闭）。
        if (sess.desktopHealth === 'STALE' || sess.desktopHealth === 'DEGRADED') {
            // A partial update dirties KVM's single JPEG, even when the live
            // stream can repaint the entire desktop from its tiles. Avoid
            // injecting redundant full-screen refreshes into that stream.
            // Explicit snapshots and recovery from a gap still request one.
            const livePicture = sess.desktopHealth === 'STALE' && this.cfg.strictInputHealth !== true &&
                sess.fastOpened === true && typeof sess.fastStreamEnd === 'function' &&
                sess.framePlane?.latest()?.ok === true;
            if (!livePicture) this._requestSharedRefresh(sess, 'tick-background').catch(() => {});
        }
        // 5. 稳定清除：连续健康验证满 recoveryStableMs 才清除故障计数。
        if (this._isHealthVerified(sess)) {
            if (sess.healthStableSinceMono == null) sess.healthStableSinceMono = nowMono;
            else if (nowMono - sess.healthStableSinceMono >= this.cfg.recoveryStableMs) {
                this._recovery.delete(sess.nodeId);
                sess.healthStableSinceMono = null;
                this.audit.append('recovery-count-cleared', { sessionId: sess.id, nodeId: sess.nodeId, stableMs: this.cfg.recoveryStableMs });
            }
        } else {
            sess.healthStableSinceMono = null;
        }
    }

    // 健康节拍上的观察，不关闭会话，也不改 maxSessionMs / idleTimeoutMs。
    // 冻结和权限静默失效只记在会话和审计上，供父线复查。
    _noteFrameAndPermission(sess) {
        if (!sess) return;
        let snap = null;
        try { snap = sess.kvm && typeof sess.kvm.snapshot === 'function' ? sess.kvm.snapshot() : null; } catch (e) { snap = null; }
        const hash = snap && typeof snap.hash === 'string' ? snap.hash : (snap && typeof snap.sha256 === 'string' ? snap.sha256 : null);
        const source = snap && snap.source === 'screenshot' ? 'screenshot' : 'direct';
        const frame = hash ? { sha256: hash, source } : null;
        const prevFrozen = !!(sess.frameWatch && sess.frameWatch.frozen === true);
        const prevFrameCode = sess.frameWatch ? sess.frameWatch.code : null;
        sess.frameWatch = observeFrame(sess.frameWatch, frame, Date.now(), FRAME_WATCH_MS);
        if (sess.frameWatch && sess.frameWatch.frozen === true && !prevFrozen) {
            this.audit.append('frame-frozen', { sessionId: sess.id, code: sess.frameWatch.code, silentMs: sess.frameWatch.silentMs || 0, closesSession: false });
        } else if (sess.frameWatch && sess.frameWatch.code === 'SCREENSHOT_NOT_DIRECT' && prevFrameCode !== 'SCREENSHOT_NOT_DIRECT') {
            this.audit.append('frame-watch', { sessionId: sess.id, code: 'SCREENSHOT_NOT_DIRECT', closesSession: false });
        }
        const sample = {
            allowed: sess.inputAvailable === true,
            reportedOk: !!(snap && snap.reportedOk === true),
            error: snap && snap.error ? String(snap.error) : '',
        };
        const prevSilent = !!(sess.permissionWatch && sess.permissionWatch.silent === true);
        sess.permissionWatch = observePermission(sess.permissionWatch, sample);
        if (sess.permissionWatch && sess.permissionWatch.silent === true && !prevSilent) {
            this.audit.append('permission-silent-failure', { sessionId: sess.id, code: 'PERMISSION_SILENT_FAILURE', closesSession: false });
        }
    }

    // GAP-B（合同 V2 §三 3.1；裁决 §七、§八、§九、§十）：桥侧唯一健康适配层。
    // 唯一消费入口：P1 healthSnapshot()（14 字段＋补齐 6 字段）＋P2 snapshot()
    // （19 字段＋补齐 3 字段）＋kvm.closed/ctrlClosed。旧 _refreshHealthFromKvm
    // 与 kvm.getHealth() 守卫分支一并删除，不得保留双口径（UG-T08）。
    // 输出固定形状：{ transportHealth, desktopHealth, inputAvailable,
    // closeReason, closeRequired, reasonCode }；并写回 sess 相关字段。
    // 适配层只做归约与写回，不直接关闭会话；关闭动作由调用方按 closeRequired
    // 经 _actOnHealthClose 执行。字段缺失一律按 UNKNOWN 处理：不得据此关闭、
    // 不得据此放行（§2.3／§3.3）。
    _unifiedHealthAdapter(sess) {
        const out = { transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN', inputAvailable: false, closeReason: null, closeRequired: false, reasonCode: null };
        const kvm = sess.kvm;
        // 合同 §九 9.2 关闭原因枚举（适配层校验 kvm 上报原因用；'session-replaced'
        // 为桥侧既有会话身份原因，不在 §九枚举内，见报告口径登记）。
        const CLOSE_REASONS = new Set(['health-rtt-timeout', 'health-pong-timeout', 'relay-closed', 'refresh-failed', 'idle-timeout', 'max-duration', 'lease-expired', 'open-failed', 'open-timeout', 'notify-ack-timeout', 'manual-kill', 'bridge-disabled', 'bridge-stop', 'input-cancelled', 'config-invalid', 'control-closed']);
        const validCloseReason = (r) => (typeof r === 'string' && CLOSE_REASONS.has(r)) ? r : null;
        if (!kvm) { this._writeAdapterOutput(sess, out); return out; }
        // ---- 传输归约（合同 §三 3.2 真值表；§九 9.1）----
        let h = null;
        if (typeof kvm.healthSnapshot === 'function') {
            try { h = kvm.healthSnapshot(); } catch (e) { h = null; }
        }
        const hOk = h && typeof h === 'object';
        const misses = hOk && Number.isInteger(h.rttMisses) && h.rttMisses >= 0 ? h.rttMisses : null;
        const ctrlConn = hOk ? h.ctrlConnected : null;   // true/false/缺失（undefined）
        const relayConn = hOk ? h.relayConnected : null;
        const deathEnabled = hOk ? h.rttDeathEnabled === true : false;
        const pausedByHealth = hOk ? h.inputPausedByHealth === true : false;
        const qualification = hOk ? h.rttQualification : null;
        if (kvm.closed === true) {
            out.transportHealth = 'CLOSED';
            out.closeReason = validCloseReason(hOk ? h.closeReason : null) || 'relay-closed';
            out.closeRequired = true; out.reasonCode = out.closeReason;
        } else if (kvm.ctrlClosed === true) {
            out.transportHealth = 'CLOSED';
            out.closeReason = validCloseReason(hOk ? h.closeReason : null) || 'control-closed';
            out.closeRequired = true; out.reasonCode = out.closeReason;
        } else if (!hOk || misses == null || ctrlConn !== true || relayConn !== true) {
            // 信号缺失／格式错误／通道未建立 → UNKNOWN；不得据此关闭、不得据此放行。
            out.transportHealth = 'UNKNOWN';
        } else if (misses >= 3) {
            if (deathEnabled) {
                out.transportHealth = 'DEAD';
                out.closeReason = 'health-rtt-timeout'; out.closeRequired = true; out.reasonCode = 'health-rtt-timeout';
            } else {
                // 门控关闭：三次超时不判死（UG-T11），只到 SUSPECT。
                out.transportHealth = 'SUSPECT';
            }
        } else if (misses === 2) {
            out.transportHealth = 'SUSPECT';
        } else if (misses === 1) {
            // UG-T10：首次 RTT 超时即 DEGRADED（kvm 侧同步置 _inputPausedByHealth）。
            out.transportHealth = 'DEGRADED';
        } else if (pausedByHealth) {
            // 防御：暂停标志置位但计数为 0／异常时至少 DEGRADED。
            out.transportHealth = 'DEGRADED';
        } else if (qualification === 'VERIFIED') {
            out.transportHealth = 'HEALTHY';
        } else {
            // 未验证且无失败证据 → UNKNOWN（U-7 OPEN；RTT 资格口径见报告）。
            // 但已观测到的失败证据（rttMisses≥1、通道关闭）仍按上表降级，
            // 否则 §9.1 的 DEGRADED/SUSPECT 行在 U-7 关闭前永远不可达。
            out.transportHealth = 'UNKNOWN';
        }
        // ---- 桌面归约（合同 §三 3.3 六级顺序）----
        let snap = null;
        if (typeof kvm.snapshot === 'function') {
            try { snap = kvm.snapshot(this.cfg.strictInputHealth === true ? {} : { quietMs: 0 }); } catch (e) { snap = null; }
        }
        const sOk = snap && typeof snap === 'object';
        const writable = this._liveControlTransport(sess, kvm, h);
        const gen = sOk ? snap.sessionGeneration : null;
        const count = sOk && Number.isInteger(snap.consecutiveRefreshFailures) && snap.consecutiveRefreshFailures >= 0 ? snap.consecutiveRefreshFailures : null;
        const countUnknown = count == null;
        const isStale = sOk ? (snap.stale === true || snap.frameFresh === false) : false;
        const frameComplete = sOk ? snap.frameComplete === true : false;
        const frameFresh = sOk ? snap.frameFresh === true : false;
        const bindingGen = Number.isInteger(kvm.sessionGeneration) ? kvm.sessionGeneration : null;
        if (bindingGen != null && sess.generation != null && bindingGen !== sess.generation) {
            // 会话身份本身失效：KVM 绑定镜像与 Bridge 会话代次不一致
            // （裁决 §10.1 第一级「所属会话无效」）。
            out.desktopHealth = 'CLOSED';
            if (!out.closeReason) { out.closeReason = 'session-replaced'; out.reasonCode = 'session-replaced'; }
            out.closeRequired = true;
        } else if (sOk && Number.isInteger(gen) && sess.generation != null && gen !== sess.generation) {
            // GAP-D 裁定 D-6：绑定一致而单帧代次不符＝该帧不可归因于本会话
            // （UG-T02 的帧级拒绝，由 _getSnapshot 的 generationMismatch 路径
            // 返回 409），不等于会话失效：桌面至多 UNKNOWN，不得据此关闭会话。
            out.desktopHealth = 'UNKNOWN';
        } else if (!sOk) {
            out.desktopHealth = 'UNKNOWN';
        } else if (gen == null) {
            // 代次未绑定（GAP-A U-1 未落地）：帧无法归因于本会话 → UNKNOWN，不得判 HEALTHY。
            out.desktopHealth = 'UNKNOWN';
        } else if (count != null && count >= 2 && !writable) {
            // Strict mode retains the two-failure cutoff. With both channels
            // writable a failed full refresh degrades the picture only.
            out.desktopHealth = 'DEAD';
            if (!out.closeReason) { out.closeReason = 'refresh-failed'; out.reasonCode = 'refresh-failed'; }
            out.closeRequired = true;
        } else if (count != null && count >= 1) {
            out.desktopHealth = 'DEGRADED';
        } else if (isStale) {
            out.desktopHealth = 'STALE';
        } else if (!frameComplete) {
            out.desktopHealth = 'UNKNOWN';
        } else if (!frameFresh) {
            out.desktopHealth = 'UNKNOWN';
        } else if (countUnknown) {
            out.desktopHealth = 'UNKNOWN';
        } else {
            out.desktopHealth = 'HEALTHY';
        }
        // ---- 输入准入（合同 §四 4.2 九项正向合取；§十二 12.1 计算时点）----
        // 本构建 controlEnabled=false，故合取结果恒为 false；但须是算出来的
        // false，不是恒 false（自测须用 controlEnabled=true 的桥实例断言计算逻辑）。
        const nowMono = monoMs();
        let screenState = 'unknown';
        try { screenState = (typeof kvm.screenState === 'function') ? kvm.screenState() : 'unknown'; } catch (e) { screenState = 'unknown'; }
        const leaseValid = !sess.lease || nowMono <= sess.lease.expiresAtMono;
        const idleOk = nowMono - sess.lastEffectiveActivityMono < this.cfg.idleTimeoutMs;
        const absOk = (nowMono - sess.openedAtMono) < this.cfg.maxSessionMs;
        out.inputAvailable =
            typeof sess.id === 'string' && sess.id.length > 0 &&           // ① 会话身份
            Number.isInteger(sess.generation) && sess.generation > 0 &&    // ① 会话代次
            sess.cancelled === false &&                                    // ② 未撤销
            !out.closeRequired && this._grantActive(sess) &&
            (writable || (out.transportHealth === 'HEALTHY' && out.desktopHealth === 'HEALTHY' &&
                frameComplete && frameFresh && !isStale)) &&
            this.cfg.controlEnabled === true &&                           // ⑥ 控制已启用
            this._allowsDesktopInput(sess, kvm, screenState, writable) &&                  // ⑦ 未锁屏且桌面可辨
            absOk && idleOk && leaseValid &&                                            // ⑧ 未到绝对／空闲期限
            sess.state === 'live' && sess.inputCancelled === false && !this._closeInFlight; // ⑨ 未关闭／未取消
        this._writeAdapterOutput(sess, out);
        return out;
    }

    // GAP-B：适配层输出写回会话字段；任一输出字段变化时记一条审计（变化才记，
    // 避免 _tick 每 10 秒刷审计）。closeReason 只在适配层判定关闭时写回。
    _writeAdapterOutput(sess, out) {
        const prev = { transportHealth: sess.transportHealth, desktopHealth: sess.desktopHealth, inputAvailable: sess.inputAvailable };
        sess.transportHealth = out.transportHealth;
        sess.desktopHealth = out.desktopHealth;
        sess.inputAvailable = out.inputAvailable;
        if (out.closeRequired) sess._healthCloseReason = out.closeReason;
        if (prev.transportHealth !== out.transportHealth || prev.desktopHealth !== out.desktopHealth || prev.inputAvailable !== out.inputAvailable) {
            this.audit.append('health-adapter', { sessionId: sess.id, generation: sess.generation, transportHealth: out.transportHealth, desktopHealth: out.desktopHealth, inputAvailable: out.inputAvailable, closeReason: out.closeReason, closeRequired: out.closeRequired });
        }
    }

    // GAP-B（合同 §三、§十 10.5）：适配层判定关闭后的统一动作。只在会话
    // 仍 live 时发起关闭；_closeSession 自身幂等（_closePromise 守卫）。
    _actOnHealthClose(sess, health) {
        if (!sess || sess.state !== 'live') return false;
        if (!health || !health.closeRequired) return false;
        this._closeSession(health.closeReason || 'relay-closed', sess).catch(() => {});
        return true;
    }

    // GAP-B（合同 §七 7.1–7.2、§十 10.2/10.4）：桥侧共享刷新调度。
    // 同一会话内在途刷新共享同一 Promise；上次失败结算后 3 秒内不启动新
    // 尝试（返回 { ok:false, backoff:true, retryAfterMs }，不计入失败）；
    // 每次尝试结算后重跑适配层（§12.1 计算时点），关闭条件满足时立即关闭。
    _requestSharedRefresh(sess, reason) {
        const kvm = sess.kvm;
        if (!kvm || typeof kvm.refresh !== 'function') return Promise.resolve({ ok: false, cause: 'refresh-unavailable' });
        if (sess._sharedRefresh) return sess._sharedRefresh;
        const nowMono = monoMs();
        const last = sess._lastRefreshAttempt;
        if (last && last.outcome !== 'verified' && last.settledMono != null && nowMono - last.settledMono < REFRESH_RETRY_MIN_GAP_MS) {
            return Promise.resolve({ ok: false, backoff: true, retryAfterMs: REFRESH_RETRY_MIN_GAP_MS - (nowMono - last.settledMono), cause: 'refresh-backoff' });
        }
        const startedMono = nowMono;
        const p = (async () => {
            let result;
            let timer = null;
            try {
                // kvm.refresh has its own verification timer, but a wedged
                // shared refresh must not hold the global snapshot chain for
                // minutes. Bound the bridge-side wait independently.
                const deadlineMs = Number.isFinite(this.cfg.refreshDeadlineMs) && this.cfg.refreshDeadlineMs >= 20
                    ? this.cfg.refreshDeadlineMs
                    : Math.max(1000, Math.min(this.cfg.refreshVerifyMs + 3000, 20000));
                const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('__deadline__'), deadlineMs); if (timer.unref) timer.unref(); });
                const raced = await Promise.race([
                    Promise.resolve().then(() => kvm.refresh(this.cfg.strictInputHealth === true ? {} :
                        { settleQuietMs: 0, settleLimitMs: 0 })).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e })),
                    deadline,
                ]);
                if (raced === '__deadline__') {
                    result = { ok: false, cause: 'REFRESH_DEADLINE', attemptSeq: null, requestMono: startedMono, error: 'shared refresh exceeded bridge-side deadline' };
                } else if (raced.ok) {
                    const r = raced.r;
                    result = { ok: true, verified: r && r.verified === true, seq: r ? r.seq : null, attemptSeq: r ? r.attemptSeq : null, requestMono: startedMono };
                } else {
                    const e = raced.e;
                    result = { ok: false, cause: (e && e.code) || 'REFRESH_TRANSPORT_UNKNOWN', attemptSeq: e && e.refreshAttempt ? e.refreshAttempt.attemptSeq : null, requestMono: startedMono, error: String((e && e.message) || e) };
                }
            } catch (e) {
                result = { ok: false, cause: (e && e.code) || 'REFRESH_TRANSPORT_UNKNOWN', attemptSeq: null, requestMono: startedMono, error: String((e && e.message) || e) };
            } finally {
                if (timer) clearTimeout(timer);
            }
            sess._lastRefreshAttempt = { attemptSeq: result.attemptSeq != null ? result.attemptSeq : null, startedMono, settledMono: monoMs(), outcome: result.ok ? 'verified' : 'failed', cause: result.cause || null, reason };
            if (sess._sharedRefresh === p) sess._sharedRefresh = null;
            // 刷新结算后重跑适配层（§12.1）；关闭条件满足时立即关闭，不等下个 _tick。
            if (this.session === sess && sess.state === 'live') {
                const health = this._unifiedHealthAdapter(sess);
                if (health.closeRequired) this._actOnHealthClose(sess, health);
            }
            return result;
        })();
        sess._sharedRefresh = p;
        return p;
    }

    // P3：健康是否通过验证（用于恢复计数清除，裁决 §7.3）。
    // 保守定义：transportHealth 与 desktopHealth 均为 HEALTHY 才算验证通过；
    // 任一为 UNKNOWN／DEGRADED／SUSPECT／STALE／DEAD 均不算。
    _isHealthVerified(sess) {
        return sess.transportHealth === 'HEALTHY' && sess.desktopHealth === 'HEALTHY';
    }

    // P3：截图新鲜度判定（共享合同 §四；字段由 P2 提供）。
    // 返回 { fresh: true|false|null, stale: true|false|null }：
    //   fresh=true  = P2 已证明可信新鲜；stale=true = P2 已判定过时；
    //   null = P2 字段缺失（新鲜度未知），一律按未知处理，不得冒充新鲜。
    _snapshotFreshness(snap) {
        if (!snap) return { fresh: null, stale: null };
        if (snap.frameFresh === true) return { fresh: true, stale: false };
        if (snap.frameFresh === false || snap.stale === true) return { fresh: false, stale: true };
        return { fresh: null, stale: null };
    }

    // P3：恢复退避记账（裁决 §7.3）。只记健康失败（HEALTH_FAILURE_REASONS），
    // 安全拒绝（通知未确认、权限拒绝、人工 kill 等）不计入。
    _recordHealthFailure(nodeId, reason) {
        const nowMono = monoMs();
        let rec = this._recovery.get(nodeId);
        if (!rec) { rec = { failures: [] }; this._recovery.set(nodeId, rec); }
        rec.failures = rec.failures.filter((f) => nowMono - f.atMono <= this.cfg.recoveryWindowMs);
        rec.failures.push({ atMono: nowMono, reason });
        return rec.failures.length;
    }

    // P3：恢复申请门（_routeOpen 调用）。返回 null 表示允许申请；否则
    // 返回 { retryAfterMs, attemptsRemaining, needsReview }，调用方须按
    // 退避等待或返回需核查状态。同一目标、同一故障原因的重复申请合并：
    // 窗口内已有失败记录时按最近一次失败的退避计时，不另开新窗口。
    // 注意：本门目前对人工明确重连与自动恢复一视同仁（保守处理）；
    // 是否给人工重连设显式绕过标志，待父线定夺（见 IMPLEMENTATION-REPORT）。
    _recoveryGate(nodeId) {
        const rec = this._recovery.get(nodeId);
        if (!rec) return null;
        const nowMono = monoMs();
        const recent = rec.failures.filter((f) => nowMono - f.atMono <= this.cfg.recoveryWindowMs);
        if (recent.length === 0) return null;
        if (recent.length >= this.cfg.recoveryMaxAttempts) {
            // 达上限：暂停自动申请，返回需核查状态；窗口滑动，首条过期后恢复。
            const retryAfterMs = this.cfg.recoveryWindowMs - (nowMono - recent[0].atMono);
            return { retryAfterMs, attemptsRemaining: 0, needsReview: true, lastReason: recent[recent.length - 1].reason };
        }
        const backoff = this.cfg.recoveryBackoffMs[Math.min(recent.length, this.cfg.recoveryBackoffMs.length) - 1];
        const elapsed = nowMono - recent[recent.length - 1].atMono;
        if (elapsed < backoff) {
            return { retryAfterMs: backoff - elapsed, attemptsRemaining: this.cfg.recoveryMaxAttempts - recent.length, needsReview: false, lastReason: recent[recent.length - 1].reason };
        }
        return null;
    }

    // P3：重连建议（BF-T05），供 session-closed 审计与 /status 回显。
    _reconnectAdvice(nodeId, reason) {
        const explicit = new Set(['assistant-close', 'user-disconnect', 'local-kill', 'owner-remote-kill', 'owner-close', 'owner-cleanup', 'orphan-cleanup', 'notify-ack-timeout', 'authorization-revoked', 'bridge-stop']);
        const gate = this._recoveryGate(nodeId);
        if (explicit.has(reason)) {
            return {
                reason,
                autoReconnect: false,
                action: 'stay-disconnected',
                sameDevice: false,
                retryAfterMs: 0,
                attemptsRemaining: 0,
                needsReview: false,
                backoffMs: [...this.cfg.recoveryBackoffMs],
                note: reason === 'authorization-revoked'
                    ? 'revocation stops this session and does not reconnect'
                    : 'explicit disconnect does not reconnect',
            };
        }
        const review = !!(gate && gate.needsReview);
        return {
            reason,
            autoReconnect: !review,
            action: review ? 'manual-review' : 'reconnect-same-device',
            sameDevice: true,
            retryAfterMs: gate ? gate.retryAfterMs : 0,
            attemptsRemaining: gate ? gate.attemptsRemaining : this.cfg.recoveryMaxAttempts,
            needsReview: review,
            backoffMs: [...this.cfg.recoveryBackoffMs],
            note: review
                ? 'recovery limit reached within 10 minutes; manual review required'
                : 're-open with the original auth gate (notify ACK, whitelist, single-session limit)',
        };
    }

    _isDisabled() { return fs.existsSync(this.cfg.disabledPath); }
    _isCooling() { return Date.now() < this.coolingUntil; }
    // Cooling survives restarts: the deadline is written to disk on every
    // kill and re-read at boot. (Found by the 2026-11-09 acceptance: a plain
    // restart used to clear the in-memory window.)
    _persistCooling() {
        try { fs.writeFileSync(this.cfg.coolingPath, JSON.stringify({ coolingUntil: this.coolingUntil }) + '\n', { mode: 0o600 }); } catch (e) {}
    }
    _restoreCooling() {
        try {
            const doc = JSON.parse(fs.readFileSync(this.cfg.coolingPath, 'utf8'));
            if (doc.coolingUntil && doc.coolingUntil > Date.now()) this.coolingUntil = doc.coolingUntil;
        } catch (e) { /* no cooling file yet */ }
    }

    // ---------- HTTP plumbing ----------
    async _readBody(req, limit = 65536) {
        return new Promise((resolve, reject) => {
            const chunks = [];
            let total = 0;
            req.on('data', (c) => { total += c.length; if (total > limit) { req.destroy(); reject(new Error('body too large')); } else chunks.push(c); });
            req.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                if (!raw) return resolve({});
                try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('invalid json')); }
            });
            req.on('error', reject);
        });
    }
    _json(res, code, obj) {
        const body = JSON.stringify(obj);
        res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
    }
    _err(res, code, error, extra = {}) { this._json(res, code, { ok: false, error, ...extra }); }

    _findGrant(id) {
        return this.tokens.findById(id) || this._localGrants?.find(id);
    }
    _verifyGrant(req,tok) {
        return this.tokens.verify(tok) || this._localGrants?.verify(req,tok);
    }
    _auth(req, roles) {
        const tok = extractToken(req);
        if (!tok) return { ok: false, code: 401, error: 'missing-token' };
        const rec = this._verifyGrant(req,tok);
        if (!rec) return { ok: false, code: 401, error: 'bad-token' };
        if (roles && !roles.includes(rec.role)) return { ok: false, code: 403, error: 'role-forbidden', role: rec.role };
        return { ok: true, rec };
    }

    async _handle(req, res) {
        try {
            const u = new URL(req.url, 'http://bridge');
            const p = u.pathname;
            if (this.transport === 'qfcore') {
                const handled = await this._handleQfcore(req, res, p, u);
                if (handled) return;
                // Local-only routes (ack/events/whitelist) fall through;
                // they dial nothing. Business routes never fall through
                // to the legacy session layer in qfcore mode.
            }
            if (p === '/status' && req.method === 'GET') return this._routeStatus(req, res);
            if (p === '/session/open' && req.method === 'POST') return this._routeOpen(req, res);
            if (p === '/kill' && req.method === 'POST') return this._routeKill(req, res);
            if (p === '/observe/kill' && req.method === 'POST') return this._routeOwnerKill(req, res);
            if (p === '/ack' && req.method === 'POST') return this._routeAck(req, res);
            if (p === '/events/pending' && req.method === 'GET') return this._routePending(req, res);
            // QF-24：白名单管理（多用户加白口）。查：assistant/owner；加：仅 owner。
            if (p === '/whitelist' && req.method === 'GET') return this._routeWhitelistGet(req, res);
            if (p === '/whitelist' && req.method === 'POST') return this._routeWhitelistAdd(req, res);
            // P3（裁决 §九 Q4）：输入队列查询/清理路由。status 路由不动，
            // 队列状态走独立路由，避免与 P4 线改同一函数冲突。
            const qm = p.match(/^\/session\/([^/]+)\/input-queue\/clear$/);
            if (qm && req.method === 'POST') return this._routeInputQueueClear(req, res, decodeURIComponent(qm[1]));
            // P3（裁决 §十）：任务等待租约。创建／续期：仅 assistant；
            // 查询：assistant/view 均可（与 /status 同口径）。
            const lm = p.match(/^\/session\/([^/]+)\/lease$/);
            if (lm && req.method === 'POST') return this._routeLeaseCreate(req, res, decodeURIComponent(lm[1]));
            if (lm && req.method === 'GET') return this._routeLeaseGet(req, res, decodeURIComponent(lm[1]));
            // RESTful close of one session: same ownership/gates as POST /close.
            const dm = p.match(/^\/session\/([^/]+)$/);
            if (dm && req.method === 'DELETE') return this._routeClose(req, res, decodeURIComponent(dm[1]));
            const m = p.match(/^\/session\/([^/]+)\/(snapshot|mouse|key|text|batch|close|stop|cleanup|release|status|input-queue|drag|clipboard|file)$/);
            if (m) {
                const id = decodeURIComponent(m[1]);
                const action = m[2];
                if (action === 'snapshot' && req.method === 'GET') return this._routeSnapshot(req, res, id, u);
                if (action === 'mouse' && req.method === 'POST') return this._routeMouse(req, res, id);
                if (action === 'key' && req.method === 'POST') return this._routeKey(req, res, id);
                if (action === 'batch' && req.method === 'POST') return this._routeBatch(req, res, id);
                if (action === 'text' && req.method === 'POST') return this._routeText(req, res, id);
                if (action === 'file' && req.method === 'POST') return this._routeFile(req, res, id);
                if (action === 'close' && req.method === 'POST') return this._routeClose(req, res, id);
                if (action === 'stop' && req.method === 'POST') return this._routeClose(req, res, id);
                if ((action === 'cleanup' || action === 'release') && req.method === 'POST') return this._routeCleanup(req, res, id);
                if (action === 'status' && req.method === 'GET') return this._routeSessionStatus(req, res, id);
                if (action === 'input-queue' && req.method === 'GET') return this._routeInputQueue(req, res, id);
                if (action === 'drag' && req.method === 'POST') return this._routeDrag(req, res, id);
                if (action === 'clipboard' && (req.method === 'GET' || req.method === 'POST')) return this._routeClipboard(req, res, id);
            }
            const am = p.match(/^\/session\/([^/]+)\/audio\/negotiate$/);
            if (am && req.method === 'POST') return this._routeAudioNegotiate(req, res, decodeURIComponent(am[1]));
            const fm = p.match(/^\/session\/([^/]+)\/(?:fast|frame|ai)(?:\/.*)?$/);
            if (fm) return handleAiSession(this, req, res, decodeURIComponent(fm[1]), u);
            const om = p.match(/^\/observe\/([^/]+)\/stream$/);
            if (om && req.method === 'GET') return this._routeObserveStream(req, res, decodeURIComponent(om[1]));
            return this._err(res, 404, 'not-found');
        } catch (e) {
            console.error('[bridge] handler error', e && e.message);
            if (!res.headersSent) this._err(res, 500, 'internal-error');
        }
    }

    // ---------- G2-10 返修：P4 STATUS-PATCH-SPEC.md S1 ----------
    // status 必须报告真实能力，不回显配置愿望。两条 status 路由共用
    // 同一个能力对象（本函数），不得各写一份。textAvailable 跟着
    // controlEnabled：控制没开时文本入口关闭；开了以后按逐键发送。
    // unicodeByteOrderVerified 恒 false，直到 0d 夹具实证通过。
    // pacing 报告已实现的队列值（STATUS-PATCH-SPEC §4）：直接读
    // P3 队列常量，不得手写第二份数字；implemented 不得再报 false。
    _capabilityStatus() {
        const unicodeLE = !!this.cfg.unicodeLE;
        return {
            textAvailable: this.cfg.controlEnabled === true,
            textEndpoint: this.cfg.controlEnabled === true ? 'per-key' : 'closed-until-control',
            textEnabledConfig: !!this.cfg.textEnabled, // config echo only
            unicodeLE,
            unicodeByteOrder: unicodeLE ? 'LE' : 'BE',
            unicodeByteOrderVerified: false, // 0d NOT_VERIFIED
            batchMaxActions: 100, // must match _routeBatch 1..100 check
            batchWaitMsDefault: 0, // must match _routeBatch waitMs default
            batchWaitMsMax: 2000, // must match _routeBatch waitMs clamp
            pacing: {
                implemented: true,
                charIntervalMs: P3_CHAR_INTERVAL_MS,
                batchIntervalMs: P3_BATCH_INTERVAL_MS,
                textBatchMaxActions: P3_TEXT_BATCH_MAX_ACTIONS,
                perSessionConcurrency: 1,
                // MISC-1-R1：combo 计时实测值（kvm.js 模块默认值，可由
                // 环境变量 COMBO_DWELL_MS / PRIMARY_HOLD_MS 覆盖）；
                // staging 对照时直接读本字段核对配置，不用猜默认值。
                comboDwellMs: COMBO_DWELL_MS,
                primaryHoldMs: PRIMARY_HOLD_MS,
            },
            // OPEN-1/OPEN-4：组合清单版本与批准项数（只读）。两项均从
            // 同一常量读取，不得手写第二份数字；不暴露清单全文。
            comboPolicyVersion: COMBO_POLICY_VERSION,
            comboApprovedCount: APPROVED_COMBOS.size,
            // 补改线3：会话通道能力如实报告。drag 走现有键鼠通道已实现；
            // clipboard 协议+桥端状态机已实现，被控端 agent 应用/回读
            // 通道无在仓证据，真机 NOT_RUN；audio 仅协议/协商/回归层，
            // 采集播放 NOT_RUN。不得把 NOT_RUN 报成可用。
            sessionChannels: {
                drag: { implemented: true, endpoint: 'POST /session/:id/drag', via: 'mouse-down/move/up input queue' },
                clipboard: { protocol: true, endpoint: 'GET|POST /session/:id/clipboard', agentApply: 'NOT_RUN', maxBytes: 262144 },
                audio: { protocol: true, endpoint: 'POST /session/:id/audio/negotiate', capturePlayback: 'NOT_RUN', codecs: ['pcm16', 'opus'] },
            },
        };
    }

    // ---------- Gate-8 M3: qfcore business routes ----------
    // In transport:'qfcore' mode every business route is served by
    // QfcoreChannel; the legacy session layer (kvm/mc-session) is never
    // touched and a qfcore failure is reported as-is (502/400/501),
    // never retried over legacy. Local-only routes (ack, events,
    // whitelist) fall through to the normal dispatch: they dial nothing.
    _qfcoreReady(res) {
        if (this._qfcore) return true;
        this._err(res, 502, 'qfcore-not-configured', {
            transport: 'qfcore',
            detail: this._qfcoreError ? String(this._qfcoreError.message || this._qfcoreError).slice(0, 200) : 'channel unavailable',
        });
        return false;
    }
    _qfcoreFail(res, e) {
        const code = e && e.code ? String(e.code) : null;
        const status = code === 'QFCORE_INPUT_INVALID' ? 400 : 502;
        this._err(res, status, code === 'QFCORE_INPUT_INVALID' ? 'qfcore-input-invalid' : 'qfcore-failed', {
            transport: 'qfcore', code,
            detail: String((e && e.message) || e).slice(0, 300),
        });
    }
    _qfcoreUnsupported(req, res, p) {
        const a = this._auth(req, req.method === 'GET' ? undefined : ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        return this._err(res, 501, 'qfcore-route-unsupported', { transport: 'qfcore', route: p });
    }
    _closeQfcoreSession(reason) {
        const sess = this.session;
        if (!sess || sess.transport !== 'qfcore') return false;
        this._lastClosed = { sessionId: sess.id, nodeId: sess.nodeId, reason, closedAt: Date.now(), transport: 'qfcore' };
        this.audit.append('session-close', { sessionId: sess.id, deviceId: sess.deviceId, reason, transport: 'qfcore' });
        this.session = null;
        return true;
    }
    _qfcoreSession(req, res, id, roles) {
        const a = this._auth(req, roles);
        if (!a.ok) { this._err(res, a.code, a.error); return null; }
        const sess = this._getSession(id);
        if (!sess || sess.transport !== 'qfcore') { this._err(res, 404, 'session-not-found'); return null; }
        if (a.rec.role !== 'owner' && sess.tokenId !== a.rec.id) {
            this._err(res, 403, 'session-owned-by-other-token'); return null;
        }
        if (sess.state !== 'live') { this._err(res, 409, 'session-not-live', { state: sess.state }); return null; }
        return { a, sess };
    }
    _touchQfcore(sess) {
        sess.lastActivityAt = Date.now();
        sess.lastEffectiveActivityMono = monoMs();
    }

    async _handleQfcore(req, res, p, u) {
        if (p === '/status' && req.method === 'GET') {
            const a = this._auth(req);
            if (!a.ok) { this._err(res, a.code, a.error); return true; }
            this._json(res, 200, {
                ok: true, version: VERSION, uptimeMs: Date.now() - this.startedAt,
                transport: 'qfcore',
                state: this.session ? this.session.state : 'idle',
                sessionId: this.session ? this.session.id : null,
                deviceId: this.session ? (this.session.deviceId || null) : null,
                controlEnabled: !!this.cfg.controlEnabled,
                qfcore: {
                    configured: !!this._qfcore,
                    server: this._qfcore ? this._qfcore.server : null,
                    error: this._qfcoreError ? String(this._qfcoreError.message || this._qfcoreError).slice(0, 200) : null,
                },
                disabled: this._isDisabled(), coolingUntil: this.coolingUntil,
                lastClosed: this._lastClosed,
            });
            return true;
        }
        if (p === '/devices' && req.method === 'GET') {
            const a = this._auth(req, ['assistant', 'view']);
            if (!a.ok) { this._err(res, a.code, a.error); return true; }
            if (!this._qfcoreReady(res)) return true;
            try {
                const devices = await this._qfcore.listDevices();
                this._json(res, 200, { ok: true, transport: 'qfcore', devices });
            } catch (e) { this._qfcoreFail(res, e); }
            return true;
        }
        if (p === '/session/open' && req.method === 'POST') { await this._routeQfcoreOpen(req, res); return true; }
        if (p === '/kill' && req.method === 'POST') {
            const a = this._auth(req, ['assistant']);
            if (!a.ok) { this._err(res, a.code, a.error); return true; }
            if (this.session && this.session.tokenId !== a.rec.id) {
                this._err(res, 403, 'session-owned-by-other-token'); return true;
            }
            const closed = this._closeQfcoreSession('kill');
            this._json(res, 200, { ok: true, transport: 'qfcore', closed });
            return true;
        }
        if (p === '/observe/kill' && req.method === 'POST') {
            const a = this._auth(req, ['owner']);
            if (!a.ok) { this._err(res, a.code, a.error); return true; }
            const closed = this._closeQfcoreSession('owner-kill');
            this._json(res, 200, { ok: true, transport: 'qfcore', closed });
            return true;
        }
        const dm = p.match(/^\/session\/([^/]+)$/);
        if (dm && req.method === 'DELETE') {
            await this._routeQfcoreAction(req, res, decodeURIComponent(dm[1]), 'close', u);
            return true;
        }
        const m = p.match(/^\/session\/([^/]+)\/(snapshot|mouse|key|text|batch|close|stop|cleanup|release|status|input-queue|drag|clipboard|file|lease)$/);
        if (m) {
            await this._routeQfcoreAction(req, res, decodeURIComponent(m[1]), m[2], u);
            return true;
        }
        if (/^\/session\/[^/]+\/(?:audio\/negotiate|fast(?:\/.*)?|frame(?:\/.*)?|ai(?:\/.*)?|input-queue\/clear)$/.test(p)
            || /^\/observe\/[^/]+\/stream$/.test(p)) {
            this._qfcoreUnsupported(req, res, p);
            return true;
        }
        return false;
    }

    async _routeQfcoreOpen(req, res) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        if (!this._qfcoreReady(res)) return;
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const deviceId = body.deviceId || body.nodeId;
        if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 128 || /[\s\x00-\x1f]/.test(deviceId)) {
            return this._err(res, 400, 'bad-deviceId');
        }
        // Same grant discipline as decideOpenGrant, minus the legacy
        // node// id shape: qfcore device ids are kernel ids (dev-1...).
        const rec = a.rec;
        if (rec.revoked === true) return this._err(res, 403, 'token-revoked');
        if (Number.isFinite(rec.expiresAt) && Date.now() >= rec.expiresAt) return this._err(res, 401, 'token-expired');
        if (typeof rec.boundNodeId !== 'string' || !rec.boundNodeId) return this._err(res, 403, 'token-unbound');
        if (rec.boundNodeId !== deviceId) return this._err(res, 403, 'token-device-mismatch');
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        if (this._isCooling()) return this._err(res, 503, 'cooling', { coolingUntil: this.coolingUntil });
        if (this.session) return this._err(res, 409, 'session-exists', { sessionId: this.session.id });
        const frames = Math.max(1, Math.min(30, Number.isInteger(body.frames) ? body.frames : 1));
        const nowMono = monoMs();
        const sess = {
            id: 'sess_' + crypto.randomBytes(8).toString('hex'),
            nodeId: deviceId, deviceId, tokenId: rec.id, state: 'opening',
            transport: 'qfcore', kvm: null, generation: ++this._generationSeq,
            openedAtMono: nowMono, openStartedMono: nowMono,
            openedAt: Date.now(), lastActivityAt: Date.now(),
            lastEffectiveActivityMono: nowMono,
            counters: { mouse: 0, key: 0, text: 0, snapshot: 0, clipboard: 0, file: 0 },
        };
        this.session = sess; // reserve before first await (single-session)
        try {
            const devices = await this._qfcore.listDevices();
            const dev = devices.find((d) => d.id === deviceId);
            if (!dev) { this.session = null; return this._err(res, 404, 'device-not-found', { transport: 'qfcore', deviceId }); }
            if (!dev.online) { this.session = null; return this._err(res, 409, 'device-offline', { transport: 'qfcore', deviceId }); }
            const opened = await this._qfcore.connectFrames(deviceId, frames);
            sess.state = 'live';
            sess.openedAtMono = monoMs();
            this._touchQfcore(sess);
            this.audit.append('session-open', { sessionId: sess.id, deviceId, transport: 'qfcore', frames: opened.frames });
            this._json(res, 200, {
                ok: true, transport: 'qfcore', sessionId: sess.id, deviceId,
                nodeId: deviceId, state: 'live', generation: sess.generation, frames: opened,
            });
        } catch (e) {
            if (this.session === sess) this.session = null;
            this.audit.append('session-open-failed', { deviceId, transport: 'qfcore', code: (e && e.code) || null });
            this._qfcoreFail(res, e);
        }
    }

    async _routeQfcoreAction(req, res, id, action, u) {
        if (action === 'status' && req.method === 'GET') {
            const a = this._auth(req);
            if (!a.ok) return this._err(res, a.code, a.error);
            const sess = this._getSession(id);
            if (!sess || sess.transport !== 'qfcore') return this._err(res, 404, 'session-not-found');
            return this._json(res, 200, {
                ok: true, transport: 'qfcore', sessionId: id, state: sess.state,
                deviceId: sess.deviceId, nodeId: sess.nodeId, generation: sess.generation,
                controlEnabled: !!this.cfg.controlEnabled, counters: sess.counters,
            });
        }
        if (['close', 'stop', 'cleanup', 'release'].includes(action)) {
            const got = this._qfcoreSession(req, res, id, ['assistant', 'owner']);
            if (!got) return;
            this._closeQfcoreSession(action);
            return this._json(res, 200, { ok: true, transport: 'qfcore', sessionId: id, closed: true });
        }
        if (['drag', 'lease', 'input-queue'].includes(action)) {
            return this._qfcoreUnsupported(req, res, '/session/' + id + '/' + action);
        }
        const roles = action === 'snapshot' ? ['assistant', 'view'] : ['assistant'];
        const got = this._qfcoreSession(req, res, id, roles);
        if (!got) return;
        const sess = got.sess;
        if (!this._qfcoreReady(res)) return;
        try {
            if (action === 'snapshot' && req.method === 'GET') {
                const raw = Number(u.searchParams.get('frames'));
                const frames = Math.max(1, Math.min(120, Number.isInteger(raw) && raw > 0 ? raw : 5));
                const r = await this._qfcore.connectFrames(sess.deviceId, frames);
                sess.counters.snapshot++;
                this._touchQfcore(sess);
                // Honest shape: the adapter proves the frame plane and
                // reports counts; it carries no pixel payload.
                return this._json(res, 200, {
                    ok: true, transport: 'qfcore', sessionId: id, deviceId: sess.deviceId,
                    ...r, image: null, note: 'frame summary only; no pixel payload in qfcore adapter',
                });
            }
            if (action === 'clipboard' && req.method === 'GET') {
                const text = await this._qfcore.clipboardGet(sess.deviceId);
                sess.counters.clipboard++;
                this._touchQfcore(sess);
                return this._json(res, 200, {
                    ok: true, transport: 'qfcore', sessionId: id, text,
                    bytes: Buffer.byteLength(text),
                });
            }
            if (!['mouse', 'key', 'text', 'batch', 'clipboard', 'file'].includes(action) || req.method !== 'POST') {
                return this._qfcoreUnsupported(req, res, '/session/' + id + '/' + action);
            }
            if (!this.cfg.controlEnabled) {
                this.audit.append(action + '-refused', { sessionId: id, reason: 'control-disabled', transport: 'qfcore' });
                return this._err(res, 409, 'control-disabled');
            }
            let body;
            try { body = await this._readBody(req, action === 'clipboard' ? 262144 : 65536); }
            catch (e) { return this._err(res, 400, e.message); }
            if (action === 'clipboard') {
                if (typeof body.text !== 'string') return this._err(res, 400, 'bad-clipboard-params');
                const line = await this._qfcore.clipboardSet(sess.deviceId, body.text);
                sess.counters.clipboard++;
                this._touchQfcore(sess);
                this.audit.append('clipboard', { sessionId: id, transport: 'qfcore', bytes: Buffer.byteLength(body.text) });
                return this._json(res, 200, { ok: true, transport: 'qfcore', sessionId: id, result: line, bytes: Buffer.byteLength(body.text) });
            }
            if (action === 'file') {
                const { op, local, remote } = body;
                if ((op !== 'put' && op !== 'get') || typeof local !== 'string' || !local
                    || typeof remote !== 'string' || !remote) {
                    return this._err(res, 501, 'qfcore-route-unsupported', {
                        transport: 'qfcore', route: '/session/' + id + '/file',
                        detail: 'legacy chunk upload is not mapped; use {op:"put"|"get",local,remote}',
                    });
                }
                const r = op === 'put'
                    ? await this._qfcore.filePut(sess.deviceId, local, remote)
                    : await this._qfcore.fileGet(sess.deviceId, remote, local);
                sess.counters.file++;
                this._touchQfcore(sess);
                this.audit.append('file', { sessionId: id, transport: 'qfcore', op });
                return this._json(res, 200, { ok: true, transport: 'qfcore', sessionId: id, op, ...r });
            }
            let events = null;
            if (action === 'mouse') {
                const act = String(body.action || 'click');
                const x = Number(body.x), y = Number(body.y);
                if (act === 'wheel') {
                    const wheel = normalizeWheel(body);
                    if (!wheel.ok) return this._err(res, 400, 'bad-mouse-params', { reason: wheel.code });
                    // qfcore wheel dy uses API steps (deltaY>0 = down),
                    // not the legacy-signed wheel.delta.
                    events = [{ type: 'wheel', dx: 0, dy: wheel.steps }];
                } else if (act === 'move' || act === 'click') {
                    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
                        return this._err(res, 400, 'bad-mouse-params');
                    }
                    events = act === 'move'
                        ? [{ type: 'move', x, y }]
                        : [{ type: 'click', button: String(body.button || 'left'), x, y }];
                } else {
                    return this._err(res, 501, 'qfcore-route-unsupported', {
                        transport: 'qfcore', route: '/session/' + id + '/mouse',
                        detail: 'mouse action ' + act + ' has no qfcore input event (down/up not in contract)',
                    });
                }
            } else if (action === 'key') {
                if (typeof body.key === 'string' && body.key) {
                    events = [{ type: 'key', key: body.key, ...(body.down !== undefined ? { down: body.down === true } : {}) }];
                } else if (typeof body.char === 'string' && body.char) {
                    events = [{ type: 'text', text: body.char }];
                } else {
                    return this._err(res, 501, 'qfcore-route-unsupported', {
                        transport: 'qfcore', route: '/session/' + id + '/key',
                        detail: 'vk/combo key shapes are not mapped to qfcore key names; use {key} or {char}',
                    });
                }
            } else if (action === 'text') {
                if (typeof body.text !== 'string' || !body.text) return this._err(res, 400, 'bad-text-params');
                events = [{ type: 'text', text: body.text }];
            } else if (action === 'batch') {
                if (!Array.isArray(body.events) || body.events.length < 1 || body.events.length > 100) {
                    return this._err(res, 400, 'bad-batch-events', {
                        detail: 'qfcore batch takes {events:[...]} (1..100 qfcore input events)',
                    });
                }
                events = body.events;
            }
            const r = await this._qfcore.input(sess.deviceId, events);
            if (sess.counters[action] !== undefined) sess.counters[action]++;
            this._touchQfcore(sess);
            this.audit.append(action, { sessionId: id, transport: 'qfcore', events: r.events, acked: r.acked });
            return this._json(res, 200, { ok: true, transport: 'qfcore', sessionId: id, ...r });
        } catch (e) {
            this._qfcoreFail(res, e);
        }
    }

    // ---------- routes ----------
    _routeStatus(req, res) {
        const a = this._auth(req);
        if (!a.ok) return this._err(res, a.code, a.error);
        // GAP-B（合同 §十二 12.1）：/status 报告本次计算的健康值。
        if (this.session && this.session.state === 'live') this._unifiedHealthAdapter(this.session);
        this._json(res, 200, {
            ok: true, version: VERSION, uptimeMs: Date.now() - this.startedAt,
            state: this.session ? this.session.state : 'idle',
            sessionId: this.session ? this.session.id : null,
            controlEnabled: !!this.cfg.controlEnabled,
            // G2-10 返修（STATUS-PATCH-SPEC S2）：不设顶层 textEnabled。
            // 文本是否可发只看 capabilities.textAvailable，它跟着 controlEnabled。
            capabilities: this._capabilityStatus(),
            disabled: this._isDisabled(),
            coolingUntil: this.coolingUntil,
            // P3：只加字段，不改现有字段（共享合同 §五）。
            sessionHealth: this.session ? {
                generation: this.session.generation ?? null,
                transportHealth: this.session.transportHealth ?? 'UNKNOWN',
                desktopHealth: this.session.desktopHealth ?? 'UNKNOWN',
                inputAvailable: this.session.inputAvailable ?? false,
            } : null,
            lastClosed: this._lastClosed,
            openingStage: this.session ? (this.session.openingStage || null) : null,
            openTimings: this.session
                ? (this.session._openTimings || (this.session.state === 'opening' ? openingTimings(this.session._timeline, monoMs()) : null))
                : null,
            lastOpenFailure: this._lastOpenFailure,
            queue: this._openQueue.summary(monoMs()),
        });
    }

    async _routeOpen(req, res) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        // MG-09 rework 3 (R3-06): keep the request-scoped plaintext token
        // so the live-grant point can re-verify it. verify() still
        // rejects an unknown, revoked, or expired token and never logs it.
        const presentedToken = extractToken(req);
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const nodeId = body.nodeId;
        const grant = decideOpenGrant(a.rec, { nodeId, now: Date.now() });
        if (!grant.allow) {
            this.audit.append('session-open-refused', { reason: grant.code });
            return this._err(res, grant.status, grant.code);
        }
        // --- synchronous check-and-set BEFORE the first await (single-session) ---
        if (this._isDisabled()) { this.audit.append('session-open-refused', { reason: 'disabled' }); return this._err(res, 503, 'bridge-disabled'); }
        if (this._isCooling()) { this.audit.append('session-open-refused', { reason: 'cooling', coolingUntil: this.coolingUntil }); return this._err(res, 503, 'cooling', { coolingUntil: this.coolingUntil }); }
        if (this.session) {
            const q = nodeId && isValidNodeId(nodeId)
                ? this._openQueue.notice({ tokenId: a.rec.id, nodeId, now: monoMs() }) : null;
            this.audit.append('session-open-refused', { reason: 'session-exists', existing: this.session.id, ...(q && q.queued ? { queuePosition: q.position } : {}) });
            return this._err(res, 409, 'session-exists', {
                sessionId: this.session.id,
                holder: { sessionId: this.session.id, state: this.session.state, generation: this.session.generation ?? null, nodeId: this.session.nodeId ?? null, openedAt: this.session.openedAt ?? null },
                ...(q ? { queue: q, ...(q.queued ? { retryAfterMs: q.retryAfterMs } : {}) } : {}),
            });
        }
        // P3：关闭进行中时新开会话不得取得执行资格（BF-F04）。
        // MG-09 rework 3 (R3-02): the refusal now carries the closing
        // opening's identity and the fence facts, so a caller can tell WHY
        // it must wait (cleanup in flight, isolation unproven yet).
        if (this._closeInFlight) {
            const cs = this._closingSess;
            this.audit.append('session-open-refused', { reason: 'session-closing', sessionId: cs && cs.id, generation: cs && cs.generation, nodeId: cs && cs.nodeId });
            return this._err(res, 409, 'session-closing', {
                sessionId: cs && cs.id, generation: cs && cs.generation, nodeId: cs && cs.nodeId,
                resourceState: 'UNKNOWN', cleanupState: 'in-flight', isolationProof: null,
                reason: 'resource-isolation-unproven',
                recovery: 'wait for the in-flight cleanup to settle, then retry; the bridge refuses conflicting control until the old resource is proven released or fenced',
            });
        }
        // 2026-12-25 default-open policy: the whitelist is an optional user
        // setting, not a default gate. Device ownership is still enforced by
        // decideOpenGrant (token bound to this node) and the token record.
        if (this.cfg.enforceWhitelist === true && !(this.cfg.whitelist || []).includes(nodeId)) {
            this.audit.append('session-open-refused', { reason: 'node-not-whitelisted' });
            return this._err(res, 403, 'node-not-whitelisted');
        }
        // A waiter that was promoted when the previous session closed gets
        // the first retry right. The reservation never bypasses auth,
        // whitelist, recovery fences, owner ACK or the entitlement gates.
        const admission = this._openQueue.admit({ tokenId: a.rec.id, nodeId, now: monoMs() });
        if (admission && !admission.own) {
            const queued = this._openQueue.notice({ tokenId: a.rec.id, nodeId, now: monoMs() });
            this.audit.append('session-open-refused', { reason: 'session-reserved', nodeId, retryAfterMs: admission.retryAfterMs });
            return this._err(res, 409, 'session-reserved', { retryAfterMs: admission.retryAfterMs, reason: 'another waiter holds the release grant', ...(queued ? { queue: queued } : {}) });
        }
        // MG-09 rework 3 (R3-02): fence gate — a settled cleanup that could
        // not prove the old resource released or fenced blocks a new opening
        // for the SAME nodeId (fail-closed). A different nodeId is unaffected.
        // Before refusing on UNKNOWN, re-probe the old transport: it may
        // have died since the fence was set, in which case the fence upgrades
        // to FENCED and this open is allowed through (self-healing, not a
        // weakening — the proof is re-checked, not assumed).
        for (const f of this._resourceFences.values()) {
            if (f.nodeId === nodeId && (f.state === 'UNKNOWN' || f.state === 'CLEANUP_FAILED')) {
                if (f.state === 'UNKNOWN' && f.kvm) {
                    let destroyed = false;
                    try { destroyed = (typeof f.kvm.isTransportDestroyed === 'function') ? !!f.kvm.isTransportDestroyed() : false; } catch (e) { destroyed = false; }
                    if (destroyed) this._upgradeFence(f, 'FENCED', 'reprobe-transport-destroyed-confirmed');
                }
                if (f.state === 'UNKNOWN' || f.state === 'CLEANUP_FAILED') {
                    this.audit.append('session-open-refused', { reason: 'resource-isolation-unproven', sessionId: f.sessionId, generation: f.generation, nodeId: f.nodeId, fenceState: f.state, proof: f.proof });
                    return this._err(res, 409, 'resource-isolation-unproven', {
                        sessionId: f.sessionId, generation: f.generation, nodeId: f.nodeId,
                        resourceKey: f.resourceKey, resourceState: f.state, cleanupState: 'settled', closeOutcome: f.closeOutcome,
                        isolationProof: f.proof, reason: 'resource-isolation-unproven', needsReview: true,
                        recovery: 'the previous opening for this node could not prove its old resource released or fenced; manual review is required (restart the bridge after confirming the old resource is dead), or wait for a late close settlement to upgrade the fence',
                    });
                }
            }
        }
        // Released records carry no remaining upgrade authority. Late callbacks
        // still retain their original session object and cannot affect a new one.
        for (const [key, f] of this._resourceFences) {
            if (f.state === 'RELEASED') this._resourceFences.delete(key);
        }
        if (this._resourceFences.size >= this._resourceFenceLimit) {
            this.audit.append('resource-fence-capacity-refused', { nodeId, retained: this._resourceFences.size });
            return this._err(res, 409, 'resource-fence-capacity-review', { needsReview: true });
        }
        // P3：恢复退避门（裁决 §7.3）。安全拒绝不计入（见 _recordHealthFailure）。
        const gate = this._recoveryGate(nodeId);
        if (gate && this.cfg.enforceRecoveryGate === true) {
            this.audit.append('open-rejected-backoff', { nodeId, retryAfterMs: gate.retryAfterMs, attemptsRemaining: gate.attemptsRemaining, needsReview: gate.needsReview, lastReason: gate.lastReason });
            return this._err(res, 503, 'recovery-backoff', { retryAfterMs: gate.retryAfterMs, attemptsRemaining: gate.attemptsRemaining, lastReason: gate.lastReason, ...(gate.needsReview ? { needsReview: true } : {}) });
        }
        const sessionId = 'sess_' + crypto.randomBytes(8).toString('hex');
        const openStartedMono = monoMs();
        // P3：会话带代次与生命周期字段（共享合同 §三）。generation 为
        // Bridge 级单调序列（自 1 起），与 sessionId 共同构成会话身份。
        const generation = ++this._generationSeq;
        this.session = { id: sessionId, nodeId, tokenId: a.rec.id, state: 'opening', kvm: null, replay: null,
            // MG-09 rework 3 (R3-08): event timeline T01..T14 (bridge-side
            // T01..T11; T08/T12..T14 are test-side). T01 = request arrival.
            _timeline: { T01: openStartedMono },
            openingStage: 'notify-ack',
            // P3 生命周期字段：
            generation, cancelled: false,
            openStartedMono, openedAtMono: openStartedMono, openedAt: Date.now(), lastActivityAt: Date.now(),
            lastEffectiveActivityMono: openStartedMono,
            transportHealth: 'UNKNOWN', desktopHealth: 'UNKNOWN',
            inputAvailable: false, healthStableSinceMono: null,
            lease: null, _closePromise: null, _healthCloseReason: null,
            counters: { mouse: 0, key: 0, text: 0, snapshot: 0, drag: 0, clipboard: 0 },
            clipboardChannel: new ClipboardChannel(), // 补改线3 双向剪贴板状态机（正文不入审计）
            // P3（裁决 §五 Q4）：每会话一个输入发送队列（串行 Promise 链，
            // 非阻塞异步等待，绝不阻塞 Node.js 事件循环）。inputQueueState
            // 记录 pacing 时钟与队列结果；inputQueueJobs 为待处理任务控制
            // 块（供查询/清理）；inputCancelled 由 _closeSession 置位。
            inputQueue: Promise.resolve(), inputQueueJobs: [],
            inputCancelled: false,
            // GAP-A (U-4, ruling §4.3 + contract §1.1/§1.3): inputEpoch is
            // the input-cancellation epoch, NOT the session generation.
            // It starts at 1, is bumped ONLY on input-queue clear, and
            // is never a substitute for `generation` (the session
            // identity). Every in-flight combo / delayed move carries the
            // epoch it started under; a mismatch stops it before any
            // further frame is emitted, so no old-session action can leak
            // into a new session (BF-T23/T24). A new session starts at 1.
            // The old P4 field name `sessionGeneration` is retired here;
            // the KVM-side read-only mirror keeps that name (kvm.js).
            // Close does NOT bump inputEpoch (ruling §4.4 state table:
            // close leaves the epoch unchanged; invalidation comes from
            // cancelled=true + session detach — see _closeSession).
            inputEpoch: 1,
            inputQueueState: { sent: 0, dropped: 0, outcome: 'OK', lastOutcomeAt: null, lastInputAt: 0, lastBatchCompletedAt: 0 } };
        const sess = this.session; // P3：后续逐次重验用本会话引用。
        // A timed-out local API caller cannot consume an eventually opened
        // session. Free the slot instead of letting it block the next try.
        const onOpeningLost = () => {
            if (!res.writableFinished && this.session === sess && sess.state === 'opening') {
                void this._closeSession('open-client-aborted', sess, {countRecovery:false});
            }
        };
        res.once?.('close',onOpeningLost);
        if (res.destroyed) { onOpeningLost(); return; }
        // --- 2026-12-25 default-open: tell the owner (notification is kept
        // for audit/observability) but do not wait for a manual ACK. An
        // operator can restore the old opt-in approval wait with
        // requireOpenAck:true in settings. ---
        const ev = this.outbox.write('session-request', { sessionId, nodeId, openedBy: a.rec.id });
        this.audit.append('session-request-notified', { sessionId, nodeId, eventId: ev.eventId });
        let acked;
        if (this.cfg.requireOpenAck === true) {
            acked = await this.outbox.waitAck(ev.eventId, { timeoutMs: this.cfg.ackTimeoutMs, pollMs: this.cfg.ackPollMs });
        } else {
            // Auto-ACK: a normal user opening their own bound device does not
            // need another person to approve it. The event stays as a notice
            // record and is marked acknowledged by the default-open policy.
            let autoAck = null;
            try { autoAck = this.outbox.ack(ev.eventId, 'auto-open-policy'); } catch (e) {}
            this.audit.append('session-request-auto-acked', { sessionId, nodeId, eventId: ev.eventId, by: 'auto-open-policy', recorded: !!autoAck });
            acked = true;
        }
        // P3：逐次重验——ACK 等待后 sess 仍是当前会话且未被取消。
        if (this.session !== sess || sess.cancelled || sess.state !== 'opening') {
            return this._err(res, 409, 'session-replaced', { sessionId });
        }
        if (!acked) {
            this.audit.append('session-open-refused', { sessionId, nodeId, reason: 'notify-ack-timeout', eventId: ev.eventId });
            // Do not just drop this.session: that skipped the single close
            // accounting/fence path and could leave callers looking at an
            // opening object with no owner. Close through the normal path.
            const failure = { ok: false, code: 'notify-ack-timeout', stage: 'notify-ack', retryable: false, errorCode: 'ACK_TIMEOUT', detail: 'owner ACK was not received within ackTimeoutMs' };
            sess._openFailure = failure;
            this._lastOpenFailure = { ...publicOpenFailure(failure), sessionId, generation, nodeId, at: Date.now() };
            sess._timeline.T05 = monoMs();
            await this._closeSession('notify-ack-timeout', sess, { countRecovery: false });
            return this._err(res, 503, 'notify-ack-required', { eventId: ev.eventId, stage: 'notify-ack', retryable: false, retryAfterMs: 0 });
        }
        // --- connect to the device (control-channel double-check inside) ---
        try {
            // MG-09 接线（裁决 §5.3）：合法 ACK 完成后独立起算连接硬期限
            // T_deadline = T_ACK + openHardTimeoutMs（默认 90s）。ACK 等待
            // 本身（ackTimeoutMs 门）不消耗该预算——旧代码以 openStartedMono
            // 起算，ACK 耗时会错误吃掉连接预算，此处删除该检查。
            const ackCompletedMono = monoMs();
            const connectDeadlineMono = ackCompletedMono + this.cfg.openHardTimeoutMs;
            sess.openingStage = 'connect';
            sess.ackCompletedMono = ackCompletedMono;
            sess.connectDeadlineMono = connectDeadlineMono;
            // MG-09 rework 3 (R3-08): T02 = ACK completed, T03 = the single
            // logical deadline (ACK + openHardTimeoutMs, never re-based).
            sess._timeline.T02 = ackCompletedMono;
            sess._timeline.T03 = connectDeadlineMono;
            // 每 opening 一个 AbortController：期限到点、会话被关闭／撤销／
            // 替换时 abort，kvm.connect 全程消费同一 signal。
            const openCtl = ConnectSession.cancellation(null);
            sess._openController = openCtl;
            // MG-09 rework 2 (REV.2 §3.1/§5.1, dual-layer deadline):
            // Layer 1 (actual abort, unchanged): the timer aborts the
            // signal at the unified absolute deadline; the kvm layer
            // destroys the underlying work. Layer 2 (request settlement):
            // the SAME timer also resolves deadlineP, so the HTTP request
            // is answered 504 independently when the kvm ignores the
            // signal and its connect() never returns (T27b). One timer,
            // one absolute deadline — no second deadline is ever started.
            // A third racer (abortP) settles the wait when the opening is
            // cancelled mid-flight (close/revoke/replace): without it, a
            // hanging connect would park the request even after the
            // session was closed. Promise.race is used ONLY as a wait
            // fallback; it is never the cancellation proof (REV.2 §3.2).
            let deadlineResolve = null;
            const deadlineP = new Promise((resolve) => { deadlineResolve = resolve; });
            const openDeadlineTimer = setTimeout(() => {
                // MG-09 rework 3 (R3-08): T04 = the timer actually fired.
                sess._timeline.T04 = monoMs();
                const e = new Error('OPEN_TIMEOUT: connect did not complete within the unified deadline');
                e.code = 'OPEN_TIMEOUT'; e.name = 'AbortError';
                openCtl.abort(e);
                deadlineResolve('timeout');
            }, Math.max(1, this.cfg.openHardTimeoutMs));
            sess._openDeadlineTimer = openDeadlineTimer;
            let abortResolve = null;
            const abortP = new Promise((resolve) => { abortResolve = resolve; });
            // MG-09 rework 3 (R3-08): T06 = the AbortSignal actually fired.
            const onOpenAborted = () => { sess._timeline.T06 = monoMs(); abortResolve('aborted'); };
            openCtl.signal.addEventListener('abort', onOpenAborted, { once: true });
            const creds = mcSession.loadServiceCreds(this.cfg.secretStorePath);
            const replay = new SessionReplay(this.cfg.replayDir, sessionId, { maxBytes: this.cfg.replayMaxBytesPerSession, retentionDays: this.cfg.replayRetentionDays });
            const headerHash = replay.writeMeta({ sessionId, nodeId, openedBy: a.rec.id, credFingerprint: creds.fingerprint });
            const kvm = this.kvmFactory({
                nodeid: nodeId, creds, unicodeLE: !!this.cfg.unicodeLE,
                // GAP-A: epoch provider for delayed-move capture (contract
                // §1.4 capture-value rule). The KVM forwards it to the
                // InputChannel so each move records its creation-time
                // inputEpoch; the beforeFlush gate (installed after
                // connect, below) checks that captured value.
                getInputEpoch: () => sess.inputEpoch,
                // P3：onTile/onEvent 代次守卫——旧回调不得写入新会话。
                // GAP-A (contract §1.4): also refuse cancelled sessions —
                // a tile/event arriving after close must never be recorded.
                onTile: (t) => { if (this.session && this.session.id === sessionId && this.session.generation === generation && !this.session.cancelled && this.session.replay && t.changed && t.x === 0 && t.y === 0) this.session.replay.recordFrame(t.hash, t.jpeg.length); },
                onEvent: (e) => { if (this.session && this.session.id === sessionId && this.session.generation === generation && !this.session.cancelled && this.session.replay) this.session.replay.recordAction('kvm-event', { ev: e.ev }); },
                onAgentText: (text) => {
                    if (!this.session || this.session.id !== sessionId || this.session.generation !== generation || this.session.cancelled) return;
                    this.noteHostReceipt(text);
                },
            });
            this.session.kvm = kvm;
            this.session.replay = replay;
            this.session.headerHash = headerHash;
            // GAP-A (U-1, ruling §6.1 + contract §1.5): bind the KVM to
            // this session's generation NOW — after kvmFactory, BEFORE
            // connect() (contract §1.5: "kvmFactory 创建 kvm 后、connect
            // 前调用一次 kvm.setSessionGeneration(sess.generation)").
            // The binding value comes from sess.generation ONLY. A missing
            // method, a bind rejection, or a mismatch means the interface
            // contract is not established: fail closed, never grant live
            // qualification (ruling §6.3 — no typeof-guard silent
            // downgrade). Binding after connect would leave the KVM
            // unbound during the whole connection window and would fail
            // UG-T01 ("KVM 连接前成功绑定当前会话代次").
            try {
                if (typeof kvm.setSessionGeneration !== 'function') throw new Error('kvm.setSessionGeneration missing');
                kvm.setSessionGeneration(sess.generation);
            } catch (e) {
                this.audit.append('session-open-failed', { sessionId, nodeId, reason: 'generation-bind-failed', detail: String(e && e.message || e).slice(0, 200) });
                await this._closeSession('generation-bind-failed', sess);
                return this._err(res, 502, 'generation-bind-failed', { detail: String(e && e.message || e).slice(0, 200) });
            }
            if (kvm.sessionGeneration !== generation) {
                this.audit.append('session-open-failed', { sessionId, nodeId, reason: 'generation-bind-failed', detail: 'bound=' + String(kvm.sessionGeneration) + ' want=' + String(generation) });
                await this._closeSession('generation-bind-failed', sess);
                return this._err(res, 502, 'generation-bind-failed', { detail: 'bound generation mismatch' });
            }
            // GAP-A (UG-F02, ruling §17.2 + contract §8.2): the old code
            // registered beforeFlush here, guarded by `if (kvm.input)` —
            // but kvm.input is null until connect() creates the
            // InputChannel (kvm.js L647/L692), so the registration NEVER
            // ran and the hook was never installed. That block is deleted,
            // not moved: the gate is now installed on the real
            // InputChannel AFTER connect succeeds and BEFORE the session
            // gains live qualification (contract §8.2 option (b)), with
            // installation verified (see below). Moves cannot be queued
            // before live — every input route requires state 'live' — so
            // no move can flush ungated in between. The gate itself is
            // defined below; it checks the move's captured inputEpoch
            // (contract §1.4 capture-value rule), not just liveness.
            // MG-09 接线（裁决 §5.1–§5.4，路线 B）：bridge 为本次 opening
            // 创建的 AbortController + ACK 后统一绝对期限直接传入原
            // kvm.connect()，取消信号贯穿 HTTP 认证、WS 建立、Relay 配对
            // 及首帧等待全链。禁止 Promise.race 竞速：外层返回超时不再是
            // 取消证明——期限到点由 openDeadlineTimer abort signal，kvm 层
            // 真正 destroy 底层请求／通道并回收资源；settleInitialFrame
            // 同样只消费期限内剩余预算（min(15000, 剩余)），且完成后复核
            // 仍在期限内。连接完成时再验代次——旧回调不得写入新会话。
            let connectError = null;
            try {
                // Layer 2 wait fallback (REV.2 §3.2, approved forms):
                // actual abort + the same absolute deadline's Promise.race.
                // The connect promise is consumed by the attached handlers
                // even if the deadline/abort wins the race: a late success
                // is discarded (the opening is already settled) and a late
                // rejection is consumed (no unhandled rejection). Late
                // results are bound to THIS opening only — they never
                // touch sess or a later session (REV.2 §5.2/§6.4).
                const connectOutcome = await Promise.race([
                    kvm.connect({ signal: openCtl.signal, deadlineMonoMs: connectDeadlineMono, timeoutMs: 30000 })
                        // MG-09 rework 3 (R3-08): stamp every connect
                        // settlement's arrival time; a settlement that lands
                        // after the terminal decision (T05) is a LATE result
                        // and is audited as such — it must never touch the
                        // settled session or a later one.
                        .then(() => { this._noteLateConnectResult(sess, 'connected'); return 'connected'; },
                            (err) => { this._noteLateConnectResult(sess, 'error'); connectError = err; return 'error'; }),
                    deadlineP.then(() => 'timeout'),
                    abortP.then(() => 'aborted'),
                ]);
                if (connectOutcome === 'timeout') {
                    const e = new Error('OPEN_TIMEOUT: connect did not complete within the unified deadline');
                    e.code = 'OPEN_TIMEOUT'; e.name = 'AbortError';
                    throw e;
                }
                if (connectOutcome === 'aborted') {
                    const e = new Error('CONNECT_ABORTED: session closed during open');
                    e.name = 'AbortError'; e.code = 'CONNECT_ABORTED';
                    throw e;
                }
                if (connectOutcome === 'error') throw connectError;
                sess._timeline.T15 = monoMs();
                sess.openingStage = 'first-frame';
                const remainingAfterConnect = connectDeadlineMono - monoMs();
                if (remainingAfterConnect <= 0) {
                    const e = new Error('OPEN_TIMEOUT: connect did not complete within the unified deadline');
                    e.code = 'OPEN_TIMEOUT'; e.name = 'AbortError';
                    throw e;
                }
                // E01 (REV.2 supplement, P0): the first-frame wait also
                // races the SAME absolute deadline and receives the
                // signal, so a cancelled opening aborts promptly instead
                // of waiting out its internal timeout.
                // A typed API caller can start input once the authenticated
                // tunnel has paired and provided actual dimensions. No frame
                // is fabricated. The regular grant and generation checks
                // below still run. Existing clients can wait for the picture.
                const deferPicture = body.deferFirstFrame === true && this.cfg.strictInputHealth !== true &&
                    kvm.paired === true && kvm.input && kvm.ctrl && kvm.relay &&
                    !kvm.ctrlClosed && !kvm.closed && !kvm.ctrl.closed && !kvm.relay.closed &&
                    kvm.screenW > 0 && kvm.screenH > 0;
                const frameOutcome = deferPicture ? 'pending' : await Promise.race([
                    kvm.settleInitialFrame({ signal: openCtl.signal, timeoutMs: Math.min(15000, remainingAfterConnect), initialQuietMs: 0, settleQuietMs: 50, acceptInitialKeyframe: this.cfg.strictInputHealth !== true })
                        // MG-09 rework 3 (R3-08): same late-result stamping
                        // for the first-frame wait.
                        .then(() => { this._noteLateFrameResult(sess, 'settled'); return 'settled'; },
                            (err) => { this._noteLateFrameResult(sess, 'error'); connectError = err; return 'error'; }),
                    deadlineP.then(() => 'timeout'),
                    abortP.then(() => 'aborted'),
                ]);
                if (frameOutcome === 'timeout') {
                    const e = new Error('OPEN_TIMEOUT: connect did not complete within the unified deadline');
                    e.code = 'OPEN_TIMEOUT'; e.name = 'AbortError';
                    throw e;
                }
                if (frameOutcome === 'aborted') {
                    const e = new Error('CONNECT_ABORTED: session closed during open');
                    e.name = 'AbortError'; e.code = 'CONNECT_ABORTED';
                    throw e;
                }
                if (frameOutcome === 'error') throw connectError;
                if (monoMs() > connectDeadlineMono) {
                    const e = new Error('OPEN_TIMEOUT: connect did not complete within the unified deadline');
                    e.code = 'OPEN_TIMEOUT'; e.name = 'AbortError';
                    throw e;
                }
                if (!deferPicture) sess._timeline.T16 = monoMs();
                else sess.deferredPicture = true;
                sess.openingStage = 'ready';
            } catch (e) { connectError = e; }
            finally {
                clearTimeout(openDeadlineTimer);
                sess._openDeadlineTimer = null;
                openCtl.signal.removeEventListener('abort', onOpenAborted);
            }
            // 逐次重验：连接完成时 sess 仍是当前会话且未被取消。
            if (this.session !== sess || sess.cancelled || sess.state !== 'opening') {
                if (!sess._closePromise) {
                    try { const p = kvm.close(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) { /* isolation remains unproven */ }
                }
                // F06: a tick at the existing absolute deadline is a timeout,
                // not a legitimate replacement. Other replacement stays 409.
                if (sess._openTerminalReason === 'open-timeout') {
                    sess._timeline.T05 = sess._timeline.T05 ?? monoMs();
                    sess._timeline.T07 = monoMs(); this._snapshotTimeline(sess);
                    return this._err(res, 504, 'open-timeout', { reason: 'open-timeout' });
                }
                return this._err(res, 409, 'session-replaced', { sessionId });
            }
            if (connectError) {
                // X2-R7 §3.2 (wiring R07): a stage wait whose budget was
                // capped by this same unified deadline (pair wait,
                // authcookie/nodes, login/WS, initial-frame wait with
                // timeoutMs=min(15000, remaining)) can settle a
                // fraction of a millisecond before the deadline timer
                // fires and surface as a bare stage timeout
                // (RELAY_TIMEOUT / NO_FRESH_FRAME / ...). If the
                // deadline has in fact been reached, that settlement
                // is the open timeout (504), not a 502 connect
                // failure; a stage timeout with deadline budget
                // remaining keeps its 502 classification.
                const deadlineStageTimeout = monoMs() >= connectDeadlineMono
                    && (connectError.code === 'NO_FRESH_FRAME' || connectError.code === 'STEP_TIMEOUT'
                        || /^(RELAY_TIMEOUT|CONTROL_FAIL|HTTP_TIMEOUT|WS_CONNECT_TIMEOUT):/.test(String(connectError.message || '')));
                if (connectError.code === 'OPEN_TIMEOUT' || connectError.name === 'AbortError' || deadlineStageTimeout) {
                    const timeoutFailure = { ok: false, code: 'open-timeout', stage: sess.openingStage || 'connect', retryable: true, errorCode: connectError.code || null, detail: String(connectError.message || '').slice(0, 200) };
                    sess._openFailure = timeoutFailure;
                    this._lastOpenFailure = { ...publicOpenFailure(timeoutFailure), sessionId, generation, nodeId, at: Date.now() };
                    this.audit.append('session-open-failed', { sessionId, nodeId, reason: 'open-timeout', openMs: monoMs() - ackCompletedMono });
                    // MG-09 rework 3 (R3-01 + R3-08): the HTTP 504 is
                    // settled HERE, independently of the cleanup. The old
                    // code awaited _closeSession first, so a hanging
                    // close() held the 504 for ~5000ms past the deadline
                    // (REV.2: 6359/6390ms). T05 = the terminal decision is
                    // fixed; the cleanup is fired detached and keeps running
                    // in the background (its fence + audit land when it
                    // settles). _closeSession stays the single accounting
                    // point — nothing is recorded twice here.
                    sess._timeline.T05 = monoMs();
                    const closeP = this._closeSession('open-timeout', sess);
                    if (closeP && typeof closeP.catch === 'function') closeP.catch(() => {});
                    // T07 = HTTP submitted. The timeline snapshot is taken
                    // now so tests can read T01..T07 as soon as the 504
                    // arrives (before the cleanup settles).
                    sess._timeline.T07 = monoMs();
                    this._snapshotTimeline(sess);
                    return this._err(res, 504, 'open-timeout', {
                        reason: 'open-timeout', stage: timeoutFailure.stage, retryable: true,
                        retryAfterMs: (this.cfg.recoveryBackoffMs && this.cfg.recoveryBackoffMs[0]) || 3000,
                    });
                }
                throw connectError;
            }
            // GAP-A (UG-F02, ruling §17.2 + contract §8.2 option (b)):
            // install the delayed-move gate on the REAL InputChannel now
            // that it exists, and VERIFY the installation before the
            // session gains live qualification (UG-T07). The gate checks
            // the move's creation-time inputEpoch (passed by
            // InputChannel.flush) against the CURRENT epoch — a stale
            // epoch fails with 'input-epoch-mismatch' and the move is
            // discarded, never sent into a dead/cancelled session. The
            // gate consumes the same admission conclusion as
            // _inputGateCheck; it invents no private criteria.
            if (!kvm.input || typeof kvm.input !== 'object') {
                this.audit.append('session-open-failed', { sessionId, nodeId, reason: 'input-channel-missing' });
                await this._closeSession('input-channel-missing', sess);
                return this._err(res, 502, 'input-channel-missing', { detail: 'no input channel after connect' });
            }
            kvm.input.beforeFlush = (capturedEpoch) => {
                if (this.session !== sess) return { ok: false, reason: 'session-replaced' };
                // GAP-D（联合复核收敛）：钩子不再自带一套窄判据，直接消费
                // 统一九项门 _inputGateCheck（合同 §4.5；GAP-C §八要求钩子
                // 消费同一准入结论），并把 move 的捕获 inputEpoch 作为
                // 第 2 项比对值传入（GAP-A §1.4 捕获值铁律）。旧私有原因码
                // input-cancelled／session-not-live／transport-closed 随
                // GAP-C 的 11 码合同一并退役。
                return this._inputGateCheck(sess, capturedEpoch, kvm);
            };
            if (typeof kvm.input.beforeFlush !== 'function') {
                this.audit.append('session-open-failed', { sessionId, nodeId, reason: 'before-flush-not-installed' });
                await this._closeSession('before-flush-not-installed', sess);
                return this._err(res, 502, 'before-flush-not-installed', { detail: 'delayed-move gate not installed' });
            }
            this.audit.append('before-flush-installed', { sessionId, generation, inputEpoch: sess.inputEpoch });
            const snap = kvm.snapshot(this.cfg.strictInputHealth === true ? {} : { quietMs: 0 });
            // GAP-A (UG-T02, contract §1.4): the snapshot must carry the
            // bound generation. A missing or mismatched generation is
            // discarded — never treated as the current frame.
            if (snap.sessionGeneration == null || snap.sessionGeneration !== generation) {
                this.audit.append('session-open-failed', { sessionId, nodeId, reason: 'snapshot-generation-mismatch', snapshotGeneration: snap.sessionGeneration ?? null });
                await this._closeSession('snapshot-generation-mismatch', sess);
                return this._err(res, 502, 'snapshot-generation-mismatch', { snapshotGeneration: snap.sessionGeneration ?? null });
            }
            // MG-09 rework 3 (R3-06): re-verify the authorizing token at the
            // live-grant point. A token revoked while the opening was in
            // flight must not grant control, even if the late connect then
            // succeeds. The check reuses the request-scoped plaintext token
            // captured at auth time and the real TokenStore.verify (no
            // tokens.js change). A revoked grant closes the session, issues
            // NO observe token, and is NOT counted as a health failure
            // ('authorization-revoked' is not in HEALTH_FAILURE_REASONS).
            const liveGrant = presentedToken && this._verifyGrant(req,presentedToken);
            if (!liveGrant || liveGrant.id !== a.rec.id || !decideOpenGrant(liveGrant, { nodeId }).allow) {
                this.audit.append('session-open-failed', { sessionId, nodeId, reason: 'authorization-revoked', tokenId: a.rec.id });
                await this._closeSession('authorization-revoked', sess);
                return this._err(res, 403, 'authorization-revoked', { sessionId, tokenId: a.rec.id });
            }
            this._liveGrantHashes.set(sess, liveGrant.plaintextHash);
            res.removeListener?.('close',onOpeningLost);
            this.session.state = 'live';
            this.session.openingStage = 'live';
            this.session._timeline.T17 = monoMs();
            this.session._openTimings = openingTimings(this.session._timeline, monoMs());
            this._lastOpenFailure = null;
            this._openQueue.served({ tokenId: a.rec.id, nodeId });
            this._snapshotTimeline(this.session);
            // P3：live 起点健康信号初始 UNKNOWN（须 P1/P2 信号确认后才可
            // 报告正常）；inputAvailable 只在健康验证后置 true。
            // GAP-B（合同 §十二 12.1）：会话首次打开成功前跑一次唯一适配层，
            // 以便开会话响应报告本次计算的健康值（本构建仍为 UNKNOWN/UNKNOWN/false）。
            sess.inputAvailable = false;
            sess.openedAtMono = monoMs();
            sess.lastEffectiveActivityMono = sess.openedAtMono;
            this._unifiedHealthAdapter(sess);
            this.session.lastActivityAt = Date.now();
            if (sess.deferredPicture && !snap.frameComplete) {
                this._requestSharedRefresh(sess,'open-first-frame').catch(()=>{});
            }
            // Issue a view-only observe token bound to this session.
            const obs = TokenStore.generate('view', { idPrefix: 'obs' });
            obs.record.sessionId = sessionId;
            this.tokens.add(obs.record);
            this.session.observeTokenId = obs.record.id;
            this.audit.append('session-opened', { sessionId, nodeId, generation, screenW: kvm.screenW, screenH: kvm.screenH, frameComplete: snap.frameComplete, screenState: kvm.screenState() });
            return this._json(res, 200, {
                ok: true, sessionId, observeToken: obs.plaintext,
                generation, transportHealth: sess.transportHealth, desktopHealth: sess.desktopHealth, inputAvailable: sess.inputAvailable,
                screen: { width: kvm.screenW, height: kvm.screenH },
                screenState: kvm.screenState(), frameComplete: snap.frameComplete,
                openTimings: sess._openTimings,
                deadlines: this._sessionDeadlines(sess),
            });
        } catch (e) {
            const failure = sess._openFailure || classifyOpenFailure(e, sess.openingStage || 'connect');
            sess._openFailure = failure;
            this._lastOpenFailure = { ...publicOpenFailure(failure), sessionId, generation, nodeId, at: Date.now() };
            this.audit.append('session-open-failed', {
                sessionId, nodeId, reason: failure.code, stage: failure.stage,
                errorCode: failure.errorCode, retryable: failure.retryable === true,
                detail: failure.detail,
            });
            // P3：仅当 kvm 已创建（即已进入连接阶段）才计入恢复退避；
            // 凭据／回放创建失败不是传输健康失败，不计入。
            // 记账走 _closeSession（单一记账点），此处不得另行再记。
            await this._closeSession('open-failed', sess, { countRecovery: !!sess.kvm });
            const gate = this._recoveryGate(nodeId);
            return this._err(res, 502, 'kvm-connect-failed', {
                detail: String(e.message || e).slice(0, 200),
                reason: failure.code, stage: failure.stage, retryable: failure.retryable === true,
                retryAfterMs: gate ? gate.retryAfterMs : (failure.retryable ? ((this.cfg.recoveryBackoffMs && this.cfg.recoveryBackoffMs[0]) || 0) : 0),
                ...(gate && gate.needsReview ? { needsReview: true } : {}),
            });
        }
    }

    _grantActive(sess) {
        // Sessions created via _routeOpen always carry this private record.
        // Legacy adapters that supply their own sessions retain strict mode.
        if (!this._liveGrantHashes.has(sess)) return true;
        const grant = this._findGrant(sess.tokenId);
        return !!grant && grant.plaintextHash === this._liveGrantHashes.get(sess) &&
            decideOpenGrant(grant, { nodeId: sess.nodeId }).allow;
    }

    _liveControlTransport(sess, kvm, health) {
        if (this.cfg.strictInputHealth === true || this.session !== sess || sess.kvm !== kvm ||
            !this._liveGrantHashes.has(sess) || !this._grantActive(sess) ||
            !kvm || kvm.closed || kvm.ctrlClosed || kvm.paired !== true ||
            kvm.sessionGeneration !== sess.generation || !kvm.relay || !kvm.ctrl) return false;
        try {
            const h = health || kvm.healthSnapshot();
            if (!h || h.closeReason || h.ctrlConnected !== true || h.relayConnected !== true ||
                (h.rttDeathEnabled && h.rttMisses >= 3)) return false;
            return [kvm.ctrl, kvm.relay].every(ws => !ws.closed &&
                (!ws.socket || (!ws.socket.destroyed && ws.socket.writable !== false)));
        } catch { return false; }
    }

    _allowsDesktopInput(sess, kvm, screen, writable) {
        // An explicit unlocked response from this host is independent of
        // arrival of its first JPEG. Never override a locked or missing
        // host input permission, or a known non-desktop state.
        if (!kvm || kvm.inputLocked !== false) return false;
        return screen === 'desktop' || (screen === 'unknown' && !kvm.fullFrame &&
            sess.deferredPicture === true && writable && kvm.screenW > 0 && kvm.screenH > 0);
    }

    _sessionDeadlines(sess) {
        const now = monoMs();
        const absoluteRemainingMs = Math.max(0, this.cfg.maxSessionMs - (now - sess.openedAtMono));
        const idleRemainingMs = Math.max(0, this.cfg.idleTimeoutMs - (now - sess.lastEffectiveActivityMono));
        const leaseRemainingMs = sess.lease ? Math.max(0, sess.lease.expiresAtMono - now) : null;
        return { absoluteRemainingMs, idleRemainingMs, leaseRemainingMs };
    }

    _wasStopped(id, tokenId) {
        const stop = this._manualStops.get(id);
        return !!stop && stop.tokenId === tokenId && monoMs() - stop.at < 5 * 60000;
    }

    _getSession(id) {
        if (!this.session || this.session.id !== id) return null;
        return this.session;
    }
    // P3 (BRIDGE-IDLE-FREEZE，裁决 §九–§十)：空闲回收只计「有效活动」。
    // 续命种类（共享合同 §三 3.4）：
    //   'effective-input'（默认）——鼠标／单键／批量输入的成功发送
    //     （P4 的 _enqueueInput 成功路径调用；本函数默认 kind 即此值，
    //     P4 区现有裸 _touch(sess) 调用无需改动）；
    //   'fresh-snapshot'——P2 证明可信新鲜的画面；
    //   'lease-renewal'——租约创建／续期。
    // 其余调用（截图请求本身、MJPEG 流、状态查询等）一律不续命；
    // 新鲜度未知（P2 未并入）时不续命（严格口径，见报告）。
    // lastActivityAt（墙钟）仍每次更新，供 /status 回显；期限判定
    // 只看 lastEffectiveActivityMono（单调时钟）。
    _touch(sess, kind = 'effective-input') {
        sess.lastActivityAt = Date.now();
        if (kind === 'effective-input' || kind === 'fresh-snapshot' || kind === 'lease-renewal') {
            sess.lastEffectiveActivityMono = monoMs();
        }
    }

    _routeSessionStatus(req, res, id) {
        const a = this._auth(req);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        const kvm = sess.kvm;
        // GAP-B（合同 §十二 12.1）：会话状态查询时重算健康值。
        if (sess.state === 'live') this._unifiedHealthAdapter(sess);
        this._json(res, 200, {
            ok: true, sessionId: id, state: sess.state, nodeId: sess.nodeId,
            openedAt: sess.openedAt, lastActivityAt: sess.lastActivityAt,
            counters: sess.counters,
            // P3：只加字段，不改现有字段（共享合同 §五）。
            generation: sess.generation ?? null,
            transportHealth: sess.transportHealth ?? 'UNKNOWN',
            desktopHealth: sess.desktopHealth ?? 'UNKNOWN',
            inputAvailable: sess.inputAvailable ?? false,
            deadlines: sess.state === 'live' ? this._sessionDeadlines(sess) : null,
            openingStage: sess.openingStage ?? null,
            openTimings: sess._openTimings || (sess.state === 'opening' ? openingTimings(sess._timeline, monoMs()) : null),
            lastOpenFailure: this._lastOpenFailure,
            lease: sess.lease ? { reason: sess.lease.reason, taskId: sess.lease.taskId, expiresAt: sess.lease.expiresAt, expiresInMs: Math.max(0, sess.lease.expiresAtMono - monoMs()) } : null,
            screen: kvm ? { width: kvm.screenW, height: kvm.screenH } : null,
            screenState: kvm ? kvm.screenState() : 'unknown',
            inputLocked: kvm ? kvm.inputLocked : null,
            frameComplete: kvm ? kvm.snapshot(this.cfg.strictInputHealth === true ? {} : { quietMs: 0 }).frameComplete : false,
            controlEnabled: !!this.cfg.controlEnabled,
            // G2-10 返修（STATUS-PATCH-SPEC S3）：与 /status 共用同一个
            // _capabilityStatus() 对象，不得只在全局 /status 加。
            capabilities: this._capabilityStatus(),
        });
    }

    // P3（裁决 §十／共享合同 §六）：任务等待租约。
    // 创建与续期共用同一 POST：无租约时创建，有租约时续期（延长到期）。
    // 校验：原因须在 LEASE_REASONS 封闭枚举内（草案，待父线核对）；
    // taskId 须匹配 ^[A-Za-z0-9._-]+$（1–128 字符）；时长默认
    // leaseRenewIntervalMs，封顶 leaseMaxMs 且不超绝对剩余时间；
    // 隧道已死（BF-T12）时拒绝续期。租约到期由 _tick 回收。
    async _routeLeaseCreate(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess && this._wasStopped(id, a.rec.id)) return this._err(res, 410, 'USER_DISCONNECT');
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        // GAP-B（合同 §八 8.4）：先解析请求体并校验（保 400 校验口径），再跑
        // 健康门；解析后重验会话身份／健康／取消状态（§8.4）。
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const reason = body.reason;
        if (!reason || !LEASE_REASONS.has(reason)) return this._err(res, 400, 'bad-lease-reason', { allowed: [...LEASE_REASONS] });
        const taskId = body.taskId;
        if (!taskId || typeof taskId !== 'string' || taskId.length > 128 || !/^[A-Za-z0-9._-]+$/.test(taskId)) return this._err(res, 400, 'bad-lease-taskId');
        let durationMs = body.durationMs == null ? this.cfg.leaseRenewIntervalMs : Number(body.durationMs);
        if (!Number.isFinite(durationMs) || durationMs <= 0) return this._err(res, 400, 'bad-lease-durationMs');
        // 请求体解析后重验：会话仍为当前 live 会话且未取消。
        if (this.session !== sess || sess.cancelled || sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (!this._grantActive(sess)) return this._err(res, 403, 'authorization-revoked');
        const left = this._sessionDeadlines(sess);
        if (!left.idleRemainingMs || left.leaseRemainingMs === 0) return this._err(res, 409, 'session-ending');
        // A static screen or unsupported RTT echo does not prevent an
        // authenticated owner from renewing a still-live connection.
        const health = this._unifiedHealthAdapter(sess);
        if (health.closeRequired) this._actOnHealthClose(sess, health);
        if (health.closeRequired || (!this._liveControlTransport(sess, sess.kvm) &&
            (health.transportHealth !== 'HEALTHY' || health.desktopHealth !== 'HEALTHY'))) {
            return this._err(res, 503, 'lease-health-unqualified', { transportHealth: health.transportHealth, desktopHealth: health.desktopHealth });
        }
        durationMs = Math.min(durationMs, this.cfg.leaseMaxMs);
        const absoluteRemainingMs = this.cfg.maxSessionMs - (monoMs() - sess.openedAtMono);
        if (absoluteRemainingMs <= 0) return this._err(res, 409, 'session-ending', { reason: 'max-duration-reached' });
        durationMs = Math.min(durationMs, absoluteRemainingMs);
        const nowMono = monoMs();
        const isRenewal = !!sess.lease;
        sess.lease = { reason, taskId, createdAtMono: isRenewal ? sess.lease.createdAtMono : nowMono, renewedAtMono: nowMono, expiresAtMono: nowMono + durationMs, durationMs };
        sess.lease.expiresAt = Date.now() + durationMs;
        this._touch(sess, 'lease-renewal');
        this.audit.append(isRenewal ? 'lease-renewed' : 'lease-created', { sessionId: id, generation: sess.generation, reason, taskId, durationMs, expiresAt: sess.lease.expiresAt });
        return this._json(res, 200, { ok: true, sessionId: id, lease: { reason, taskId, durationMs, expiresAt: sess.lease.expiresAt, expiresInMs: durationMs }, renewed: isRenewal });
    }

    _routeLeaseGet(req, res, id) {
        const a = this._auth(req);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        return this._json(res, 200, { ok: true, sessionId: id, lease: sess.lease ? { reason: sess.lease.reason, taskId: sess.lease.taskId, expiresAt: sess.lease.expiresAt, expiresInMs: Math.max(0, sess.lease.expiresAtMono - monoMs()) } : null });
    }

    async _routeSnapshot(req, res, id, u) {
        const a = this._auth(req, ['assistant', 'view']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        // H27/QF-21：view 令牌缺 sessionId 即拒绝（不再短路放行）。
        // 正常签发恒有 sessionId（_routeOpen 签发 observe 令牌时绑定）；
        // 缺失只发生在手工写令牌文件漏写 sessionId 时——此时一律 403，
        // 不得看任意会话快照（_routeObserveStream 同口径：无 sessionId 即 401）。
        if (a.rec.role === 'view' && (!a.rec.sessionId || a.rec.sessionId !== id)) {
            this.audit.append('snapshot-refused', { sessionId: id, tokenId: a.rec.id, reason: a.rec.sessionId ? 'observe-token-bound-elsewhere' : 'observe-token-no-session' });
            return this._err(res, 403, 'observe-token-bound-elsewhere');
        }
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        // P3：截图前消费健康信号（裁决 §十二／共享合同 §四）。
        // GAP-B：唯一适配层（合同 V2 §三）。transport DEAD/CLOSED → 503
        // transport-dead；desktop DEAD → 503 desktop-degraded；信号缺失
        // （UNKNOWN）时不据此拒绝（适配层已按 UNKNOWN 处理）。
        const snapHealth = this._unifiedHealthAdapter(sess);
        if (snapHealth.closeRequired) this._actOnHealthClose(sess, snapHealth);
        if (sess.transportHealth === 'DEAD' || sess.transportHealth === 'CLOSED') {
            return this._err(res, 503, 'transport-dead', { transportHealth: sess.transportHealth });
        }
        if (sess.desktopHealth === 'DEAD') {
            return this._err(res, 503, 'desktop-degraded', { desktopHealth: sess.desktopHealth });
        }
        const maxw = u.searchParams.get('maxw') ? parseInt(u.searchParams.get('maxw'), 10) : null;
        const q = u.searchParams.get('q') ? parseInt(u.searchParams.get('q'), 10) : null;
        if ((maxw != null && (isNaN(maxw) || maxw < 480 || maxw > 2560)) || (q != null && (isNaN(q) || q < 30 || q > 90))) {
            return this._err(res, 400, 'bad-snapshot-params');
        }
        // Global concurrency 1 + per-session rate limit (2/s).
        // Fast path (latency fix 2026-11-09): when a complete frame is
        // already in hand, return it WITHOUT a full refresh + 2 s settle.
        // The old path forced every snapshot through kvm.refresh(), so
        // every snapshot cost >= 2 s even when nothing had changed.
        // Force a refresh with ?refresh=1; ask for a 304 with ?hash=<sha256>.
        const forceRefresh = u.searchParams.get('refresh') === '1';
        const wantHash = u.searchParams.get('hash') || null;
        // Do not let callers enqueue an unbounded line behind a slow refresh.
        // Two in flight (one running + one queued) is enough for the single
        // caller contract; everyone else gets an immediate retry hint.
        if (this._snapshotPending >= 2) {
            return this._err(res, 429, 'snapshot-busy', { retryAfterMs: 500, pending: this._snapshotPending });
        }
        this._snapshotPending++;
        const run = this.snapshotChain.then(async () => {
            if (this.session !== sess || sess.state !== 'live') return { replaced: true };
            const kvm = sess.kvm;
            if (!kvm) throw new Error('no-kvm');
            let snap = kvm.snapshot(this.cfg.strictInputHealth === true ? {} : { quietMs: 0 });
            const early = ordinarySnapshotDecision(snap, kvm);
            if (early.action === 'refuse') return { stripRefused: early };
            const now = Date.now();
            const minGap = Math.floor(1000 / (this.cfg.snapshotRatePerSec || 2));
            const wait = this.lastSnapshotAt + minGap - now;
            if (wait > 0) await sleep(wait);
            this.lastSnapshotAt = Date.now();
            // P3：代次守卫——等待期间会话被替代／关闭时丢弃本次截图。
            if (this.session !== sess || sess.state !== 'live') return { replaced: true };
            snap = kvm.snapshot(this.cfg.strictInputHealth === true ? {} : { quietMs: 0 });
            const again = ordinarySnapshotDecision(snap, kvm);
            if (again.action === 'refuse') return { stripRefused: again };
            let refreshed = false;
            let refreshBackoffMs = null;
            if (forceRefresh || !snap.jpeg || !snap.frameComplete) {
                const rr = await this._requestSharedRefresh(sess, 'snapshot-missing-or-forced');
                if (this.session !== sess || sess.state !== 'live') return { replaced: true };
                if (rr.ok) { snap = kvm.snapshot(this.cfg.strictInputHealth === true ? {} : { quietMs: 0 }); refreshed = true; }
                else if (rr.backoff) { refreshBackoffMs = rr.retryAfterMs; }
                else return { refreshFailed: true, cause: rr.cause };
            } else if (snap.stale === true) {
                // UG-F03（合同 §七 7.2）：stale 完整帧触发真实共享刷新。
                const rr = await this._requestSharedRefresh(sess, 'snapshot-stale');
                if (this.session !== sess || sess.state !== 'live') return { replaced: true };
                if (rr.ok) { snap = kvm.snapshot(this.cfg.strictInputHealth === true ? {} : { quietMs: 0 }); refreshed = true; }
                else if (rr.backoff) { refreshBackoffMs = rr.retryAfterMs; }
                else return { refreshFailed: true, cause: rr.cause };
            }
            const post = ordinarySnapshotDecision(snap, kvm);
            if (post.action === 'refuse') return { stripRefused: post };
            // GAP-A (UG-T02, contract §1.4): a snapshot whose generation
            // is missing or does not match this session is discarded —
            // never served as the current frame (UG-T25's snapshot leg).
            if (snap.sessionGeneration == null || snap.sessionGeneration !== sess.generation) {
                this.audit.append('snapshot-generation-mismatch', { sessionId: id, snapshotGeneration: snap.sessionGeneration ?? null });
                return { generationMismatch: true };
            }
            // P3：截图新鲜度判定（共享合同 §四；字段由 P2 提供）。
            // stale → 拒绝返回该帧（503 desktop-degraded，由路由后段处理），
            // 不续命、不计数；fresh → _touch(sess, 'fresh-snapshot') 续命；
            // 未知（P2 未并入）→ 不续命（严格口径）。
            const freshness = this._snapshotFreshness(snap);
            if (freshness.stale === true) {
                this.audit.append('snapshot-stale', { sessionId: id, frameComplete: snap.frameComplete, refreshed });
                return { stale: true, freshness, refreshBackoffMs };
            }
            if (freshness.fresh === true) this._touch(sess, 'fresh-snapshot');
            sess.counters.snapshot++;
            this.audit.append('snapshot', { sessionId: id, ...snapshotDetail(snap.jpeg), frameComplete: snap.frameComplete, refreshed, frameFresh: freshness.fresh });
            if (sess.replay && snap.jpeg) sess.replay.recordFrame(snap.hash, snap.jpeg.length);
            const resp = snapshotResponse(snap, { maxw, q });
            resp.refreshed = refreshed;
            resp.freshness = freshness;
            return resp;
        });
        const counted = run.finally(() => { this._snapshotPending = Math.max(0, this._snapshotPending - 1); });
        this.snapshotChain = counted.catch(() => {});
        let resp;
        try { resp = await counted; } catch (e) { return this._err(res, 502, 'snapshot-failed', { detail: e.message.slice(0, 120) }); }
        // P3：等待期间会话被替代／关闭（见上代次守卫）。
        if (resp.stripRefused) {
            const early = resp.stripRefused;
            return this._err(res, 409, early.code, {
                encodedWidth: early.encodedWidth,
                encodedHeight: early.encodedHeight,
                impersonatesFull: false,
                waited: false,
            });
        }
        // GAP-A (UG-T02): snapshot generation mismatch — the frame does
        // not belong to this session; refuse it instead of serving it.
        if (resp.generationMismatch === true) return this._err(res, 409, 'generation-mismatch', { sessionId: id });
        // GAP-B：刷新失败按归因处理（§7.3）：未发送／传输未知／超时均 502，
        // 附失败码；第二次有效失败已由调度器结算时关闭会话（§10.5）。
        if (resp.refreshFailed === true) return this._err(res, 502, 'snapshot-failed', { detail: 'refresh-failed: ' + resp.cause });
        // P3：过时帧不得冒充完整画面返回（E5 修复的消费侧）。
        if (resp.stale === true) return this._err(res, 503, 'desktop-degraded', { reason: 'stale-frame', ...(resp.refreshBackoffMs != null ? { retryAfterMs: resp.refreshBackoffMs } : {}) });
        if (resp.status === 'dimension-mismatch') {
            this.audit.append('snapshot-dimension-mismatch', { sessionId: id, encodedWidth: resp.headers['X-Bridge-Frame-Encoded-Width'], encodedHeight: resp.headers['X-Bridge-Frame-Encoded-Height'], screenWidth: resp.headers['X-Bridge-Frame-Width'], screenHeight: resp.headers['X-Bridge-Frame-Height'] });
            return this._err(res, 503, 'snapshot-dimension-mismatch', { refreshed: resp.refreshed === true });
        }
        if (!resp.jpeg) return this._err(res, 503, 'no-frame-yet');
        resp.headers['X-Bridge-Refresh'] = resp.refreshed ? 'refreshed' : 'cached';
        // P3：新鲜度回显（供调用方与 staging 核对）。
        resp.headers['X-Bridge-Frame-Fresh'] = resp.freshness && resp.freshness.fresh === true ? 'fresh' : (resp.freshness && resp.freshness.stale === true ? 'stale' : 'unknown');
        // P3：304 仅在 P2 证明可信新鲜（fresh===true）且 hash 相符时才返
        // （共享合同 §四；未知新鲜度时 hash 相同也不得 304）。
        if (wantHash && resp.freshness && resp.freshness.fresh === true && resp.headers['X-Bridge-Frame-Sha256'] === wantHash) {
            res.writeHead(304, resp.headers);
            res.end();
            return;
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': resp.jpeg.length, ...resp.headers });
        res.end(resp.jpeg);
    }

    async _routeMouse(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (!this.cfg.controlEnabled) {
            // MISC-3-R1：控制门拒绝记 mouse-refused（拒绝态），不得记成成功执行。
            this.audit.append('mouse-refused', { sessionId: id, reason: 'control-disabled' });
            return this._err(res, 409, 'control-disabled', { reason: 'P5 gate: 0d has not passed' });
        }
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const xIn = Number(body.x), yIn = Number(body.y);
        const action = String(body.action || 'click');
        const button = String(body.button || 'left');
        let wheel = null;
        if (action === 'wheel') {
            wheel = normalizeWheel(body);
            if (!wheel.ok) {
                this.audit.append('mouse-refused', { sessionId: id, reason: wheel.code, action });
                return this._err(res, 400, 'bad-mouse-params', { reason: wheel.code });
            }
        }
        let x = xIn, y = yIn;
        if (body && (body.space || body.display)) {
            const mapped = mapPointer({
                x: xIn, y: yIn, space: body.space, clientW: Number(body.clientW), clientH: Number(body.clientH),
                screenW: sess.kvm && sess.kvm.screenW, screenH: sess.kvm && sess.kvm.screenH, display: body.display,
            });
            if (!mapped.ok) {
                this.audit.append('mouse-refused', { sessionId: id, reason: mapped.code, action });
                return this._err(res, 400, 'bad-mouse-params');
            }
            x = mapped.x; y = mapped.y;
        }
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || !['click', 'move', 'down', 'up', 'wheel'].includes(action)) {
            // MISC-3-R1：参数拒绝记 mouse-refused（拒绝态），不产生任何鼠标事件。
            this.audit.append('mouse-refused', { sessionId: id, reason: 'bad-mouse-params', action });
            return this._err(res, 400, 'bad-mouse-params');
        }
        const kvm = sess.kvm;
        if (!kvm || !kvm.input) return this._err(res, 502, 'no-input-channel');
        // GAP-C (UG-T17/UG-T24 / 合同 §4.5)：入队前先过九项输入门。门禁失败
        // 是 REFUSED（零帧发出），不入队、不发帧，记 mouse-refused 行。
        const gate0 = this._inputGateCheck(sess, sess.inputEpoch, kvm);
        if (!gate0.ok) {
            this.audit.append('mouse-refused', { sessionId: id, reason: gate0.reason });
            return this._err(res, 409, gate0.reason, { outcome: 'REFUSED', outcomeDetail: gate0.reason });
        }
        // MISC-1-R1（裁决 Q2）：鼠标也走同一会话独占输入队列，与 /key、
        // /batch 按序串行执行。一个 combo 的 dwell 等待期间，鼠标动作
        // 不得插入其中；反之鼠标动作执行期间 combo 也不得插入。
        // v2 的 _routeMouse 是直发（绕过队列），本版改为入队执行。
        const step = action === 'wheel'
            ? { kind: 'wheel', x, y, delta: wheel.delta, counter: 'mouse' }
            : { kind: action, x, y, button, counter: 'mouse' };
        const result = await this._enqueueInput(sess, [step], kvm);
        if (result.outcome === 'CANCELLED') {
            // P4: report the actually-emitted count (a cancelled combo may
            // have pressed modifiers already — see comboCleanup), never a
            // blanket zero.
            return this._err(res, 409, 'input-cancelled', { emitted: result.emitted, outcome: 'CANCELLED', outcomeDetail: result.outcomeDetail, ...(result.comboCleanup ? { comboCleanup: result.comboCleanup } : {}) });
        }
        if (result.outcome === 'UNKNOWN_OUTCOME') {
            // 发送失败且无法确认是否到达目标：记效果未知，不重发。
            return this._err(res, 502, 'input-unknown-outcome', { emitted: result.emitted, outcome: 'UNKNOWN_OUTCOME', outcomeDetail: result.outcomeDetail, ...(result.comboCleanup ? { comboCleanup: result.comboCleanup } : {}) });
        }
        // P4 (TASK-P4 §五): the change-observation window starts AFTER
        // the action is sent, so the window is associated with the actual
        // send time — a change that happened while the batch was queued
        // (user action, animation) must not be attributed to this input.
        // `changed` still means only "the screen changed", never "this
        // input caused it".
        const changed = await observeChange(kvm, body);
        const after = kvm.snapshot();
        this._touch(sess);
        sess.counters.mouse++;
        const zone = zoneOf(x, y, kvm.screenW, kvm.screenH);
        this.audit.append('mouse', { sessionId: id, ...mouseDetail(zone, action), changed: !!changed });
        if (sess.replay) sess.replay.recordAction('mouse', { action, zone, changed: !!changed });
        // GAP-C (UG-F05 / 合同 §6.3)：`changed` 只表示“屏幕变了”，绝不等于
        // “本次输入生效”。无独立效果证明时，结局恒为 SENT_UNCONFIRMED；
        // EFFECT_VERIFIED 须按合同证明义务另行出示证据（本轮无此证据，
        // 故三路由均不再由此分支产生 EFFECT_VERIFIED）。`changed` 保留
        // 为观测字段，随响应返回。
        const outcome = INPUT_OUTCOMES.SENT_UNCONFIRMED;
        this._json(res, 200, { ok: true, outcome, changed: !!changed, frameComplete: after.frameComplete, at: changed ? { x: changed.x, y: changed.y } : null, sendStats: result.sendStats || null });
    }


    // 补改线3：远端原生拖拽。复用 /mouse 同款鉴权/控制门/输入门/串行队列，
    // 计划由 session-channels.buildDragPlan 生成（move→down→插值move→up）。
    async _routeDrag(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (!this.cfg.controlEnabled) {
            this.audit.append('drag-refused', { sessionId: id, reason: 'control-disabled' });
            return this._err(res, 409, 'control-disabled', { reason: 'P5 gate: 0d has not passed' });
        }
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const built = buildDragPlan(body);
        if (!built.ok) {
            this.audit.append('drag-refused', { sessionId: id, reason: built.code });
            return this._err(res, 400, 'bad-drag-params', { reason: built.code });
        }
        const kvm = sess.kvm;
        if (!kvm || !kvm.input) return this._err(res, 502, 'no-input-channel');
        const gate0 = this._inputGateCheck(sess, sess.inputEpoch, kvm);
        if (!gate0.ok) {
            this.audit.append('drag-refused', { sessionId: id, reason: gate0.reason });
            return this._err(res, 409, gate0.reason, { outcome: 'REFUSED', outcomeDetail: gate0.reason });
        }
        const result = await this._enqueueInput(sess, built.plan, kvm);
        if (result.outcome === 'CANCELLED') return this._err(res, 409, 'input-cancelled', { emitted: result.emitted, outcome: 'CANCELLED', outcomeDetail: result.outcomeDetail });
        if (result.outcome === 'UNKNOWN_OUTCOME') return this._err(res, 502, 'input-unknown-outcome', { emitted: result.emitted, outcome: 'UNKNOWN_OUTCOME', outcomeDetail: result.outcomeDetail });
        const changed = await observeChange(kvm, body);
        this._touch(sess);
        sess.counters.drag = (sess.counters.drag || 0) + 1;
        this.audit.append('drag', { sessionId: id, button: built.button, steps: built.steps, changed: !!changed });
        if (sess.replay) sess.replay.recordAction('drag', { button: built.button, steps: built.steps, changed: !!changed });
        this._json(res, 200, { ok: true, outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, changed: !!changed, steps: built.steps, emitted: result.emitted, sendStats: result.sendStats || null });
    }

    // 补改线3：双向纯文本剪贴板。POST=本端推送（origin local/remote 均经
    // 状态机去重/回声抑制）；GET=读当前同步状态。被控端 agent 若提供
    // setClipboard/getClipboard 则调用之，否则如实回 agentApply=NOT_RUN，
    // 绝不假报已应用到远端桌面。审计只记 bytes/sha256/origin，无正文。
    async _routeClipboard(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (!sess.clipboardChannel) sess.clipboardChannel = new ClipboardChannel();
        const ch = sess.clipboardChannel;
        if (req.method === 'GET') {
            const kvm = sess.kvm;
            if (kvm && typeof kvm.getClipboard === 'function') {
                try {
                    const remoteText = await kvm.getClipboard();
                    if (typeof remoteText === 'string') ch.remotePushed({ type: 'clipboard', text: remoteText });
                } catch (e) { return this._err(res, 502, 'clipboard-read-failed', { detail: String(e && e.message || e).slice(0, 120) }); }
            }
            const view = publicClipboardView(ch);
            view.agentChannel = (sess.kvm && typeof sess.kvm.getClipboard === 'function') ? 'agent' : 'NOT_RUN';
            return this._json(res, 200, view);
        }
        if (!this.cfg.controlEnabled) {
            this.audit.append('clipboard-refused', { sessionId: id, reason: 'control-disabled' });
            return this._err(res, 409, 'control-disabled', { reason: 'P5 gate: 0d has not passed' });
        }
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const origin = body && body.origin === 'remote' ? 'remote' : 'local';
        const out = origin === 'remote'
            ? ch.remotePushed({ type: 'clipboard', text: body && body.text, sha256: body && body.sha256 })
            : ch.localChanged(body && body.text);
        if (!out.ok) {
            this.audit.append('clipboard-refused', { sessionId: id, reason: out.code });
            return this._err(res, 400, 'bad-clipboard-params', { reason: out.code });
        }
        let agentApply = 'NOT_RUN';
        const kvm = sess.kvm;
        if (origin === 'local' && out.push && kvm && typeof kvm.setClipboard === 'function') {
            try { await kvm.setClipboard(out.push.text); agentApply = 'agent-accepted'; }
            catch (e) { return this._err(res, 502, 'clipboard-apply-failed', { detail: String(e && e.message || e).slice(0, 120) }); }
        }
        this._touch(sess);
        sess.counters.clipboard = (sess.counters.clipboard || 0) + 1;
        const meta = ch.meta();
        this.audit.append('clipboard', { sessionId: id, origin, bytes: meta.bytes || 0, sha256: meta.sha256 || null, version: meta.version, agentApply });
        this._json(res, 200, { ok: true, clipboard: meta, agentApply,
            push: out.push ? { version: out.push.version, bytes: out.push.bytes, sha256: out.push.sha256 } : null,
            apply: out.apply ? { version: out.apply.version, bytes: out.apply.bytes, sha256: out.apply.sha256 } : null,
            reason: out.reason || null });
    }

    // 补改线3：音频能力协商（协议层）。无共同格式/对端未声明 → NOT_RUN，
    // 不假报音频可用；真机采集/播放回归登记 NOT_RUN。
    async _routeAudioNegotiate(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const remote = (sess.kvm && sess.kvm.audioCapabilities) || (body && body.remote) || null;
        const out = negotiateAudio(body && body.local, remote);
        this.audit.append('audio-negotiate', { sessionId: id, ok: !!out.ok, codec: out.format ? out.format.codec : null });
        if (!out.ok) return this._json(res, 200, { ok: false, code: out.code, state: 'NOT_RUN', reason: out.reason });
        this._json(res, 200, { ok: true, format: out.format, capturePlayback: 'NOT_RUN' });
    }

    async _routeKey(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (!this.cfg.controlEnabled) {
            // MISC-3-R1：控制门拒绝记 key-refused（拒绝态），不得记成成功执行。
            this.audit.append('key-refused', { sessionId: id, reason: 'control-disabled' });
            return this._err(res, 409, 'control-disabled', { reason: 'P5 gate: 0d has not passed' });
        }
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const kvm = sess.kvm;
        if (!kvm || !kvm.input) return this._err(res, 502, 'no-input-channel');
        // GAP-C (UG-T17/UG-T24 / 合同 §4.5)：入队前先过九项输入门。门禁失败
        // 是 REFUSED（零帧发出），不入队、不发帧，记 key-refused 行。
        const gate0 = this._inputGateCheck(sess, sess.inputEpoch, kvm);
        if (!gate0.ok) {
            this.audit.append('key-refused', { sessionId: id, reason: gate0.reason });
            return this._err(res, 409, gate0.reason, { outcome: 'REFUSED', outcomeDetail: gate0.reason });
        }
        const kind = String(body.kind || 'tap');
        // P3（裁决 §三 Q2、§七 Q6）：先全量校验再入队；非法参数一律
        // 400 bad-key-params，不得返回 200，不得产生任何键盘事件。
        // tap/combo/unicode 共用校验函数（与 _validateBatchAction 同款）。
        let step = null;
        if (kind === 'tap' && isValidTapVk(body.vk)) {
            step = { kind, vk: body.vk, extended: !!body.extended, counter: 'key' };
        } else if (kind === 'combo' && isApprovedCombo(body.modifiers, body.vk)) {
            step = { kind, modifiers: [...body.modifiers], vk: body.vk, counter: 'key' };
        } else if (kind === 'unicode' && isSingleUnicodeScalar(body.char)) {
            step = { kind, char: body.char, counter: 'key' };
        } else {
            // MISC-3-R1：校验拒绝记 key-refused（拒绝态），与“已发出”
            // 的 key 审计行严格区分。只记整数型 modifiers/vk（非敏感），
            // 绝不记 unicode 字符、URL、密码或剪贴板正文。
            // OPEN-4：combo 拒绝改写专用的 combo-refused 行（唯一结局行），
            // 不再写 key-refused。reason 区分结构非法与配对未批准；
            // modifiers 记规范化后数组；只记整数型 modifiers/vk。
            if (kind === 'combo') {
                const comboReason = !isValidCombo(body.modifiers, body.vk) ? 'combo-malformed' : 'combo-not-approved';
                const refused = { sessionId: id, entry: 'key', keyName: 'combo', reason: comboReason, comboPolicy: COMBO_POLICY_VERSION, tokenId: a.rec.id };
                const norm = normalizeModifiers(body.modifiers);
                if (norm) refused.modifiers = norm;
                else if (Array.isArray(body.modifiers) && body.modifiers.every((v) => Number.isInteger(v))) refused.modifiers = [...body.modifiers];
                if (Number.isInteger(body.vk)) refused.vk = body.vk;
                this.audit.append('combo-refused', refused);
                return this._err(res, 400, 'bad-key-params');
            }
            const refused = { sessionId: id, reason: 'bad-key-params', kind };
            if (kind === 'tap' && Number.isInteger(body.vk)) {
                refused.vk = body.vk;
            }
            this.audit.append('key-refused', refused);
            return this._err(res, 400, 'bad-key-params');
        }
        // P3（裁决 §五 Q4）：单键也走会话串行输入队列，与 /batch 按
        // 会话顺序串行处理，文字、Enter、组合键不得交错。
        const result = await this._enqueueInput(sess, [step], kvm);
        if (result.outcome === 'CANCELLED') {
            return this._err(res, 409, 'input-cancelled', { emitted: result.emitted, outcome: 'CANCELLED', outcomeDetail: result.outcomeDetail, ...(result.comboCleanup ? { comboCleanup: result.comboCleanup } : {}) });
        }
        if (result.outcome === 'UNKNOWN_OUTCOME') {
            // 裁决 §五 Q4：无法确认是否已执行时标记 UNKNOWN_OUTCOME，
            // 禁止自动重试整批；此处只报告，不重发。
            return this._err(res, 502, 'input-unknown-outcome', { emitted: result.emitted, outcome: 'UNKNOWN_OUTCOME', outcomeDetail: result.outcomeDetail, ...(result.comboCleanup ? { comboCleanup: result.comboCleanup } : {}) });
        }
        // P4 (TASK-P4 §五): the change-observation window starts AFTER
        // the action is sent (see _routeMouse).
        const changed = await observeChange(kvm, body);
        const after = kvm.snapshot();
        this._touch(sess);
        sess.counters.key++;
        const printable = kind === 'unicode';
        // MISC-3（R1 核对保留）：combo 记修饰键与主键，还原是哪个组合
        // （旧记录只记 'combo'，审计无法区分 Win+R 与 Alt+F4）。
        // OPEN-4：combo 成功行追加 comboPolicy，modifiers 记规范化后数组。
        this.audit.append('key', { sessionId: id, ...keyDetail(kind === 'tap' ? ('vk:' + body.vk) : kind, { printable }), ...(kind === 'combo' ? { modifiers: normalizeModifiers(body.modifiers), vk: body.vk, comboPolicy: COMBO_POLICY_VERSION } : {}) });
        if (sess.replay) sess.replay.recordAction('key', { kind, changed: !!changed });
        // GAP-C (UG-F05 / 合同 §6.3)：见 _routeMouse——`changed` 不产生
        // EFFECT_VERIFIED；无独立效果证明时恒为 SENT_UNCONFIRMED。
        const outcome = INPUT_OUTCOMES.SENT_UNCONFIRMED;
        this._json(res, 200, { ok: true, outcome, changed: !!changed, frameComplete: after.frameComplete, sendStats: result.sendStats || null });
    }

    // Batch input (latency fix 2026-11-09): one bridge call executes a
    // whole list of actions server-side and returns once. Before this,
    // typing N characters cost N separate assistant->bridge round trips
    // (each ~2 s over a fresh SSH exec, plus up to 3 s change-wait) — a
    // 5-char string could take 12-25 s. A batch costs one round trip.
    // Guards are identical to the single routes: assistant role, session
    // ownership, controlEnabled 409 (P5 gate — still locked until 0d
    // passes), live session, not disabled. Actions are validated up
    // front: a bad action rejects the whole batch before anything is
    // emitted. One bounded change-wait at the end (waitMs, default 0,
    // clamp 0..2000); `changed` means "changed within that wait".
    async _routeBatch(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (!this.cfg.controlEnabled) {
            // MISC-3-R1：控制门拒绝记 batch-refused（拒绝态），不得记成成功执行。
            this.audit.append('batch-refused', { sessionId: id, reason: 'control-disabled' });
            return this._err(res, 409, 'control-disabled', { reason: 'P5 gate: 0d has not passed' });
        }
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const kvm = sess.kvm;
        if (!kvm || !kvm.input) return this._err(res, 502, 'no-input-channel');
        const actions = body.actions;
        if (!Array.isArray(actions) || actions.length < 1 || actions.length > 100) {
            this.audit.append('batch-refused', { sessionId: id, reason: 'bad-batch-actions' });
            return this._err(res, 400, 'bad-batch-actions', { detail: 'actions must be an array of 1..100 items' });
        }
        // Validate everything first: a bad item rejects the batch before
        // any input is emitted. (This "no partial execution" holds ONLY
        // for pre-validation rejection. Execution itself CAN be partial —
        // a combo may press some keys then fail, a batch may be cancelled
        // after a prefix — see TASK-P4 §三 and _enqueueInput stepResults.)
        const plan = [];
        for (let i = 0; i < actions.length; i++) {
            const p = this._validateBatchAction(actions[i]);
            if (!p) {
                // MISC-3-R1：坏项拒绝记 batch-refused（拒绝态）。combo 坏项
                // 只记整数型 modifiers/vk；unicode 坏项不记字符内容。
                // OPEN-4：combo 坏项改写专用的 combo-refused 行（唯一结局行），
                // 不再写 batch-refused。reason 区分结构非法与配对未批准。
                const act = actions[i];
                if (act && typeof act === 'object' && act.kind === 'combo') {
                    const comboReason = !isValidCombo(act.modifiers, act.vk) ? 'combo-malformed' : 'combo-not-approved';
                    const refused = { sessionId: id, entry: 'batch', index: i, keyName: 'combo', reason: comboReason, comboPolicy: COMBO_POLICY_VERSION, tokenId: a.rec.id };
                    const norm = normalizeModifiers(act.modifiers);
                    if (norm) refused.modifiers = norm;
                    else if (Array.isArray(act.modifiers) && act.modifiers.every((v) => Number.isInteger(v))) refused.modifiers = [...act.modifiers];
                    if (Number.isInteger(act.vk)) refused.vk = act.vk;
                    this.audit.append('combo-refused', refused);
                    return this._err(res, 400, 'bad-batch-action', { index: i });
                }
                const refused = { sessionId: id, reason: 'bad-batch-action', index: i };
                if (act && typeof act === 'object') {
                    if (typeof act.kind === 'string') refused.kind = act.kind;
                    if (act.kind === 'tap' && Number.isInteger(act.vk)) {
                        refused.vk = act.vk;
                    }
                }
                this.audit.append('batch-refused', refused);
                return this._err(res, 400, 'bad-batch-action', { index: i });
            }
            plan.push(p);
        }
        // P3（裁决 §五 Q4）：文本类 batch 最多 40 个动作。选“整批 400
        // 拒绝”而不自动拆批：自动拆批会无提示改变调用方可见的批次语义、
        // 掩盖发端分批错误；拒绝是 fail-closed，且与既有“先全量校验、
        // 坏项整批拒发”口径一致。含任一 unicode 动作的 batch 即为文本类。
        const isTextBatch = plan.some((p) => p.kind === 'unicode');
        if (isTextBatch && plan.length > P3_TEXT_BATCH_MAX_ACTIONS) {
            this.audit.append('batch-refused', { sessionId: id, reason: 'text-batch-too-large', actions: plan.length });
            return this._err(res, 400, 'bad-batch-actions', { detail: 'text batch must be 1..40 actions' });
        }
        // OPEN-2（Line D §2.4）：batch 内 tap 拆分检测。只读扫描 plan；
        // 检出即整批 400 split-combo-detected，零动作发出，并写一条
        // combo-refused 行。跨请求拆分与被非 tap 动作隔开的 tap 对不在
        // 本检测范围内（见设计 §2.4 边界）。
        const split = this.findSplitCombo(plan);
        if (split) {
            this.audit.append('combo-refused', { sessionId: id, entry: 'batch', index: split.index, keyName: 'combo', modifiers: split.modifiers, vk: split.vk, reason: 'split-combo-detected', comboPolicy: COMBO_POLICY_VERSION, tokenId: a.rec.id });
            return this._err(res, 400, 'split-combo-detected', { index: split.index, detail: split.detail });
        }
        // GAP-C (UG-T17/UG-T24 / 合同 §4.5)：入队前先过九项输入门。门禁失败
        // 是 REFUSED（零帧发出），不入队、不发帧，记 batch-refused 行。
        const gate0 = this._inputGateCheck(sess, sess.inputEpoch, kvm);
        if (!gate0.ok) {
            this.audit.append('batch-refused', { sessionId: id, reason: gate0.reason });
            return this._err(res, 409, gate0.reason, { outcome: 'REFUSED', outcomeDetail: gate0.reason });
        }
        // P3（裁决 §五 Q4）：经串行输入队列按 20ms/200ms pacing 发出，
        // 不再同步连续发出；文字、Enter、组合键不得交错。
        const result = await this._enqueueInput(sess, plan, kvm);
        if (result.outcome === 'CANCELLED') {
            // 会话中途撤销/权限撤销/目标断开：剩余动作已停止，不自动重放。
            // 已发前缀仍要记审计与计数（诚实账，按 stepResults 逐项），
            // 再回 409。已发送部分不得登记成零发送。
            this._recordEmittedActions(sess, id, plan, result.emitted, false, result.stepResults);
            return this._err(res, 409, 'input-cancelled', { emitted: result.emitted, actions: plan.length, outcome: 'CANCELLED', outcomeDetail: result.outcomeDetail, steps: result.steps || null, ...(result.comboCleanup ? { comboCleanup: result.comboCleanup } : {}) });
        }
        if (result.outcome === 'UNKNOWN_OUTCOME') {
            // 裁决 §五 Q4：部分已发但无法确认时标记 UNKNOWN_OUTCOME，
            // 禁止自动重试整批；只报告已发下限，不重发。
            this._recordEmittedActions(sess, id, plan, result.emitted, false, result.stepResults);
            return this._err(res, 502, 'input-unknown-outcome', { emitted: result.emitted, actions: plan.length, outcome: 'UNKNOWN_OUTCOME', outcomeDetail: result.outcomeDetail, steps: result.steps || null, ...(result.comboCleanup ? { comboCleanup: result.comboCleanup } : {}) });
        }
        // P4 (TASK-P4 §五): the change-observation window starts AFTER
        // the batch is sent (see _routeMouse) — a change that happened
        // while the batch was queued must not be attributed to this input.
        const changed = await observeChange(kvm, body);
        const after = kvm.snapshot();
        this._touch(sess);
        const { mouseN, keyN } = this._recordEmittedActions(sess, id, plan, result.emitted, !!changed, result.stepResults);
        // GAP-C (UG-F05 / 合同 §6.3)：见 _routeMouse——`changed` 不产生
        // EFFECT_VERIFIED；无独立效果证明时恒为 SENT_UNCONFIRMED。
        const outcome = INPUT_OUTCOMES.SENT_UNCONFIRMED;
        this.audit.append('batch', { sessionId: id, actions: plan.length, mouse: mouseN, key: keyN, changed: !!changed, outcome, steps: result.steps || null });
        this._json(res, 200, { ok: true, outcome, changed: !!changed, frameComplete: after.frameComplete, frameHash: after.hash, actions: plan.length, mouse: mouseN, key: keyN, emitted: result.emitted, steps: result.steps || null, sendStats: result.sendStats || null });
    }

    // OPEN-2（Line D §2.4）：batch 内 tap 拆分检测（只读扫描，不改 plan）。
    // 把 plan 按连续 tap 切段；任一长度 ≥2 的 tap 连续段内，若存在修饰键
    // tap（vk ∈ {16,17,18,91,92}）且该修饰键 tap 之后同一段内还有另一个
    // tap，即判定为拆分。返回 { index, modifiers, vk, detail }，未检出
    // 返回 null。index 为拆分序列（段内第一个修饰键 tap）在 plan 中的
    // 起始下标；modifiers 为该段内第一个修饰键 tap 起至段内第一个非修饰
    // 键 tap 止的全部修饰键 tap（去重后规范化排序）；vk 为该非修饰键 tap
    // 的 vk，段内全是修饰键 tap 时为 null（detail 注明 no-main-key）。
    findSplitCombo(plan) {
        const MOD_TAPS = new Set([16, 17, 18, 91, 92]);
        let i = 0;
        while (i < plan.length) {
            if (plan[i].kind !== 'tap') { i++; continue; }
            const segStart = i;
            while (i < plan.length && plan[i].kind === 'tap') i++;
            const seg = plan.slice(segStart, i); // tap 连续段
            if (seg.length < 2) continue;
            const firstMod = seg.findIndex((p) => MOD_TAPS.has(p.vk));
            if (firstMod === -1 || firstMod === seg.length - 1) continue;
            const mods = [];
            let mainVk = null;
            let endJ = seg.length;
            for (let j = firstMod; j < seg.length; j++) {
                if (MOD_TAPS.has(seg[j].vk)) { mods.push(seg[j].vk); }
                else { mainVk = seg[j].vk; endJ = j + 1; break; }
            }
            const uniqMods = [...new Set(mods)];
            const modifiers = normalizeModifiers(uniqMods)
                || uniqMods.sort((a, b) => MODIFIER_ORDER[a] - MODIFIER_ORDER[b]);
            const tapSeq = seg.slice(firstMod, endJ).map((p) => p.vk).join(',');
            const detail = mainVk === null
                ? 'split-combo-detected: modifier-only tap run [' + tapSeq + '] (no-main-key)'
                : 'split-combo-detected: taps [' + tapSeq + '] form a split combo';
            return { index: segStart + firstMod, modifiers, vk: mainVk, detail };
        }
        return null;
    }

    // Validate one batch action into an executable plan step, or null.
    // Mirrors the parameter checks of _routeMouse/_routeKey exactly.
    _validateBatchAction(act) {
        if (!act || typeof act !== 'object') return null;
        const kind = String(act.kind || '');
        if (kind === 'wheel') {
            const x = Number(act.x), y = Number(act.y);
            const wheel = normalizeWheel(act);
            if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || !wheel.ok) return null;
            return { kind: 'wheel', x, y, delta: wheel.delta, counter: 'mouse' };
        }
        if (kind === 'move' || kind === 'down' || kind === 'up' || kind === 'click') {
            const x = Number(act.x), y = Number(act.y);
            const button = String(act.button || 'left');
            if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || (button !== 'left' && button !== 'right')) return null;
            return { kind, x, y, button, counter: 'mouse' };
        }
        if (kind === 'tap') {
            // P3（裁决 §三 Q2）：主键限定为合法整数虚拟键码（1–255）。
            if (!isValidTapVk(act.vk)) return null;
            return { kind, vk: act.vk, extended: !!act.extended, counter: 'key' };
        }
        if (kind === 'combo') {
            // P3（裁决 §三 Q2）：与 /key 共用的 combo 校验——修饰键须为
            // VALID_MODIFIERS 内 1–4 个无重复整数，主键须在白名单内。
            // OPEN-1：改调 isApprovedCombo（精确 14 项配对门）。
            if (!isApprovedCombo(act.modifiers, act.vk)) return null;
            return { kind, modifiers: [...act.modifiers], vk: act.vk, counter: 'key' };
        }
        if (kind === 'unicode') {
            // P3（裁决 §七 Q6）：恰好一个 Unicode 标量值；孤立代理项
            // 与多标量字符串一律拒绝。编码成帧是 kvm.js 的事（P4 线）。
            if (!isSingleUnicodeScalar(act.char)) return null;
            return { kind, char: act.char, counter: 'key' };
        }
        return null;
    }

    // GAP-D（联合复核收敛）：本函数以 GAP-C 的九项门（合同 §4.5）为体，
    // 以 GAP-A 的 U-4 收敛（裁决 §4.3）正名：身份＝sess.generation、
    // 纪元＝sess.inputEpoch、KVM 镜像正式生效。GAP-B 的健康归约经
    // sess.transportHealth／desktopHealth 注入第 5／6 项。
    // GAP-C (合同 §4.5；裁决 §14.1、U-5)：唯一的共同检查入口。九项检查按合同
    // 顺序执行，全部 REQUIRED；最终实际发送必须消费同一个准入结论。
    // 失败原因取合同写死的 11 个原因码。旧 'session-not-live'／'input-cancelled'／
    // 'transport-closed' 三码就此退役（合同原因码表无此三码）；取消/关闭类
    // 统一报 'session-closing'。
    //  1 session_identity：会话对象为当前会话、sessionId 非空、generation 为
    //    正整数、未撤销（cancelled/inputCancelled 均为 false）。对象或 id
    //    不符 → 'session-replaced'；generation 本身非法 → 'generation-mismatch'；
    //    已撤销/已取消 → 'session-closing'（合同 11 码无 'cancelled' 码；
    //    已撤销会话即关闭中会话）。
    //  2 input_epoch：任务捕获的 inputEpoch 等于会话当前 inputEpoch
    //    （捕获值铁律，裁决 §5.1）。GAP-D 收敛（U-4 正式合同，裁决 §4.3）：
    //    会话身份用 sess.generation、输入纪元用 sess.inputEpoch，两者
    //    不再兼任；本项比 epoch 与 sess.inputEpoch，不等 →
    //    'input-epoch-mismatch'。KVM 只读镜像（kvm.sessionGeneration）
    //    由 GAP-A 在 connect 前绑定，GAP-D 起正式生效：非 null 且与
    //    sess.generation 不符 → 'generation-mismatch'。
    //  3 authorization：controlEnabled 有效、桥未禁用、未冷却、会话仍有
    //    owner token。Token 与所有权比对在路由入口已做（路由职责），
    //    本门只验会话层授权状态是否仍有效。
    //  4 session_deadline：与 _tick 同款三条件（绝对上限 openedAtMono、
    //    租约到期、空闲 lastEffectiveActivityMono），一律单调时钟。
    //    期限字段缺失无法验证 → 拒绝（fail-closed）。租约与空闲的
    //    关系（U-6）与 _tick 现行逻辑一致：有效租约不豁免空闲回收；
    //    该关系待 GAP-D/U-6 定夺，本门不自造豁免。
    //  5 transport_health：sess.transportHealth === 'HEALTHY'（按 §3.2
    //    归约结果消费；GAP-B 生产者负责刷新，U-3 缺口未补前本门恒拒，
    //    见报告）；另加 kvm.closed/relay.closed 直接证据（任一为真即拒，
    //    与 _tick 的 relay-closed 处理一致）。UNKNOWN/DEGRADED/SUSPECT/
    //    DEAD/CLOSED/缺失 → 'transport-unhealthy'。
    //  6 desktop_health：kvm.snapshot() 当场取证——其 desktopHealth ===
    //    'HEALTHY' 且 frameComplete 且 frameFresh 且非 stale；另
    //    sess.desktopHealth === 'DEAD' 时拒绝（tick 已判死的会话不放行）。
    //    快照缺失/字段缺失/调用失败 → 拒绝（新鲜度未知不得冒充新鲜）。
    //  7 input_lock：kvm.inputLocked === false 放行；true → 'input-locked'；
    //    null/未知 → 'input-lock-unknown'（§4.4，不得推定未锁）。
    //  8 screen_state：kvm.screenState() === 'desktop' 放行；'unknown'/
    //    'locked'/其他 → 'screen-state-untrusted'。'desktop' 仅表示
    //    不构成阻断，不得单独证明已解锁（SCREEN_AUTHORITY_NOT_YET_ESTABLISHED）。
    //  9 close_recovery_block：sess.state === 'live' 且无关闭在途
    //    （this._closeInFlight 为空），否则 'session-closing'。
    _inputGateCheck(sess, epoch, kvm = null) {
        // 1. session_identity
        if (!sess || sess !== this.session) return { ok: false, reason: 'session-replaced' };
        if (typeof sess.id !== 'string' || !sess.id) return { ok: false, reason: 'session-replaced' };
        if (!Number.isInteger(sess.generation) || sess.generation < 1) return { ok: false, reason: 'generation-mismatch' };
        if (sess.cancelled === true || sess.inputCancelled === true) return { ok: false, reason: 'session-closing' };
        // 2. input_epoch（GAP-D 收敛：比任务捕获的 inputEpoch 与 sess.inputEpoch）
        if (epoch == null || epoch !== sess.inputEpoch) return { ok: false, reason: 'input-epoch-mismatch' };
        // KVM 只读镜像（GAP-A 已接线，GAP-D 起正式生效：镜像与会话代次不符即拒）
        if (kvm && kvm.sessionGeneration != null && kvm.sessionGeneration !== sess.generation) return { ok: false, reason: 'generation-mismatch' };
        // 3. authorization（会话层授权状态）
        if (!this.cfg.controlEnabled) return { ok: false, reason: 'authorization-failed' };
        if (this._isDisabled()) return { ok: false, reason: 'authorization-failed' };
        if (this._isCooling()) return { ok: false, reason: 'authorization-failed' };
        if (typeof sess.tokenId !== 'string' || !sess.tokenId || !this._grantActive(sess)) return { ok: false, reason: 'authorization-failed' };
        // 4. session_deadline（与 _tick 同款，单调时钟）
        const nowMono = monoMs();
        if (!Number.isFinite(sess.openedAtMono) || !Number.isFinite(sess.lastEffectiveActivityMono)) return { ok: false, reason: 'session-deadline-exceeded' };
        if (Number.isFinite(this.cfg.maxSessionMs) && nowMono - sess.openedAtMono > this.cfg.maxSessionMs) return { ok: false, reason: 'session-deadline-exceeded' };
        if (sess.lease && Number.isFinite(sess.lease.expiresAtMono) && nowMono > sess.lease.expiresAtMono) return { ok: false, reason: 'session-deadline-exceeded' };
        if (Number.isFinite(this.cfg.idleTimeoutMs) && nowMono - sess.lastEffectiveActivityMono > this.cfg.idleTimeoutMs) return { ok: false, reason: 'session-deadline-exceeded' };
        // 5–6. Do not conflate unverified telemetry with a failed
        // connection. The strict path is kept for legacy or unpaired KVMs.
        if (kvm && (kvm.closed || kvm.ctrlClosed || (kvm.relay && kvm.relay.closed) || (kvm.ctrl && kvm.ctrl.closed))) return { ok: false, reason: 'transport-unhealthy' };
        if (sess.transportHealth === 'DEAD' || sess.transportHealth === 'CLOSED') return { ok: false, reason: 'transport-unhealthy' };
        if (sess.desktopHealth === 'DEAD' || sess.desktopHealth === 'CLOSED') return { ok: false, reason: 'desktop-unhealthy' };
        const writable = this._liveControlTransport(sess, kvm);
        if (!writable) {
            if (sess.transportHealth !== 'HEALTHY') return { ok: false, reason: 'transport-unhealthy' };
            let snap = null;
            try { snap = (kvm && typeof kvm.snapshot === 'function') ? kvm.snapshot() : null; } catch (e) { snap = null; }
            if (!snap || snap.desktopHealth !== 'HEALTHY' || snap.frameComplete !== true || snap.frameFresh !== true || snap.stale !== false) return { ok: false, reason: 'desktop-unhealthy' };
        }
        // 7. input_lock（kvm.inputLocked 三值，§4.4）
        const lock = kvm ? kvm.inputLocked : undefined;
        if (lock === true) return { ok: false, reason: 'input-locked' };
        if (lock !== false) return { ok: false, reason: 'input-lock-unknown' };
        // 8. screen_state（启发式，§4.4）
        let screen = 'unknown';
        try { screen = (kvm && typeof kvm.screenState === 'function') ? kvm.screenState() : 'unknown'; } catch (e) { screen = 'unknown'; }
        if (!this._allowsDesktopInput(sess, kvm, screen, writable)) return { ok: false, reason: 'screen-state-untrusted' };
        // 9. close_recovery_block
        if (sess.state !== 'live') return { ok: false, reason: 'session-closing' };
        if (this._closeInFlight) return { ok: false, reason: 'session-closing' };
        return { ok: true };
    }

    // Emit one validated batch step through the KVM input channel.
    // MISC-1-R1：改为异步——combo 步 await kvm.js 的异步 keyCombo
    // （非阻塞 dwell 在 combo 内部等待）；其余步仍为同步发出。
    // GAP-C：down/up/click/tap/unicode 步亦改为 await——kvm.js 的
    // _emit 改 async 后，旧同步调用会把未决 Promise 当成已发送，
    // 帧计数与失败都会错位（UG-F01）。move 步保持同步（只排队）。
    // combo 是原子步：调用方 _enqueueInput 在发出前把 isCancelled
    // 回调传进来，combo 在每个 dwell 后检查，取消/关闭即受控释放
    // 修饰键后抛 INPUT_CANCELLED（不重发）。返回每步的发送结果
    // { outcome, moveId?, pending?, combo?, sendStats }，其中 outcome
    // 取 INPUT_OUTCOMES 的一层：'move' 步只返回 QUEUED（帧尚未发出，
    // 由 _enqueueInput 在批末统一结算，见 BF-T21）；其余步发出后返回
    // SENT_UNCONFIRMED（传输已接受、效果未证实——绝不写成“已执行”）。
    // 发送失败时 kvm.js 抛 InputSendError（带 sendResult 与 partial），
    // 本方法不吞错、不重试、不把失败说成成功。
    async _emitBatchAction(kvm, p, ctx = {}) {
        const input = kvm.input;
        const fs0 = input.frameStatsSnapshot ? input.frameStatsSnapshot() : null;
        const sendStats = () => {
            if (!fs0) return null;
            const s1 = input.frameStatsSnapshot();
            return { attempted: s1.attempted - fs0.attempted, accepted: s1.accepted - fs0.accepted, failed: s1.failed - fs0.failed, backpressured: s1.backpressured - fs0.backpressured, unknown: (s1.unknown || 0) - (fs0.unknown || 0) };
        };
        if (p.kind === 'move') {
            // Delayed move: QUEUED until the frame is actually accepted.
            // The caller settles it at the batch boundary (end-flush) and
            // only then counts it as emitted. A move dropped because the
            // input channel is closed throws INPUT_NOT_SENT (zero frames
            // out) instead of being silently skipped.
            const r = input.move(p.x, p.y);
            if (r.status === 'DROPPED') {
                const e = new InputSendError('NOT_SENT_CLOSED', 'input-move-dropped: input-channel-closed',
                    { partial: { framesAccepted: 0, framesAttempted: 1, failedFrame: 'move' } });
                e.code = 'INPUT_NOT_SENT';
                e.gateReason = 'input-closed';
                throw e;
            }
            return { outcome: INPUT_OUTCOMES.QUEUED, moveId: r.moveId || null, pending: true, sendStats: sendStats() };
        }
        const btnDown = p.button === 'right' ? 0x08 : 0x02;
        const btnUp = p.button === 'right' ? 0x10 : 0x04;
        if (p.kind === 'down') { await input.down(btnDown, p.x, p.y); return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, sendStats: sendStats() }; }
        if (p.kind === 'up') { await input.up(btnUp, p.x, p.y); return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, sendStats: sendStats() }; }
        if (p.kind === 'click') { await input.click(p.x, p.y, btnDown, btnUp); return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, sendStats: sendStats() }; }
        if (p.kind === 'wheel') { await input.wheel(p.x, p.y, p.delta); return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, sendStats: sendStats() }; }
        if (p.kind === 'tap') { await input.keyTap(p.vk, { extended: p.extended }); return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, sendStats: sendStats() }; }
        if (p.kind === 'combo') {
            // P4: the combo re-checks the bridge gate after every dwell
            // (generation + session liveness + cancel) via onGateCheck.
            // A gate failure releases the held keys first (kvm.js) and
            // throws INPUT_CANCELLED with e.gateReason.
            const r = await input.keyCombo(p.modifiers, p.vk, { isCancelled: ctx.isCancelled, onGateCheck: ctx.onGateCheck });
            return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, combo: r, sendStats: sendStats() };
        }
        if (p.kind === 'unicode') { await input.keyUnicodeChar(p.char); return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, sendStats: sendStats() }; }
        if (p.kind === 'file') {
            const out = await input.sendFileFrame(p.frame, p.prior);
            return { outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, file: out, sendStats: sendStats() };
        }
    }

    // P3/P4：只对实际已发出的动作记审计与计数。stepResults（与 plan
    // 等长，见 _enqueueInput）逐项说明每步的真实结局；没有 stepResults
    // 时退回旧口径（按 emitted 前缀记）。取消/UNKNOWN 时只记已发动作，
    // 不把未发动作记成已执行；取消时已发送的前缀不得登记成零发送。
    // 延迟鼠标（move 步）只在 moveLedger 里查到该 moveId 已 SENT 时才
    // 记——PENDING / SUPERSEDED / DROPPED / FAILED 的 move 一律不记
    // 为已发出、不计入 counters.mouse（BF-T21）。
    _recordEmittedActions(sess, id, plan, emitted, changed, stepResults = null) {
        let mouseN = 0, keyN = 0;
        const kvm = sess.kvm;
        const ledger = (kvm && kvm.input && typeof kvm.input.moveLedger === 'function') ? kvm.input.moveLedger() : null;
        for (let i = 0; i < plan.length; i++) {
            const p = plan[i];
            if (stepResults) {
                const sr = stepResults[i];
                if (!sr || sr.outcome !== INPUT_OUTCOMES.SENT_UNCONFIRMED) continue;
                if (p.kind === 'move') {
                    // Move outcome was settled at the batch boundary; the
                    // ledger is the authority on whether its frame went out.
                    const entry = ledger ? ledger.find((m) => m.id === sr.moveId) : null;
                    if (!entry || entry.status !== 'SENT') continue;
                }
            } else if (i >= emitted) {
                break;
            }
            if (p.counter === 'mouse') {
                sess.counters.mouse++; mouseN++;
                const zone = zoneOf(p.x, p.y, kvm.screenW, kvm.screenH);
                this.audit.append('mouse', { sessionId: id, ...mouseDetail(zone, p.kind), changed: !!changed });
                if (sess.replay) sess.replay.recordAction('mouse', { action: p.kind, zone, changed: !!changed });
            } else {
                sess.counters.key++; keyN++;
                const printable = p.kind === 'unicode';
                const name = p.kind === 'tap' ? ('vk:' + p.vk) : p.kind;
                // MISC-3（R1 核对保留）：combo 记修饰键与主键（与单键路由同款）。
                // OPEN-4：combo 成功行追加 comboPolicy，modifiers 记规范化后数组。
                this.audit.append('key', { sessionId: id, ...keyDetail(name, { printable }), ...(p.kind === 'combo' ? { modifiers: normalizeModifiers(p.modifiers), vk: p.vk, comboPolicy: COMBO_POLICY_VERSION } : {}), changed: !!changed });
                if (sess.replay) sess.replay.recordAction('key', { kind: p.kind, changed: !!changed });
            }
        }
        return { mouseN, keyN };
    }

    // ---------- P3: 会话串行输入队列 + pacing（裁决 §五 Q4） ----------
    // 服务端为权威限速层：每个远控会话一个串行队列，不同请求（/key、
    // /batch、/mouse——R1 起鼠标也入队，v2 的 _routeMouse 是直发）
    // 按会话顺序串行处理，文字、Enter、组合键、鼠标不得交错；一个
    // combo 的全部按下、等待、抬起连续完成，期间不得插入其他动作。
    // 不同会话各有独立队列，互不阻塞。等待全部用非阻塞 sleep
    // （await setTimeout），绝不阻塞 Node.js 事件循环。返回
    // { emitted, outcome, outcomeDetail, stepResults, steps, sendStats }，
    // outcome ∈ OK / CANCELLED / UNKNOWN_OUTCOME（队列级）；每步的真实
    // 结局在 stepResults 里（INPUT_OUTCOMES 七分层），steps 为六项计数
    // （TASK-P4 §三）。调用方（_routeKey/_routeBatch/_routeMouse）先
    // 全量校验参数合法性；队列在实际开始执行前与每个逻辑动作执行前
    // 重新校验继续执行资格（代次＋传输健康＋取消，见 _inputGateCheck），
    // 参数校验与执行资格校验是两回事，不得混为一谈。
    //
    // Text, batch and normal key events from the same authenticated API
    // client share ordering with its fast lane. Only a deliberate takeover
    // should interrupt that lane and its pending host receipts.
    _enqueueInput(sess, plan, kvm) {
        if (sess.fastOpened && sess.fastClaim) reviewFastAuthority(this,sess);
        const fast = sess.fastSession;
        if (sess.fastOpened && fast && typeof fast.runCompanion === 'function') {
            const epoch = sess.inputEpoch;
            return fast.runCompanion(() => {
                if (sess.fastSession !== fast || !sess.fastOpened || epoch !== sess.inputEpoch) {
                    return { ok: false, code: 'input-epoch-mismatch' };
                }
                return this._enqueueInputSerial(sess, plan, kvm);
            }).then(result => result && result.outcome ? result : {
                outcome: 'CANCELLED', outcomeDetail: result && result.code || 'input-cancelled',
                emitted: 0, stepResults: plan.map(() => null),
            });
        }
        // A dormant fast session has no queue to interrupt. Marking it
        // taken over here also paused the next legitimate Pro subscription.
        if (sess.fastOpened && fast && typeof fast.userTakeover === 'function') fast.userTakeover();
        this.settleHostReceipts('takeover');
        return this._enqueueInputSerial(sess, plan, kvm);
    }

    _enqueueInputSerial(sess, plan, kvm) {
        const st = sess.inputQueueState;
        const ctl = { started: false, cancelled: false, planLength: plan.length, droppedCounted: false };
        sess.inputQueueJobs.push(ctl);
        // GAP-A (U-4): the batch runs under the inputEpoch it started
        // with. Any bump (queue-clear) invalidates in-flight work.
        const epochAtStart = sess.inputEpoch;
        const run = async () => {
            ctl.started = true;
            // Per-step truth: stepResults[i] is the outcome of plan[i]
            // (INPUT_OUTCOMES layer), or null if the step was never
            // reached. `emitted` is derived from it — the count of steps
            // whose frames were actually accepted — never asserted.
            const stepResults = plan.map(() => null);
            let comboCleanup = null;
            let comboSendStats = null;
            // P4: batch-level send stats are diffed from the channel's own
            // counters around the whole batch, so a step that throws still
            // contributes its (partial) frame counts — merging only
            // successful steps would silently drop the failed step's
            // attempted/failed frames. Per-step stats (in stepResults) are
            // still computed per step in _emitBatchAction; the batch total
            // here is the authority.
            const fs0 = (kvm.input && typeof kvm.input.frameStatsSnapshot === 'function') ? kvm.input.frameStatsSnapshot() : null;
            const batchSendStats = () => {
                if (!fs0) return { attempted: 0, accepted: 0, failed: 0, backpressured: 0, unknown: 0 };
                const s1 = kvm.input.frameStatsSnapshot();
                return { attempted: s1.attempted - fs0.attempted, accepted: s1.accepted - fs0.accepted, failed: s1.failed - fs0.failed, backpressured: s1.backpressured - fs0.backpressured, unknown: (s1.unknown || 0) - (fs0.unknown || 0) };
            };
            const countEmitted = () => stepResults.filter((r) => r && r.outcome === INPUT_OUTCOMES.SENT_UNCONFIRMED).length;
            // TASK-P4 §三六项计数：已计划／已开始／已尝试写出的底层帧／
            // 已被传输层接受的帧／明确未发送的剩余动作／部分发送及效果
            // 未知。notSent 含两类：明确判 NOT_SENT 的步，以及循环未及
            // 的步（从未开始、无帧发出）；unknown 为效果未知的步。
            const stepCounts = () => {
                const c = { planned: plan.length, started: 0, framesAttempted: 0, framesAccepted: 0, framesFailed: 0, framesBackpressured: 0, framesUnknown: 0, notSent: 0, unknown: 0, sent: 0 };
                for (const r of stepResults) {
                    if (!r) continue;
                    c.started++;
                    if (r.outcome === INPUT_OUTCOMES.SENT_UNCONFIRMED) c.sent++;
                    else if (r.outcome === INPUT_OUTCOMES.NOT_SENT) c.notSent++;
                    else if (r.outcome === INPUT_OUTCOMES.UNKNOWN_OUTCOME) c.unknown++;
                }
                c.notSent += plan.length - c.started; // never reached = definitely not sent
                const ss = batchSendStats();
                c.framesAttempted = ss.attempted; c.framesAccepted = ss.accepted;
                c.framesFailed = ss.failed; c.framesBackpressured = ss.backpressured;
                c.framesUnknown = ss.unknown;
                return c;
            };
            const cancelReason = () => {
                if (ctl.cancelled) return 'queue-cancelled';
                const g = this._inputGateCheck(sess, epochAtStart, kvm);
                return g.ok ? 'cancelled' : g.reason;
            };
            const finishCancelled = (reason) => {
                const emitted = countEmitted();
                st.sent += emitted;
                this._countDropped(st, ctl, plan.length - emitted);
                st.outcome = 'CANCELLED';
                st.lastOutcomeAt = Date.now();
                const row = { sessionId: sess.id, emitted, planned: plan.length, dropped: plan.length - emitted, reason: reason || 'cancelled', steps: stepCounts() };
                if (comboCleanup) row.comboCleanup = comboCleanup;
                if (comboSendStats) row.comboSendStats = comboSendStats;
                this.audit.append('input-cancelled', row);
                return { emitted, outcome: 'CANCELLED', outcomeDetail: reason || 'cancelled', stepResults, steps: stepCounts(), sendStats: batchSendStats(), ...(comboCleanup ? { comboCleanup } : {}), ...(comboSendStats ? { comboSendStats } : {}) };
            };
            // 清理/撤销若已在排队时发生，不必等批间间隔，直接取消。
            if (ctl.cancelled || sess.inputCancelled || sess.state !== 'live') {
                const reason = cancelReason();
                const i0 = sess.inputQueueJobs.indexOf(ctl);
                if (i0 >= 0) sess.inputQueueJobs.splice(i0, 1);
                return finishCancelled(reason);
            }
            // 批间最小间隔 200ms（从上批完成时刻算起）。
            const gap = st.lastBatchCompletedAt
                ? (st.lastBatchCompletedAt + P3_BATCH_INTERVAL_MS + P3_TIMER_GUARD_MS - Date.now())
                : 0;
            if (gap > 0) await sleep(gap);
            try {
                for (let i = 0; i < plan.length; i++) {
                    const p = plan[i];
                    // P4 gate (a): before every logical action — generation
                    // + liveness + cancel. Stop at the action boundary;
                    // anything already sent stays recorded, never zeroed.
                    if (ctl.cancelled) { this._discardPendingMoves(kvm, stepResults, plan); return finishCancelled('queue-cancelled'); }
                    const g0 = this._inputGateCheck(sess, epochAtStart, kvm);
                    if (!g0.ok) { this._discardPendingMoves(kvm, stepResults, plan); return finishCancelled(g0.reason); }
                    // 字间最小间隔 20ms（只针对键盘动作）。
                    if (p.counter === 'key') {
                        const wait = st.lastInputAt
                            ? (st.lastInputAt + P3_CHAR_INTERVAL_MS + P3_TIMER_GUARD_MS - Date.now())
                            : 0;
                        if (wait > 0) await sleep(wait);
                        // P4 gate (b): after the inter-key wait, before
                        // emitting — the session may have been revoked
                        // during the wait.
                        if (ctl.cancelled) { this._discardPendingMoves(kvm, stepResults, plan); return finishCancelled('queue-cancelled'); }
                        const g1 = this._inputGateCheck(sess, epochAtStart, kvm);
                        if (!g1.ok) { this._discardPendingMoves(kvm, stepResults, plan); return finishCancelled(g1.reason); }
                    }
                    // MISC-1-R1：异步发出。combo 步在 keyCombo 内部 await
                    // 非阻塞 dwell；isCancelled 回调让 combo 在 dwell 后
                    // 检查到取消/关闭即受控释放修饰键后抛 INPUT_CANCELLED
                    // （由下方 catch 归为 CANCELLED，不重发）。
                    // P4 gate (c): combo dwell re-checks via onGateCheck
                    // (generation + liveness + cancel) inside kvm.js.
                    // P4 gate (d): a delayed move is re-checked at flush
                    // time by kvm.js (beforeFlush hook, BF-T21).
                    let sr;
                    try {
                        sr = await this._emitBatchAction(kvm, p, {
                            isCancelled: () => ctl.cancelled || sess.inputCancelled || sess.state !== 'live',
                            onGateCheck: () => this._inputGateCheck(sess, epochAtStart, kvm),
                        });
                    } catch (e) {
                        // INPUT_NOT_SENT: the move was dropped before any
                        // frame went out (input channel closed). Zero
                        // frames sent for this step — a cancel, not an
                        // unknown outcome. Remaining steps are not emitted.
                        if (e && e.code === 'INPUT_NOT_SENT') {
                            if (e.comboCleanup) comboCleanup = e.comboCleanup;
                            stepResults[i] = { outcome: INPUT_OUTCOMES.NOT_SENT, sendStats: null };
                            this._discardPendingMoves(kvm, stepResults, plan);
                            return finishCancelled(e.gateReason || 'input-not-sent');
                        }
                        throw e;
                    }
                    stepResults[i] = sr;
                    // Per-step stats stay in stepResults; the batch total
                    // is diffed from the channel counters (batchSendStats).
                    if (p.counter === 'key') st.lastInputAt = Date.now();
                }
            } catch (e) {
                // MISC-1-R1：combo 在 dwell 中被取消/关闭时抛
                // INPUT_CANCELLED（kvm.js 已先受控释放修饰键，
                // 清理结果在 e.comboCleanup 里）。归为 CANCELLED，
                // 不记 UNKNOWN_OUTCOME、不重发。
                if (e && e.code === 'INPUT_CANCELLED') {
                    if (e.comboCleanup) comboCleanup = e.comboCleanup;
                    if (e.comboSendStats) comboSendStats = e.comboSendStats;
                    this._discardPendingMoves(kvm, stepResults, plan);
                    return finishCancelled(e.gateReason || 'input-cancelled');
                }
                // 裁决 §五 Q4：发送中抛错（网络中断/中继断开等）时，已发
                // 动作无法确认是否到达目标，标记 UNKNOWN_OUTCOME，禁止
                // 自动重试整批，以免重复输入覆盖用户内容。
                // MISC-1-R1：combo 失败时的受控清理结果（如有）一并登记。
                // P4：已发前缀按 stepResults 如实登记（PARTIAL 的账），
                // 不得把已发送部分记成零发送；失败步的 partial（已接受
                // 帧数）一并登记。
                const emitted = countEmitted();
                st.sent += emitted;
                st.outcome = 'UNKNOWN_OUTCOME';
                st.lastOutcomeAt = Date.now();
                const unknownRow = { sessionId: sess.id, emitted, planned: plan.length, error: String(e && e.message || e).slice(0, 200), steps: stepCounts() };
                if (e && e.comboCleanup) unknownRow.comboCleanup = e.comboCleanup;
                if (e && e.comboSendStats) unknownRow.comboSendStats = e.comboSendStats;
                if (e && e.partial) unknownRow.partial = e.partial;
                if (e && e.sendResult) unknownRow.sendResult = e.sendResult;
                this.audit.append('input-unknown-outcome', unknownRow);
                return { emitted, outcome: 'UNKNOWN_OUTCOME', outcomeDetail: 'send-failed', stepResults, steps: stepCounts(), sendStats: batchSendStats(), ...(e && e.comboCleanup ? { comboCleanup: e.comboCleanup } : {}), ...(e && e.comboSendStats ? { comboSendStats: e.comboSendStats } : {}) };
            } finally {
                const i = sess.inputQueueJobs.indexOf(ctl);
                if (i >= 0) sess.inputQueueJobs.splice(i, 1);
            }
            // P4 (BF-T21): batch boundary is a settlement point for delayed
            // moves. A move step returns QUEUED at emit time; resolve it
            // against the move ledger now (whether it was settled by an
            // F27 flush mid-batch or by this end-flush). Only a move whose
            // ledger entry is SENT counts as emitted; SUPERSEDED moves
            // (replaced by a later move in the same batch) were never sent
            // and are NOT_SENT, not emitted.
            let endFlush = null;
            // GAP-C: flush() 现为 async——必须 await，否则 endFlush 拿到的是
            // 未决 Promise，批末结算会读到错误状态。
            try { endFlush = await kvm.input.flush(); } catch (e) { endFlush = { flushed: false, sendResult: 'SEND_FAILED', error: String(e && e.message || e).slice(0, 120) }; }
            if (kvm.input && typeof kvm.input.moveLedger === 'function') {
                const ledger = kvm.input.moveLedger();
                for (let i = 0; i < plan.length; i++) {
                    const sr = stepResults[i];
                    if (!sr || sr.outcome !== INPUT_OUTCOMES.QUEUED) continue;
                    const entry = ledger.find((m) => m.id === sr.moveId);
                    if (entry && entry.status === 'SENT') stepResults[i] = { ...sr, outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, pending: false };
                    else if (entry && entry.status === 'SUPERSEDED') stepResults[i] = { ...sr, outcome: INPUT_OUTCOMES.NOT_SENT, pending: false, superseded: true };
                    else if (entry && entry.status === 'FAILED') stepResults[i] = { ...sr, outcome: INPUT_OUTCOMES.UNKNOWN_OUTCOME, pending: false, sendResult: entry.sendResult || 'SEND_FAILED' };
                    else stepResults[i] = { ...sr, outcome: INPUT_OUTCOMES.NOT_SENT, pending: false, dropped: true };
                }
            }
            const emitted = countEmitted();
            if (endFlush && endFlush.gateFailed) {
                // The session died after the last action was emitted but
                // before the delayed move could go out: the move is
                // NOT_SENT (resolved above), and the batch is CANCELLED —
                // not OK — because the session it belonged to is gone.
                return finishCancelled(endFlush.gateReason || 'gate-failed');
            }
            const failedMoves = stepResults.filter((r) => r && r.outcome === INPUT_OUTCOMES.UNKNOWN_OUTCOME);
            if (failedMoves.length > 0 || (endFlush && endFlush.flushed && endFlush.sendResult !== 'SENT_ACCEPTED')) {
                // The delayed move was attempted and its delivery is
                // unclear; the accepted prefix stays recorded (PARTIAL),
                // the move step is UNKNOWN_OUTCOME, no retry.
                st.sent += emitted;
                st.outcome = 'UNKNOWN_OUTCOME';
                st.lastOutcomeAt = Date.now();
                const row = { sessionId: sess.id, emitted, planned: plan.length, error: 'pending-move-send-failed: ' + (endFlush && endFlush.sendResult || 'SEND_FAILED'), steps: stepCounts() };
                if (kvm.input && kvm.input.lastMoveSendFailure) row.moveSendFailure = kvm.input.lastMoveSendFailure;
                this.audit.append('input-unknown-outcome', row);
                st.lastBatchCompletedAt = Date.now();
                return { emitted, outcome: 'UNKNOWN_OUTCOME', outcomeDetail: 'pending-move-send-failed', stepResults, steps: stepCounts(), sendStats: batchSendStats() };
            }
            st.lastBatchCompletedAt = Date.now();
            st.sent += emitted;
            st.outcome = 'OK';
            return { emitted, outcome: 'OK', stepResults, steps: stepCounts(), sendStats: batchSendStats() };
        };
        // 串行链：前一批（无论成功/取消/抛错）完成后才跑下一批。
        // run() 内部已捕获发送异常、永不抛错；外层再兜底防链断裂。
        const job = sess.inputQueue.then(run, run);
        sess.inputQueue = job.catch(() => {});
        return job;
    }

    // P4 (BF-T21/T24): drop a pending delayed move on batch cancel and
    // mark every QUEUED move step NOT_SENT, so a cancelled batch can never
    // leave a stale move to fire later — and never counts it as emitted.
    _discardPendingMoves(kvm, stepResults, plan) {
        let dropped = null;
        try { if (kvm && kvm.input) dropped = kvm.input.discardPendingMove('batch-cancelled'); } catch (e) {}
        if (stepResults && plan) {
            for (let i = 0; i < plan.length; i++) {
                if (stepResults[i] && stepResults[i].outcome === INPUT_OUTCOMES.QUEUED) {
                    stepResults[i] = { ...stepResults[i], outcome: INPUT_OUTCOMES.NOT_SENT, pending: false, dropped: true };
                }
            }
        }
        return dropped;
    }

    // P3：丢弃计数去重——清理路由与队列取消路径都可能记同一批
    // 未发动作，只记一次。
    _countDropped(st, ctl, n) {
        if (ctl.droppedCounted) return;
        ctl.droppedCounted = true;
        st.dropped += n;
    }

    // P3（裁决 §九 Q4）：失败/撤销后队列状态可查询。
    // 不动 _routeStatus/_routeSessionStatus，走独立路由。
    _routeInputQueue(req, res, id) {
        const a = this._auth(req);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        const st = sess.inputQueueState;
        const pending = sess.inputQueueJobs.filter((j) => !j.started && !j.cancelled).length;
        this._json(res, 200, {
            ok: true, sessionId: id, state: sess.state,
            pending, sent: st.sent, dropped: st.dropped,
            outcome: st.outcome, lastOutcomeAt: st.lastOutcomeAt,
            lastInputAt: st.lastInputAt, lastBatchCompletedAt: st.lastBatchCompletedAt,
            cancelled: !!sess.inputCancelled,
            // GAP-A (U-4, contract §1.3): the queue epoch is reported
            // under its true name `inputEpoch`. `sessionGeneration` is
            // kept ONLY as a deprecated alias (same value) for callers
            // that still read the old name; new callers must use
            // inputEpoch. It never means the session generation.
            inputEpoch: sess.inputEpoch,
            sessionGeneration: sess.inputEpoch,
        });
    }

    // P3（裁决 §九 Q4）：失败/撤销后队列可清理——取消尚未开始的
    // 待处理任务（已开始的任务在下一个动作边界自行停止），丢弃计数
    // 记入 dropped，outcome 复位为 OK。已发出的动作不受影响、不重放。
    // MISC-1-R1：正在执行的 combo 是原子步，不在中途打断——它会自己
    // 跑完（或在会话关闭时由 abortCombo 中断并受控释放修饰键）；
    _routeInputQueueClear(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        const st = sess.inputQueueState;
        let cleared = 0;
        for (const j of [...sess.inputQueueJobs]) {
            if (!j.started && !j.cancelled) {
                j.cancelled = true;
                cleared++;
                // 丢弃数在此处记一次；任务随后在队列里取消时不再重计
                // （_countDropped 以 droppedCounted 去重）。
                if (!j.droppedCounted) { j.droppedCounted = true; st.dropped += j.planLength; }
                const i = sess.inputQueueJobs.indexOf(j);
                if (i >= 0) sess.inputQueueJobs.splice(i, 1);
            }
        }
        // GAP-A (U-4, contract §1.1): bumping the inputEpoch stops the
        // running batch at its next action boundary too (the per-action
        // gate compares against the epoch the batch started under) — this
        // is what makes the documented "已开始的任务在下一个动作边界自行停止"
        // actually true. Queued jobs are cancelled below as before.
        // The session generation is NOT bumped: a queue-clear is not a
        // new session (ruling §4.4 state table).
        sess.inputEpoch++;
        st.outcome = 'OK';
        st.lastOutcomeAt = null;
        this.audit.append('input-queue-cleared', { sessionId: id, cleared, dropped: st.dropped, inputEpoch: sess.inputEpoch });
        this._json(res, 200, { ok: true, sessionId: id, cleared, dropped: st.dropped, outcome: st.outcome });
    }

    async _routeText(req, res, id) {
        const textStartedFine=Number(process.hrtime.bigint())/1e6;
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (!this.cfg.controlEnabled) {
            this.audit.append('text-refused', { sessionId: id, reason: 'control-disabled' });
            return this._err(res, 409, 'control-disabled', { textAvailable: false });
        }
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const kvm = sess.kvm;
        if (!kvm || !kvm.input) return this._err(res, 502, 'no-input-channel');
        const gate0 = this._inputGateCheck(sess, sess.inputEpoch, kvm);
        if (!gate0.ok) {
            this.audit.append('text-refused', { sessionId: id, reason: gate0.reason });
            return this._err(res, 409, gate0.reason, { outcome: 'REFUSED', outcomeDetail: gate0.reason });
        }
        const text = body && body.text;
        const scalars = typeof text === 'string' ? [...text] : [];
        if (scalars.length < 1 || scalars.length > P3_TEXT_BATCH_MAX_ACTIONS) {
            this.audit.append('text-refused', { sessionId: id, reason: 'bad-text' });
            return this._err(res, 400, 'bad-text');
        }
        const sum = crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
        if (body.sha256 !== sum) {
            this.audit.append('text-refused', { sessionId: id, reason: 'HASH_MISMATCH' });
            return this._err(res, 400, 'HASH_MISMATCH');
        }
        let state = sess.textStream || { nextSeq: 1, segments: {} };
        const plan = [];
        for (const scalar of scalars) {
            if (!isSingleUnicodeScalar(scalar)) {
                this.audit.append('text-refused', { sessionId: id, reason: 'TEXT_NOT_PER_KEY' });
                return this._err(res, 400, 'TEXT_NOT_PER_KEY');
            }
            const payload = Buffer.from(scalar, 'utf8');
            const sha = crypto.createHash('sha256').update(payload).digest('hex');
            const accepted = acceptChunk(state, { segment: 'text-key', seq: state.nextSeq, bytes: payload.length, sha256: sha, payload: scalar });
            if (!accepted.ok) {
                this.audit.append('text-refused', { sessionId: id, reason: accepted.code });
                return this._err(res, 400, accepted.code);
            }
            state = accepted.state;
            plan.push({ kind: 'unicode', char: scalar, counter: 'key' });
        }
        // Register the change waiter before enqueue. A fast renderer can
        // produce the echo while _enqueueInput is still resolving; the old
        // ordering registered after it and then always waited the full 800 ms
        // fallback even though `changed` was already visible in the frame.
        const changeP = observeChange(kvm, body, 50);
        const queueStartedFine=Number(process.hrtime.bigint())/1e6;
        const result = await this._enqueueInput(sess, plan, kvm);
        const queuedFine=Number(process.hrtime.bigint())/1e6;
        if (result.outcome === 'CANCELLED') return this._err(res, 409, 'input-cancelled', { emitted: result.emitted, outcome: 'CANCELLED', outcomeDetail: result.outcomeDetail });
        if (result.outcome === 'UNKNOWN_OUTCOME') return this._err(res, 502, 'input-unknown-outcome', { emitted: result.emitted, outcome: 'UNKNOWN_OUTCOME', outcomeDetail: result.outcomeDetail });
        sess.textStream = state;
        const changed = await changeP;
        const textDoneFine=Number(process.hrtime.bigint())/1e6;
        const tm=sess.textMetrics||(sess.textMetrics={ops:0,changed:0,totalMs:[],queueMs:[],echoMs:[],last:null});
        tm.ops++;
        if(changed)tm.changed++;
        const pushTextMetric=(arr,value)=>{
            if(!Number.isFinite(value)||value<0)return;
            arr.push(Math.round(value*1000)/1000);
            if(arr.length>2048)arr.shift();
        };
        pushTextMetric(tm.totalMs,textDoneFine-textStartedFine);
        pushTextMetric(tm.queueMs,queuedFine-queueStartedFine);
        if(changed)pushTextMetric(tm.echoMs,Math.max(0,textDoneFine-queuedFine));
        tm.last={
            totalMs:Math.round((textDoneFine-textStartedFine)*1000)/1000,
            queueMs:Math.round((queuedFine-queueStartedFine)*1000)/1000,
            echoWaitMs:changed?Math.round(Math.max(0,textDoneFine-queuedFine)*1000)/1000:null,
            changed:!!changed,scalars:scalars.length,
        };
        this._touch(sess);
        sess.counters.text += scalars.length;
        this.audit.append('text', { sessionId: id, ...textDetail(text) });
        if (sess.replay) sess.replay.recordAction('text', { scalars: scalars.length, changed: !!changed });
        return this._json(res, 200, { ok: true, outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, scalars: scalars.length, changed: !!changed, sendStats: result.sendStats || null, bodyIncluded: false });
    }

    async _routeFile(req, res, id) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._err(res, 404, 'session-not-found');
        if (sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        if (!this.cfg.controlEnabled) {
            this.audit.append('file-refused', { sessionId: id, reason: 'control-disabled' });
            return this._err(res, 409, 'control-disabled');
        }
        if (sess.state !== 'live') return this._err(res, 409, 'session-not-live', { state: sess.state });
        if (this._isDisabled()) return this._err(res, 503, 'bridge-disabled');
        let body;
        try { body = await this._readBody(req, 262144); } catch (e) { return this._err(res, 400, e.message); }
        const kvm = sess.kvm;
        if (!kvm || !kvm.input || typeof kvm.input.sendFileFrame !== 'function') return this._err(res, 502, 'no-input-channel');
        const gate0 = this._inputGateCheck(sess, sess.inputEpoch, kvm);
        if (!gate0.ok) {
            this.audit.append('file-refused', { sessionId: id, reason: gate0.reason });
            return this._err(res, 409, gate0.reason, { outcome: 'REFUSED', outcomeDetail: gate0.reason });
        }
        const payload = Buffer.from(String((body && body.payloadBase64) || ''), 'base64');
        const frame = { seq: body && body.seq, bytes: body && body.bytes, sha256: body && body.sha256, payload, complete: !!(body && body.complete) };
        const prior = sess.fileStream || { nextSeq: 1, segments: {} };
        const preview = acceptChunk(prior, { segment: 'file', seq: frame.seq, bytes: frame.bytes, sha256: frame.sha256, payload, complete: frame.complete });
        if (!preview.ok) {
            this.audit.append('file-refused', { sessionId: id, reason: preview.code });
            return this._err(res, 400, preview.code);
        }
        const result = await this._enqueueInput(sess, [{ kind: 'file', frame, prior, counter: 'file' }], kvm);
        if (result.outcome === 'CANCELLED') return this._err(res, 409, 'input-cancelled', { outcome: 'CANCELLED', outcomeDetail: result.outcomeDetail });
        if (result.outcome === 'UNKNOWN_OUTCOME') return this._err(res, 502, 'input-unknown-outcome', { outcome: 'UNKNOWN_OUTCOME', outcomeDetail: result.outcomeDetail });
        const sent = result.stepResults && result.stepResults[0] && result.stepResults[0].file;
        if (sent && sent.state) sess.fileStream = sent.state;
        this._touch(sess);
        this.audit.append('file', { sessionId: id, bytes: payload.length, sha256: preview.sha256, seq: frame.seq });
        return this._json(res, 200, { ok: true, outcome: INPUT_OUTCOMES.SENT_UNCONFIRMED, bytes: payload.length, sha256: preview.sha256, bodyIncluded: false });
    }

    async _routeClose(req, res, id) {
        const a = this._auth(req, ['assistant', 'owner']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._json(res, 200, { ok: true, closed: true, already: true }); // idempotent
        const owner = a.rec.role === 'owner';
        if (!owner && sess.tokenId !== a.rec.id) return this._err(res, 403, 'session-owned-by-other-token');
        const rec = await this._closeSession(owner ? 'owner-close' : 'assistant-close', sess);
        if (owner) this.audit.append('owner-session-close', { sessionId: id, by: a.rec.id });
        return this._json(res, 200, { ok: true, closed: true, close: rec });
    }

    // True only when the server's own deadline rules already make this
    // session reclaimable. A live, in-budget, non-leased session is never
    // an orphan and another assistant must not close it.
    _isOrphanSession(sess, nowMono) {
        if (!sess) return false;
        if (sess.state === 'opening') {
            const dl = sess.connectDeadlineMono || (sess.openStartedMono + this.cfg.openHardTimeoutMs);
            return nowMono > dl;
        }
        if (sess.state === 'live') {
            if (nowMono - sess.openedAtMono > this.cfg.maxSessionMs) return true;
            if (nowMono - sess.lastEffectiveActivityMono > this.cfg.idleTimeoutMs) return true;
            if (sess.lease && nowMono > sess.lease.expiresAtMono) return true;
        }
        return false;
    }

    // Another assistant may clean only a session whose own deadline already
    // expired (orphan). The owner token may always close; the holding token
    // may close its own. A healthy active session is protected from takeover.
    async _routeCleanup(req, res, id) {
        const a = this._auth(req, ['assistant', 'owner']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const sess = this._getSession(id);
        if (!sess) return this._json(res, 200, { ok: true, closed: true, already: true });
        let reason;
        if (a.rec.role === 'owner') reason = 'owner-cleanup';
        else if (sess.tokenId === a.rec.id) reason = 'assistant-close';
        else if (this._isOrphanSession(sess, monoMs())) reason = 'orphan-cleanup';
        else {
            return this._err(res, 409, 'session-active', {
                sessionId: id, state: sess.state, generation: sess.generation ?? null,
                holder: { state: sess.state, generation: sess.generation ?? null, nodeId: sess.nodeId ?? null, openedAt: sess.openedAt ?? null },
                reason: 'active-session-not-orphan', retryAfterMs: 1000,
            });
        }
        const rec = await this._closeSession(reason, sess);
        if (reason === 'orphan-cleanup') this.audit.append('orphan-session-reclaimed', { sessionId: id, by: a.rec.id, reason });
        return this._json(res, 200, { ok: true, closed: true, reclaimed: reason === 'orphan-cleanup', reason, close: rec });
    }

    async _routeKill(req, res) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        // `/kill` disables the whole bridge. Any assistant could previously
        // use it to kick another token's live session and then take the slot.
        // It is now limited to the holding token when a session is active;
        // the owner-only /observe/kill remains the deliberate override.
        if (this.session && this.session.tokenId !== a.rec.id) {
            this.audit.append('bridge-kill-refused', { reason: 'session-owned-by-other-token', by: a.rec.id, sessionId: this.session.id });
            return this._err(res, 403, 'session-owned-by-other-token');
        }
        const rec = await this._closeSession('local-kill');
        // Persistent DISABLED flag: clearing it requires a human deleting the
        // file on the server. Also starts the 5-minute cooling window.
        fs.writeFileSync(this.cfg.disabledPath, JSON.stringify({ by: a.rec.id, at: Date.now(), reason: 'local-kill' }) + '\n', { mode: 0o600 });
        this.coolingUntil = Date.now() + this.cfg.coolingMs;
        this._persistCooling();
        this.audit.append('bridge-killed', { by: a.rec.id, disabled: true, coolingUntil: this.coolingUntil });
        return this._json(res, 200, { ok: true, killed: true, disabled: true, close: rec });
    }

    async _routeOwnerKill(req, res) {
        const a = this._auth(req, ['owner']);
        if (!a.ok) return this._err(res, a.code, a.error);
        const rec = await this._closeSession('owner-remote-kill');
        this.coolingUntil = Date.now() + this.cfg.coolingMs;
        this._persistCooling();
        this.audit.append('owner-remote-kill', { by: a.rec.id, coolingUntil: this.coolingUntil });
        return this._json(res, 200, { ok: true, killed: true, close: rec });
    }

    async _routeAck(req, res) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        if (!body.eventId) return this._err(res, 400, 'missing-eventId');
        const ack = this.outbox.ack(body.eventId, a.rec.id);
        if (!ack) return this._err(res, 404, 'event-not-found');
        this.audit.append('notify-acked', { eventId: body.eventId, by: a.rec.id });
        return this._json(res, 200, { ok: true, ack });
    }

    _routePending(req, res) {
        const a = this._auth(req, ['assistant']);
        if (!a.ok) return this._err(res, a.code, a.error);
        return this._json(res, 200, { ok: true, pending: this.outbox.pending() });
    }

    // ---------- QF-24：白名单管理（多用户加白口，DESIGN §14 #2 选 B） ----------
    // 白名单不再只是启动时读一次的单机硬编码：owner 令牌可经此接口加白
    // 其他用户的设备 nodeId，加白立即生效（内存＋落盘双写），并记审计。
    // 移出白名单仍走运维改配置文件（删行＋重载），不在本接口放删除口，
    // 避免 assistant/owner 误操作把站长本机踢出白名单后无人能加回。
    _routeWhitelistGet(req, res) {
        const a = this._auth(req, ['assistant', 'owner']);
        if (!a.ok) return this._err(res, a.code, a.error);
        return this._json(res, 200, { ok: true, whitelist: [...(this.cfg.whitelist || [])] });
    }

    async _routeWhitelistAdd(req, res) {
        const a = this._auth(req, ['owner']);
        if (!a.ok) return this._err(res, a.code, a.error);
        let body;
        try { body = await this._readBody(req); } catch (e) { return this._err(res, 400, e.message); }
        const nodeId = body.nodeId;
        if (!isValidNodeId(nodeId)) return this._err(res, 400, 'bad-nodeId');
        // QF-24（DS round 1）：加白读-改-写必须串行化。两个并发 add 若都
        // 按旧 this.cfg.whitelist 算 list，后写盘的会覆盖先写盘的、丢一次
        // 加白。队列内以磁盘文件为准重读再合并，写盘结果回写内存，丢不了。
        // 鉴权与读 body 在队列外（不占锁）；只有名单变更进队列。
        const run = this._wlQueue.then(() => {
            let disk = null;
            try { disk = JSON.parse(fs.readFileSync(this.cfg.configPath, 'utf8')).whitelist; } catch (e) { disk = null; }
            const list = Array.isArray(disk) ? disk.filter(isValidNodeId) : [...(this.cfg.whitelist || [])];
            if (list.includes(nodeId)) return { ok: true, already: true, whitelist: list };
            if (!this.cfg.configPath) return { ok: false, code: 503, error: 'whitelist-persist-unavailable' };
            list.push(nodeId);
            try {
                const merged = saveConfigPatch(this.cfg.configPath, { whitelist: list });
                this.cfg.whitelist = Array.isArray(merged.whitelist) ? merged.whitelist : list;
            } catch (e) {
                return { ok: false, code: 500, error: 'whitelist-persist-failed' };
            }
            this.audit.append('whitelist-added', { nodeId, by: a.rec.id, whitelistCount: list.length });
            return { ok: true, already: false, whitelist: list };
        });
        this._wlQueue = run.catch(() => {});
        const out = await run;
        if (!out.ok) return this._err(res, out.code, out.error);
        return this._json(res, 200, { ok: true, already: out.already, whitelist: out.whitelist });
    }

    // View-only observe stream (DESIGN §5): MJPEG multipart over the
    // session-bound view token. Read-only by construction — no input route
    // accepts a view token. ~1 frame/s; ends when the session closes.
    async _routeObserveStream(req, res, tok) {
        const rec = this.tokens.verify(tok);
        if (!rec || rec.role !== 'view' || !rec.sessionId) return this._err(res, 401, 'bad-observe-token');
        const sess = this._getSession(rec.sessionId);
        if (!sess || sess.state !== 'live') return this._err(res, 404, 'session-not-live');
        const boundary = 'bridgeframe-' + crypto.randomBytes(6).toString('hex');
        res.writeHead(200, {
            'Content-Type': 'multipart/x-mixed-replace; boundary=' + boundary,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
        });
        let closed = false;
        let endReason = 'client-close';
        // P3（BF-T18）：背压计数——write 返回 false 即阻塞，跳帧计数，
        // drain 后恢复；阻塞期间不积压帧。MJPEG 观看永不调 _touch。
        let writeBlocked = 0, skippedWhileBlocked = 0, blocked = false;
        res.on('drain', () => { blocked = false; });
        const timer = setInterval(() => {
            if (closed) return;
            const s = this.session;
            // P3：代次守卫——会话被替代时结束旧流。
            if (!s || s.id !== sess.id || s.generation !== sess.generation || s.state !== 'live' || !s.kvm) { endReason = 'session-ended'; end(); return; }
            if (blocked) { skippedWhileBlocked++; return; }
            const snap = s.kvm.snapshot();
            if (!snap.jpeg) return;
            // P3（BF-T18）：过时帧不得继续冒充实时画面。写一次 JSON
            // 提示 part 后结束流。
            const freshness = this._snapshotFreshness(snap);
            if (freshness.stale === true) {
                try {
                    const note = JSON.stringify({ ok: false, error: 'desktop-degraded', reason: 'stale-frame', sessionId: sess.id });
                    res.write('--' + boundary + '\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(note) + '\r\n\r\n' + note + '\r\n');
                } catch (e) { /* ignore */ }
                endReason = 'stale-frame';
                end();
                return;
            }
            try {
                const ok1 = res.write('--' + boundary + '\r\nContent-Type: image/jpeg\r\nContent-Length: ' + snap.jpeg.length + '\r\nX-Bridge-Frame-Complete: ' + snap.frameComplete + '\r\nX-Bridge-Frame-Fresh: ' + (freshness.fresh === true ? 'fresh' : 'unknown') + '\r\n\r\n');
                const ok2 = res.write(snap.jpeg);
                const ok3 = res.write('\r\n');
                if (!ok1 || !ok2 || !ok3) { blocked = true; writeBlocked++; }
            } catch (e) { endReason = 'write-error'; end(); }
        }, 1000);
        const end = () => {
            if (closed) return; closed = true;
            clearInterval(timer);
            try { res.write('--' + boundary + '--\r\n'); res.end(); } catch (e) {}
            this.audit.append('observe-stream-ended', { sessionId: sess.id, tokenId: rec.id, reason: endReason, writeBlocked, skippedWhileBlocked });
        };
        req.on('close', end);
        this.audit.append('observe-stream-opened', { sessionId: sess.id, tokenId: rec.id });
    }

    // ---------- session close (C4 close record) ----------
    // P3 (BRIDGE-IDLE-FREEZE，共享合同 §三 3.5)：关闭 8 步顺序。
    // ① 同步置空 this.session、state='closing'、cancelled=true、
    //    inputCancelled=true（先同步置空再异步关，原有顺序保留）；
    // ② 通知 ACK 等待放弃：迟到 ACK 永不追认已有行为（代次守卫，
    //    _routeOpen 的 ACK 后重验即此守卫的另一侧；本步无底层等待可
    //    硬取消——Outbox.waitAck 无取消接口，见报告未决项）；
    // ③ kvm.close() 5 秒有界等待（closeTimeoutMs，超时不阻塞关闭）；
    // ④ 撤销 observe 令牌；⑤ replay.close；⑥ 审计 session-closed；
    // ⑦ 清除 _closeInFlight（finally）；⑧ 记录 _lastClosed（含重连
    //    建议）与恢复退避记账（仅健康失败原因）。
    // 幂等：同一会话重复调用返回同一 promise；已非当前会话的旧引用
    // 返回 null（不得关闭新会话）。本函数本身非 async：同步置空须在
    // 调用当刻发生；返回的 promise 供调用方 await。
    // ---------- MG-09 rework 3 (R3-02 / R3-08): resource fence + timeline ----------
    _snapshotTimeline(sess) {
        if (!sess) return;
        this._lastTimeline = {
            sessionId: sess.id, generation: sess.generation ?? null, nodeId: sess.nodeId ?? null,
            timeline: { ...(sess._timeline || {}) },
        };
    }
    // Determine the fence for a closed opening's old resource. Called once,
    // when the close race settles inside _closeSession.
    _resourceFenceKey(sess) {
        // IDs alone may be reused by an integration. The original resource
        // owner is an unforgeable object identity, with a unique local key.
        let key = this._resourceFenceKeys.get(sess);
        if (!key) {
            key = JSON.stringify([sess.id, sess.generation ?? null, ++this._resourceFenceSeq]);
            this._resourceFenceKeys.set(sess, key);
        }
        return key;
    }
    _registerResourceFence(sess, reason) {
        const key = this._resourceFenceKey(sess);
        const existing = this._resourceFences.get(key);
        if (existing) {
            if (existing.kvm !== (sess.kvm || null) || existing.nodeId !== (sess.nodeId ?? null)) {
                throw new Error('resource identity collision');
            }
            return existing;
        }
        const f = { resourceKey: key, sessionId: sess.id, generation: sess.generation ?? null,
            nodeId: sess.nodeId ?? null, kvm: sess.kvm || null, state: 'UNKNOWN',
            proof: 'cleanup-in-flight', closeOutcome: 'pending', closeError: null,
            reason, atMono: monoMs(), atWall: Date.now(), timeline: { ...(sess._timeline || {}) } };
        this._resourceFences.set(key, f);
        return f;
    }
    _determineFence(sess, reason, closeOutcome, closeError) {
        let state, proof;
        if (!sess.kvm) { state = 'RELEASED'; proof = 'no-kvm-resource'; }
        else if (closeOutcome === 'resolved') { state = 'RELEASED'; proof = 'kvm-close-resolved'; }
        else if (closeOutcome === 'rejected') { state = 'CLEANUP_FAILED'; proof = 'kvm-close-rejected: ' + String((closeError && closeError.message) || closeError || '').slice(0, 120); }
        else { // 'timeout': close() never settled inside the bound
            let destroyed = false;
            try { destroyed = (typeof sess.kvm.isTransportDestroyed === 'function') ? !!sess.kvm.isTransportDestroyed() : false; } catch (e) { destroyed = false; }
            if (destroyed) { state = 'FENCED'; proof = 'kvm-transport-destroyed-confirmed'; }
            else { state = 'UNKNOWN'; proof = 'close-timeout-no-isolation-proof'; }
        }
        // T11 = isolation qualification acquired (only RELEASED/FENCED qualify).
        if (state === 'RELEASED' || state === 'FENCED') sess._timeline.T11 = monoMs();
        else sess._timeline.T11 = null;
        const fence = this._registerResourceFence(sess, reason);
        this._fence = fence; // preserve legacy settled-record diagnostics only
        // A late settlement can only strengthen UNKNOWN. No new close may
        // overwrite an already fixed terminal of this or another attempt.
        if (fence.state === 'UNKNOWN') Object.assign(fence, { state, proof });
        Object.assign(fence, { closeOutcome,
            closeError: closeError ? String((closeError && closeError.message) || closeError).slice(0, 200) : null,
            reason, atMono: monoMs(), atWall: Date.now(), timeline: { ...(sess._timeline || {}) } });
        this.audit.append('resource-fence-determined', { sessionId: sess.id, generation: sess.generation ?? null, nodeId: sess.nodeId ?? null, state, proof, closeOutcome, reason });
        if (state === 'UNKNOWN') {
            this.audit.append('resource-fence-unknown', { sessionId: sess.id, generation: sess.generation ?? null, nodeId: sess.nodeId ?? null, proof, recovery: 'manual review required — restart the bridge after confirming the old resource is dead; a late close settlement upgrades the fence automatically' });
        }
        this._snapshotTimeline(sess);
    }
    // Upgrade a fence record in place (late close settlement, or a re-probe
    // that proves the old transport dead). Never downgrades: a FENCED proof
    // (transport destroyed) stands even if close() later rejects, and a
    // RELEASED/CLEANUP_FAILED fence is already determined by the race.
    _upgradeFence(fence, state, proof) {
        if (fence.state !== 'UNKNOWN') return;
        fence.state = state; fence.proof = proof; fence.atMono = monoMs(); fence.atWall = Date.now();
        if (state === 'RELEASED' || state === 'FENCED') fence.timeline.T11 = monoMs();
        this.audit.append('resource-fence-upgraded', { resourceKey: fence.resourceKey, sessionId: fence.sessionId, generation: fence.generation, nodeId: fence.nodeId, state, proof });
        this._lastTimeline = { sessionId: fence.sessionId, generation: fence.generation, nodeId: fence.nodeId, timeline: { ...fence.timeline } };
    }
    // A close() that settles AFTER the bounded race already timed out: only
    // an UNKNOWN fence can still be upgraded by it (the race already fixed
    // RELEASED / CLEANUP_FAILED / FENCED).
    _noteLateCloseSettled(sess, outcome, err) {
        const f = this._resourceFences.get(this._resourceFenceKey(sess));
        if (!f || f.kvm !== (sess.kvm || null) || f.nodeId !== (sess.nodeId ?? null)) return;
        if (f.closeOutcome !== 'timeout') return;
        if (f.state !== 'UNKNOWN') return;
        if (outcome === 'resolved') this._upgradeFence(f, 'RELEASED', 'late-kvm-close-resolved');
        else this._upgradeFence(f, 'CLEANUP_FAILED', 'late-kvm-close-rejected: ' + String((err && err.message) || err || '').slice(0, 120));
    }
    // Stamp every connect settlement's arrival; a settlement that lands after
    // the terminal decision (T05) is a LATE result: audited, and recorded as
    // T13 (first late arrival) for tests. Never touches sess or a later
    // session — the race already discarded the outcome.
    _noteLateConnectResult(sess, outcome) {
        const t = monoMs();
        if (sess._connectSettledAtMono == null) sess._connectSettledAtMono = t;
        if (sess._timeline && sess._timeline.T05 != null) {
            if (sess._timeline.T13 == null) sess._timeline.T13 = t;
            this.audit.append('late-connect-result', { sessionId: sess.id, generation: sess.generation ?? null, nodeId: sess.nodeId ?? null, outcome, arrivedAfterTerminalMs: t - sess._timeline.T05 });
            this._snapshotTimeline(sess);
        }
    }
    // Same late-result stamping for the first-frame wait.
    _noteLateFrameResult(sess, outcome) {
        const t = monoMs();
        if (sess._lateFrameAtMono == null) sess._lateFrameAtMono = t;
        if (sess._timeline && sess._timeline.T05 != null) {
            if (sess._timeline.T13 == null) sess._timeline.T13 = t;
            this.audit.append('late-frame-result', { sessionId: sess.id, generation: sess.generation ?? null, nodeId: sess.nodeId ?? null, outcome, arrivedAfterTerminalMs: t - sess._timeline.T05 });
            this._snapshotTimeline(sess);
        }
    }

    // Host execution receipt. Transport SENT_ACCEPTED is not a receipt.
    // The ordinary tier never starts a timer. The fast tier's deadline
    // stays referenced so a missing host message becomes timeout.
    hostReceiptFor(op) {
        const opId = op && op.opId ? String(op.opId) : '';
        if (!opId) return null;
        if (this._hostReceipts && this._hostReceipts.has(opId)) return this._hostReceipts.get(opId).promise;
        let resolve;
        const promise = new Promise((res) => { resolve = res; });
        const tier = op && op.tier === 'fast' ? 'fast' : 'snapshot';
        const waiter = {
            resolve, promise, opId, tier, noted: false, timer: null,
            sent: !!(this._hostSent && this._hostSent.has(opId)),
        };
        this._hostReceipts.set(opId, waiter);
        if (tier === 'fast') {
            const ms = Number.isFinite(this._hostReceiptDeadlineMs) ? this._hostReceiptDeadlineMs : 200;
            waiter.timer = setTimeout(() => {
                this._finishHostReceipt(opId, { opId, status: 'timeout', local: true, host: false, accepted: false });
            }, ms);
        }
        return promise;
    }

    noteHostReceipt(raw) {
        const parsed = parseHostReceipt(raw);
        if (!parsed) return { ok: false, code: 'RECEIPT_NOT_HOST' };
        const waiter = this._hostReceipts.get(parsed.opId);
        // The production path registers a waiter BEFORE sending. Late
        // packets, echoes and stale replies cannot seed a future request.
        if (!waiter || !waiter.sent) return { ok: false, code: 'NOT_SENT' };
        this._finishHostReceipt(parsed.opId, parsed);
        return { ok: true };
    }

    _markHostOpSent(opId) {
        if (!opId) return;
        this._hostSent.add(opId);
        const waiter = this._hostReceipts.get(opId);
        if (waiter) waiter.sent = true;
        while (this._hostSent.size > 64) {
            const first = this._hostSent.keys().next().value;
            this._hostSent.delete(first);
        }
    }

    _finishHostReceipt(opId, receipt) {
        const waiter = this._hostReceipts.get(opId);
        if (!waiter) return false;
        if (waiter.timer) clearTimeout(waiter.timer);
        waiter.timer = null;
        waiter.noted = true;
        this._hostReceipts.delete(opId);
        this._hostSent.delete(opId);
        waiter.resolve(receipt);
        return true;
    }

    settleHostReceipts(status) {
        if (status === 'executed' || !HOST_RECEIPT_STATUSES.has(status)) return;
        this._hostSent.clear();
        for (const opId of [...this._hostReceipts.keys()]) {
            this._finishHostReceipt(opId, { opId, status, local: true, host: false, accepted: false });
        }
    }

    async fastSendInput(op) {
        const opId = op && op.opId ? String(op.opId) : '';
        if (!opId) return { ok: false, status: 'rejected', transport: null };
        const sess = this.session;
        const kvm = sess && sess.kvm;
        const gate = sess ? this._inputGateCheck(sess, sess.inputEpoch, kvm) : { ok: false, reason: 'session-replaced' };
        if (!gate.ok || !kvm || !kvm.input) {
            this._finishHostReceipt(opId, { opId, status: 'rejected', local: true, host: false, accepted: false });
            return { ok: false, status: 'rejected', reason: (gate && gate.reason) || 'no-input', transport: null };
        }
        if (op.tier === 'fast') {
            // Numbered command is the execution request, not a receipt
            // query. Sending the legacy input first would inject twice.
            if (typeof kvm.requestHostOp !== 'function') {
                this._finishHostReceipt(opId,{ opId, status: 'rejected', local: true, host: false, accepted: false });
                return {ok:false,status:'rejected',reason:'host-transport-unavailable',transport:null};
            }
            this._markHostOpSent(opId);
            const delivery = { uncertain: true };
            try {
                if (await kvm.requestHostOp(op, delivery) !== true) throw new Error('numbered-send-failed');
            } catch {
                this._finishHostReceipt(opId,{ opId, status: 'rejected', local: true, host: false, accepted: false });
                return {ok:false,status:'rejected',reason:'send-failed',transport:null,uncertain:delivery.uncertain};
            }
            return {ok:true,status:'SENT_UNCONFIRMED',transport:'SENT_UNCONFIRMED'};
        }
        // The ordinary channel carries no opId on the wire. A local
        // socket write cannot satisfy a host receipt, or be auto-replayed.
        const epoch = sess.inputEpoch;
        let sent;
        try {
            sent = await this._emitFastAction(kvm, op);
        } catch (e) {
            sent = { sendResult: e.sendResult, partial: e.partial };
        }
        if (!sent || sent.sendResult !== 'SENT_ACCEPTED') {
            this._finishHostReceipt(opId, { opId, status: 'rejected', local: true, host: false, accepted: false });
            const uncertain = !sent || sent.sendResult !== 'NOT_SENT_CLOSED' || !!(sent.partial && sent.partial.framesAccepted);
            return { ok: false, status: 'rejected', reason: 'send-failed', transport: null, uncertain };
        }
        this._finishHostReceipt(opId, null);
        if (this.session === sess && sess.state === 'live' && !sess.cancelled && !sess.inputCancelled && sess.inputEpoch === epoch) {
            this._touch(sess, 'effective-input');
        }
        return { ok: true, status: 'SENT_UNCONFIRMED', transport: 'SENT_UNCONFIRMED' };
    }

    async _emitFastAction(kvm, op) {
        const input = kvm.input;
        const x = Number.isFinite(Number(op.x)) ? Number(op.x) : 0;
        const y = Number.isFinite(Number(op.y)) ? Number(op.y) : 0;
        if (op.kind === 'click') return input.click(x, y);
        if (op.kind === 'wheel') {
            const wheel = normalizeWheel(op);
            if (!wheel.ok) throw new Error(wheel.code);
            if (typeof input.wheel !== 'function') throw new Error('wheel-unsupported');
            return input.wheel(x, y, wheel.delta);
        }
        if (op.kind === 'down') return input.down(0x02, x, y);
        if (op.kind === 'up') return input.up(0x04, x, y);
        if (op.kind === 'move') {
            const move = input.move(x, y);
            if (!move || move.status !== 'PENDING') {
                return { sendResult: move && move.status === 'DROPPED' ? 'NOT_SENT_CLOSED' : 'UNKNOWN_OUTCOME' };
            }
            const flushed = await input.flush();
            if (!flushed || flushed.moveId !== move.moveId) return { sendResult: 'UNKNOWN_OUTCOME' };
            if (!flushed.flushed) return { sendResult: 'NOT_SENT_CLOSED' };
            return flushed;
        }
        if (op.kind === 'key-down' || op.kind === 'key-up' || op.kind === 'key') {
            const kc = Number(op.code);
            if (!Number.isInteger(kc) || kc < 1 || kc > 255) throw new Error('bad-key');
            if (op.kind === 'key') return input.keyTap(kc);
            return input.key(op.kind === 'key-up' ? 1 : 0, kc);
        }
        throw new Error('bad-kind');
    }

    _closeSession(reason, sess = this.session, opts = {}) {
        if (!sess) return Promise.resolve(null);
        // 幂等：同一会话的关闭正在进行中时加入同一 promise；已关闭／已非
        // 当前会话的旧引用返回 null（不得关闭新会话）。
        if (sess._closePromise && this._closeInFlight === sess._closePromise) return sess._closePromise;
        if (this.session !== sess) return Promise.resolve(null);
        this.session = null; // synchronous state change first
        sess.state = 'closing';
        sess.cancelled = true; // P3：取消标志——在途回调看到后丢弃
        // MG-09 rework 3 (R3-02 + R3-08): T09 = cleanup started; remember
        // which session is being closed so the 409 session-closing detail
        // can name it.
        sess._timeline = sess._timeline || {};
        sess._timeline.T09 = monoMs();
        this._closingSess = sess;
        this._registerResourceFence(sess, reason);
        if (reason === 'open-timeout') sess._openTerminalReason = 'open-timeout';
        // P3（裁决 §五 Q4、§九 Q4）：会话中途撤销/权限撤销/目标会话
        // 断开时，立即停止剩余未发动作，不自动重放。队列任务在下一个
        // 动作边界看到本标志即停；已发出的动作不受影响、不重发。
        // MISC-1-R1（关闭清理链）：本标志还会让在途 combo 在下一个
        // dwell 边界受控释放修饰键后抛 INPUT_CANCELLED；随后
        // sess.kvm.close() 再调 input.abortCombo()＋releaseAllModifiers()
        // 全量扫尾（见 kvm.js KvmSession.close）。跨会话切换不存在
        // 旧队列残留：同一时刻只允许一个会话存在（_routeOpen 遇已
        // 有会话即 409），新会话建全新 inputQueue/inputQueueState。
        sess.inputCancelled = true;
        this.settleHostReceipts('interrupted');
        if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
        const manual = ['assistant-close','owner-close','user-disconnect','local-kill','owner-remote-kill'].includes(reason);
        if (manual) {
            if (this._manualStops.size >= 256) this._manualStops.delete(this._manualStops.keys().next().value);
            this._manualStops.set(sess.id, {tokenId:sess.tokenId, at:monoMs()});
        }
        if (sess.fastStreamEnd) {
            sess.fastStreamEnd(manual ? 'USER_DISCONNECT' : 'SESSION_ENDED');
        }
        if (sess.fastSession && typeof sess.fastSession.disconnect === 'function') {
            try { sess.fastSession.disconnect(); } catch (e) { /* key release must not block close */ }
        }
        if (sess.snapshotControl && typeof sess.snapshotControl.disconnect === 'function') {
            try { sess.snapshotControl.disconnect(); } catch (e) { /* snapshot tier holds no fast subscription */ }
        }
        // MG-09 接线（裁决 §5.4）：关闭／撤销／替换正在 opening 的会话
        // 时，中止其在途 kvm.connect——AbortController 一 abort，kvm 层
        // 即 destroy 在途 HTTP/WS 请求并回收已建通道（不是只让上层提前
        // 返回）。已结算的 controller 再 abort 为无操作。期限定时器一
        // 并清除，避免关闭后误触。
        if (sess._openController) {
            try {
                const e = new Error('CONNECT_ABORTED: session closed during open');
                e.name = 'AbortError'; e.code = reason === 'open-timeout' ? 'OPEN_TIMEOUT' : 'CONNECT_ABORTED';
                sess._openController.abort(e);
            } catch (e) {}
        }
        if (sess._openDeadlineTimer) { clearTimeout(sess._openDeadlineTimer); sess._openDeadlineTimer = null; }
        // GAP-A (U-4, ruling §4.3–§4.4 + contract §1.2 state table):
        // close does NOT bump inputEpoch — the table fixes the epoch at
        // its queue-clear value when the session closes. Invalidation of
        // in-flight work comes from cancelled=true + inputCancelled=true
        // + this.session=null above: every gate check after this point
        // fails on session identity or cancellation before it can emit.
        // (The old code bumped the epoch here as well; that bump was
        // redundant for the gate and contradicted the §4.4 table, so it
        // is removed. NOTE: contract §8.5's sentence "队列清理与会话关闭
        // 均递增 inputEpoch" conflicts with the §1.2/§4.4 table on this
        // point. GAP-D DISPOSITION (2026-12-05): the ruling governs —
        // §4.4 table prevails, close does NOT bump inputEpoch; a contract
        // §8.5 errata is proposed in GAP-D-REPORT.md §3 item D-1.)
        if (sess.inputQueueState && sess.inputQueueJobs) {
            const pending = sess.inputQueueJobs.filter((j) => !j.started && !j.cancelled).length;
            if (pending > 0) {
                this.audit.append('input-queue-cancelled', { sessionId: sess.id, reason, pending, sent: sess.inputQueueState.sent, dropped: sess.inputQueueState.dropped });
            }
        }
        const p = (async () => {
            // 先让出一个微任务：保证下方的 _closePromise/_closeInFlight
            // 赋值在异步体到达 finally 之前完成（否则无 kvm 的快路径会
            // 在赋值前同步跑完 finally，造成守卫误留）。
            await Promise.resolve();
            try {
                // ③ kvm.close() 5 秒有界等待（超时不阻塞关闭）+ R3-02 围栏
                // 确定。close() 的结算结果决定围栏状态；迟到结算（竞速
                // 超时后才到）由 _noteLateCloseSettled 另行升级围栏。
                let closeOutcome = 'no-kvm';
                let closeError = null;
                if (sess.kvm) {
                    let closeP;
                    try { closeP = Promise.resolve(sess.kvm.close()); }
                    catch (e) { closeP = Promise.reject(e); } // F02: synchronous throw joins the same settlement path
                    if (closeP && typeof closeP.then === 'function') {
                        // Attach BEFORE the race so no settlement is missed:
                        // a late settlement still upgrades the fence.
                        closeP.then(
                            () => this._noteLateCloseSettled(sess, 'resolved', null),
                            (e) => this._noteLateCloseSettled(sess, 'rejected', e),
                        );
                    }
                    try {
                        closeOutcome = await Promise.race([
                            Promise.resolve(closeP).then(() => 'resolved', (e) => { closeError = e; return 'rejected'; }),
                            sleep(this.cfg.closeTimeoutMs).then(() => 'timeout'),
                        ]);
                    } catch (e) { closeOutcome = 'rejected'; closeError = e; }
                }
                // MG-09 rework 3 (R3-08): T10 = cleanup settled.
                sess._timeline.T10 = monoMs();
                // MG-09 rework 3 (R3-02): determine the fence for this
                // opening's old resource (T11 when RELEASED/FENCED).
                this._determineFence(sess, reason, closeOutcome, closeError);
                // ④ 撤销 observe 令牌。
                if (sess.observeTokenId) { try { this.tokens.revoke(sess.observeTokenId); } catch (e) {} }
                // ⑤ replay.close。
                let rec = null;
                if (sess.replay) {
                    try { rec = sess.replay.close(reason, { ...sess.counters }); } catch (e) { rec = null; }
                }
                // ⑥ 审计 session-closed（原有字段保留，P3 只加字段）。
                this.audit.append('session-closed', {
                    sessionId: sess.id, nodeId: sess.nodeId, reason,
                    generation: sess.generation ?? null,
                    transportHealth: sess.transportHealth ?? 'UNKNOWN',
                    desktopHealth: sess.desktopHealth ?? 'UNKNOWN',
                    openedAt: sess.openedAt, closedAt: Date.now(),
                    counters: { ...sess.counters },
                    closeAnchor: rec ? rec.closeAnchor : null,
                    replayIncomplete: rec ? rec.incomplete : null,
                });
                // ⑧ 恢复退避记账（先记账，再算重连建议）与 _lastClosed。
                // 单一记账点：同一关闭事件只记一次（_routeOpen 不得另行
                // 再记，否则一次失败会被算成两次、退避档位错位）。
                // countRecovery=false 用于非传输失败的 open-failed（如凭据
                // ／回放创建失败），不得计入健康失败。
                const countRecovery = opts.countRecovery !== false;
                if (countRecovery && HEALTH_FAILURE_REASONS.has(reason)) this._recordHealthFailure(sess.nodeId, reason);
                this._lastClosed = {
                    sessionId: sess.id, nodeId: sess.nodeId, generation: sess.generation ?? null,
                    reason, closedAt: Date.now(),
                    reconnect: this._reconnectAdvice(sess.nodeId, reason),
                };
                return rec;
            } catch (e) {
                // 关闭流程本身不得抛错（调用方多为 _tick 的 .catch(() => {})；
                // 仍保底返回 null）。
                return null;
            } finally {
                // ⑦ 清除关闭在途守卫。
                if (this._closeInFlight === p) this._closeInFlight = null;
                if (this._closingSess === sess) this._closingSess = null;
                // The slot is free only after cleanup settles. Promote the
                // oldest queued waiter for this node as a retry hint (never a
                // permission): all gates run again on its next open.
                try { this._openQueue.release(sess.nodeId, monoMs()); } catch (e) {}
            }
        })();
        sess._closePromise = p;
        this._closeInFlight = p;
        return p;
    }
}

// ---------- boot ----------
if (require.main === module) {
    const cfg = loadConfig();
    const bridge = new Bridge(cfg);
    bridge.start();
    const shutdown = async () => { try { await bridge.stop(); } catch (e) {} process.exit(0); };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

module.exports = { Bridge, VERSION, isApprovedCombo, APPROVED_COMBOS, COMBO_POLICY_VERSION };
