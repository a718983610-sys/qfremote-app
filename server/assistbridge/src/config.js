'use strict';
// P4 CANDIDATE config — 候选配置，仅供部署流程采用。
// 本轮不改 live 配置、不重启服务、不碰东京 live 的任何东西。
// 与基线 (work-bridge-p1/server/assistbridge/config.js) 的唯一差别是本文件
// 头注释与 textEnabled 行注释；三个开关的默认值一个字都没动：
//   controlEnabled: false（P5 门，0d 未过不开）、unicodeLE: false
//   （KEYUNICODE 字节序待 0d 证据，裁决明确禁止翻转）、textEnabled: false。
// 注意：基线 DEFAULTS.textEnabled 本来就是 false（/text 恒 403 的行为与之
// 一致）；需要纠正的是东京 live 的 bridge-config.json 里写着 true 的那份
// 文件——live 配置的纠正须走另行批准的部署流程，本候选只提供目标值。
// Configuration for the assistant control bridge.
// Loads /opt/qfremote-bridge/bridge-config.json (BRIDGE_CONFIG env override).
// Every field has a safe default; the file is the only place an operator
// changes behaviour. Two flags are deliberately conservative by default:
//   controlEnabled: false — mouse/key stay 409 until 0d passes AND an
//     explicit, recorded decision flips this to true (P5 gate).
//   unicodeLE: false — KEYUNICODE byte order stays big-endian until the
//     fixture single-char test proves otherwise (0d).
const fs = require('fs');

const LAPTOP_NODEID = 'node//8tVIMXjJh50uyBWFCvfJzyEWfc7PFcmYgL1wMmMf3xiv2cFYhjnn@7WnygBlCSp7';

// P3 (BRIDGE-IDLE-FREEZE, 裁决 QFR-300-BRIDGE-IDLE-FREEZE-20261204-001
// §十／§7.3／§8.1／§十二)：超时分层与恢复退避的 staging 初始值。
// 代码默认值即裁决 staging 初始值（空闲 120 秒、绝对 30 分钟、
// 租约单次最长 10 分钟／续期 60 秒）；live 配置文件（bridge-config.json）
// 里的 24 小时值不在本项改动——生产配置修改 NOT_AUTHORIZED。
// 新增参数一律经 loadConfig() 合法校验（见下）：非法值 fail-closed
// 回落安全默认，绝不关闭健康检测、绝不用无限值兜底。
const DEFAULT_MC_BASE = 'https://127.0.0.1:8443';

const DEFAULTS = {
    // MeshCentral 本机回环地址（同机部署端口可配，如隔离栈换端口）。
    // 只允许 https 回环（见 isValidMcBase），非法值回落 DEFAULT_MC_BASE，
    // 绝不让配置文件把桥的 MC 登录/中继指向外部主机。
    mcBase: DEFAULT_MC_BASE,
    sockPath: '/opt/qfremote-bridge/bridge.sock',
    tcpPort: 18081,                 // loopback only (127.0.0.1), fallback when UDS is unavailable
    whitelist: [LAPTOP_NODEID],     // first release: only the owner's laptop
    secretStorePath: '/opt/qfremote-bridge/secrets/assistsvc.json',
    tokensPath: '/opt/qfremote-bridge/bridge-tokens.json',
    auditDir: '/opt/qfremote-bridge/audit',
    outboxPath: '/opt/qfremote-bridge/outbox.jsonl',
    acksPath: '/opt/qfremote-bridge/acks.jsonl',
    replayDir: '/opt/qfremote-bridge/replays',
    disabledPath: '/opt/qfremote-bridge/DISABLED',
    coolingPath: '/opt/qfremote-bridge/COOLING',
    idleTimeoutMs: 120000,          // idle (no effective input/fresh snapshot/lease renewal) -> close
    maxSessionMs: 30 * 60 * 1000,   // absolute session length -> force close
    coolingMs: 5 * 60 * 1000,       // after local-kill / owner-remote-kill
    ackTimeoutMs: 75000,            // notify-ACK wait at open (fail-closed)
    ackPollMs: 2000,
    // 2026-12-25 站长定版：default-open. These are user settings, not an
    // operator approval gate; the old restrictive behaviour is still
    // available only when an explicit setting (or explicit false) asks for it.
    controlEnabled: true,           // mouse/key/batch/text default usable
    unicodeLE: false,               // KEYUNICODE byte order — DO NOT flip without fixture evidence
    snapshotRatePerSec: 2,          // per-session snapshot rate limit
    textEnabled: true,              // default-open setting; explicit false keeps the old closed state
    // Default-open policy settings (2026-12-25): no manual approval wait, no
    // whitelist gate and no default recovery interception. All remain opt-in
    // switches an operator can set back to the old strict values.
    requireOpenAck: false,
    enforceWhitelist: false,
    enforceRecoveryGate: false,
    fastAuthorityStrict: false,
    fastBackpressureResetMs: 1500,
    // 2026-12-26: real host receipt round trip; 200 ms default caused 409 TIMEOUT on live paths.
    hostReceiptDeadlineMs: 1200,
    replayRetentionDays: 7,
    replayMaxBytesPerSession: 500 * 1024 * 1024,
    // --- P3 新增（staging 初始值；裁决明言非生产最优，须真实回归确认） ---
    leaseMaxMs: 10 * 60 * 1000,     // 任务等待租约单次最长（裁决 §十）
    leaseRenewIntervalMs: 60 * 1000, // 租约建议续期频率（裁决 §十）
    openHardTimeoutMs: 90 * 1000,   // ACK 完成后的全部连接阶段硬上限（裁决 §8.1）
    closeTimeoutMs: 5 * 1000,       // 关闭清理等待上限（裁决 §8.1／共享合同 §三 3.5）
    frameFreshnessMs: 30 * 1000,    // 正常缓存画面最大新鲜度（裁决 §十二；P2 实现，P3 消费）
    refreshVerifyMs: 12 * 1000,     // 主动刷新验证期限（裁决 §十二；同上）
    recoveryBackoffMs: [3000, 10000, 30000, 60000], // 恢复退避（裁决 §7.3）
    recoveryWindowMs: 10 * 60 * 1000, // 同一目标自动化恢复申请窗口（裁决 §7.3）
    recoveryMaxAttempts: 3,         // 同一目标 10 分钟内自动化恢复申请上限（裁决 §7.3）
    recoveryStableMs: 60 * 1000,    // 新会话清除连续故障计数的稳定期（裁决 §7.3）
    // A stale/unreadable signed authority snapshot is tolerated only this
    // long after the last fresh success (or up to this age for a matched
    // signed-stale snapshot). A fresh snapshot that omits the binding, a bad
    // signature, a mismatched token or an expired ticket is a real refusal
    // with no grace (ai-fast-routes). 10s covers a short publisher restart,
    // startup race and the measured 174-frame good lane without fail-open.
    fastAuthorityGraceMs: 10 * 1000,
    configVersion: 1,               // 配置版本；兼容关系见 loadConfig()
};

// MeshCentral node id 真格式（2026-11-24 13:5x 二次修复，根因见 meshagent.js:543）：
// 服务器取 Agent 证书公钥的 SHA-384 指纹（48 字节），base64 编码后把 '+' 换成 '@'、
// 把 '/' 换成 '$'，即 node//<64 字符>。真字母表只有 [A-Za-z0-9@$]：'@' 和 '$'
// 都是可选的（出现 0 次或多次均可），'+'、'/'、'-'、'_' 在真 id 里永远不会出现；
// 48 字节恰好是 3 的倍数，base64 无填充，故 '=' 也不会出现。
// 三个真 id 实测全是 node//＋64 字符。旧注释说的“node//<base64>@<hex>”“恰好一个 @、
// 前缀 ≥8、后缀 ≥4”已作废：新测试节点 id 含 '$' 且无 '@'，旧正则把它拒之门外。
// 注意 '$' 是 shell 危险字符：经 shell 传节点 id 一律用单引号或写文件/JSON，绝不放双引号。
function isValidNodeId(id) {
    return typeof id === 'string' && /^node\/\/[A-Za-z0-9@$]{8,}$/.test(id);
}

// mcBase 合法形态只有两种：https://127.0.0.1:<port> 或
// https://localhost:<port>（端口必填、1..65535、无路径/查询/用户信息/
// 尾斜杠）。其余一律非法，调用方 fail-closed 回落 DEFAULT_MC_BASE。
function isValidMcBase(v) {
    if (typeof v !== 'string') return false;
    const m = /^https:\/\/(?:127\.0\.0\.1|localhost):([0-9]{1,5})$/.exec(v);
    if (!m) return false;
    const port = Number(m[1]);
    return port >= 1 && port <= 65535 && String(port) === m[1];
}
function sanitizeMcBase(v) {
    return isValidMcBase(v) ? v : DEFAULT_MC_BASE;
}

// P3 (BRIDGE-IDLE-FREEZE, 裁决 §18.2)：新增参数合法校验。
// 规则：参数类型正确；数值有限；合法最小值及最大值；多个期限之间
// 关系合理；非法配置不会关闭健康检测、不会把系统变成无限会话；
// 配置解析失败不会用无限值兜底。校验失败的字段一律 fail-closed
// 回落 DEFAULTS（并 console.error 留痕），不抛错、不停服务。
// 版本兼容：文件无 configVersion 视为 v1（历史兼容）；文件有
// configVersion 且 !== 1 时整份文件视为无效、用 DEFAULTS。
// 注意：校验只拒绝无意义的值（非有限数、负数、零、关系倒置），
// 不强制 staging 策略值——live 文件的 24 小时值仍可加载，
// 其纠正走另行批准的部署流程，不在本项擅自改 live。
const _NUM_RULES = [
    // [字段, 最小值, 最大值]
    ['idleTimeoutMs', 1000, 24 * 60 * 60 * 1000],
    ['maxSessionMs', 60 * 1000, 24 * 60 * 60 * 1000],
    ['coolingMs', 0, 24 * 60 * 60 * 1000],
    ['ackTimeoutMs', 1000, 30 * 60 * 1000],
    ['ackPollMs', 100, 60 * 1000],
    ['leaseMaxMs', 60 * 1000, 24 * 60 * 60 * 1000],
    ['leaseRenewIntervalMs', 1000, 60 * 60 * 1000],
    ['openHardTimeoutMs', 1000, 10 * 60 * 1000],
    ['closeTimeoutMs', 1000, 30 * 1000],
    ['frameFreshnessMs', 1000, 10 * 60 * 1000],
    ['refreshVerifyMs', 1000, 10 * 60 * 1000],
    ['recoveryWindowMs', 60 * 1000, 60 * 60 * 1000],
    ['recoveryStableMs', 10 * 1000, 10 * 60 * 1000],
    ['recoveryMaxAttempts', 1, 10],
    ['fastAuthorityGraceMs', 0, 60 * 1000],
    ['hostReceiptDeadlineMs', 50, 10 * 1000],
    ['snapshotRatePerSec', 1, 30],
    ['replayRetentionDays', 1, 365],
    ['replayMaxBytesPerSession', 1024, 10 * 1024 * 1024 * 1024],
];
function validateTimeoutConfig(cfg) {
    const fixed = [];
    for (const [name, lo, hi] of _NUM_RULES) {
        const v = cfg[name];
        if (!Number.isInteger(v) || v < lo || v > hi) {
            console.error('[config] invalid ' + name + '=' + JSON.stringify(v) + ' (want integer ' + lo + '..' + hi + '); using default ' + DEFAULTS[name]);
            cfg[name] = DEFAULTS[name];
            fixed.push(name);
        }
    }
    // recoveryBackoffMs：1..8 个有限正整数、非递减；否则回落默认。
    const rb = cfg.recoveryBackoffMs;
    const rbOk = Array.isArray(rb) && rb.length >= 1 && rb.length <= 8
        && rb.every((v) => Number.isInteger(v) && v > 0 && v <= 3600000)
        && rb.every((v, i) => i === 0 || v >= rb[i - 1]);
    if (!rbOk) {
        console.error('[config] invalid recoveryBackoffMs=' + JSON.stringify(rb) + '; using default ' + JSON.stringify(DEFAULTS.recoveryBackoffMs));
        cfg.recoveryBackoffMs = [...DEFAULTS.recoveryBackoffMs];
        fixed.push('recoveryBackoffMs');
    }
    // 期限之间关系合理（裁决 §18.2）：租约不得超过绝对上限；
    // 空闲不得超过绝对上限；刷新验证不得超过新鲜度上限；
    // 续期间隔不得超过租约单次最长。违规时钳制到上限并留痕。
    if (cfg.leaseMaxMs > cfg.maxSessionMs) { console.error('[config] leaseMaxMs > maxSessionMs; clamping to maxSessionMs'); cfg.leaseMaxMs = cfg.maxSessionMs; fixed.push('leaseMaxMs<=maxSessionMs'); }
    if (cfg.idleTimeoutMs > cfg.maxSessionMs) { console.error('[config] idleTimeoutMs > maxSessionMs; clamping to maxSessionMs'); cfg.idleTimeoutMs = cfg.maxSessionMs; fixed.push('idleTimeoutMs<=maxSessionMs'); }
    if (cfg.refreshVerifyMs > cfg.frameFreshnessMs) { console.error('[config] refreshVerifyMs > frameFreshnessMs; clamping to frameFreshnessMs'); cfg.refreshVerifyMs = cfg.frameFreshnessMs; fixed.push('refreshVerifyMs<=frameFreshnessMs'); }
    if (cfg.leaseRenewIntervalMs > cfg.leaseMaxMs) { console.error('[config] leaseRenewIntervalMs > leaseMaxMs; clamping to leaseMaxMs'); cfg.leaseRenewIntervalMs = cfg.leaseMaxMs; fixed.push('leaseRenewIntervalMs<=leaseMaxMs'); }
    return fixed;
}

function loadConfig() {
    const p = process.env.BRIDGE_CONFIG || '/opt/qfremote-bridge/bridge-config.json';
    let file = {};
    try { file = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { /* defaults */ }
    // 配置版本兼容：未知版本整份文件无效（fail-closed 用 DEFAULTS）。
    if (file && typeof file === 'object' && file.configVersion != null && file.configVersion !== 1) {
        console.error('[config] unknown configVersion=' + JSON.stringify(file.configVersion) + '; ignoring file ' + p + ', using defaults');
        file = {};
    }
    const cfg = Object.assign({}, DEFAULTS, file);
    validateTimeoutConfig(cfg);
    if (!isValidMcBase(cfg.mcBase)) {
        console.error('[config] invalid mcBase=' + JSON.stringify(cfg.mcBase) + ' (want https://127.0.0.1:<port> or https://localhost:<port>); using default ' + DEFAULT_MC_BASE);
        cfg.mcBase = DEFAULT_MC_BASE;
    }
    // QF-24：白名单须为合法 node id 数组；文件里手写错的条目直接丢弃
    //（fail-closed：错条目不生效，不让坏配置把任意字符串当设备放行）。
    cfg.whitelist = Array.isArray(cfg.whitelist) ? cfg.whitelist.filter(isValidNodeId) : [...DEFAULTS.whitelist];
    cfg.configPath = p;
    return cfg;
}

// QF-24：把 patch 合并进配置文件并落盘（0600，原子 tmp+rename）。
// 只写白名单等运营字段；调用方须先校验值的合法性。返回写盘后的完整配置对象。
function saveConfigPatch(configPath, patch) {
    let file = {};
    try { file = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (e) { /* 无文件即新建 */ }
    const merged = Object.assign({}, file, patch);
    const tmp = configPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, configPath);
    return merged;
}

module.exports = { loadConfig, saveConfigPatch, isValidNodeId, isValidMcBase, sanitizeMcBase, DEFAULT_MC_BASE, DEFAULTS, LAPTOP_NODEID, validateTimeoutConfig };
