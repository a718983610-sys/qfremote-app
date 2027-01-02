'use strict';
/*
 * QFRemote 账号自助服务核心（⑥自助改密删号，2026-12-13 隔离实现）
 * ================================================================
 * 纯逻辑 + 依赖注入，零第三方依赖；不直接碰账号库/生产数据。
 * 真实副作用全部经 deps 注入（验密、设密、会话失效、账号清除），
 * 夹具测试用假 deps，生产接线见 server.js accountSelfService 段。
 *
 * 自助改密：旧密校验 → 新密强度 → 设密（salt/hash，口径同申诉改密
 *   spool 通道）→ 全部会话失效（须重登）→ 审计。失败限流：
 *   同账号+IP 5 次失败锁 1 小时（与 verify-password 现行口径一致）。
 * 自助删号：密码 + 输入「注销」二次确认 → 15 天冷静期（可由已核验的
 *   主动登录撤销）→ 到期执行数据处置清单 → 审计留痕。执行器缺失时
 *   fail-closed：只记 NOT_RUN，绝不假报已删。已写入的 executeAfter
 *   不因常量改值而被改写。生产删除仍要 QFEXT_ACCOUNT_DELETE_EXECUTE=1。
 * 密码原文绝不落盘、绝不进审计/状态文件。
 */
const { createDeletionJournal } = require('./account-deletion-journal.cjs');
const crypto = require('crypto');

const COOLING_MS_DEFAULT = 15 * 24 * 3600000; // 冷静期 15 天。只作用于新申请。
const FAIL_LIMIT = 5;
const LOCK_MS = 3600000;
const PROD_SETPASS_TIMEOUT_MS = 90000;
// 依赖阶段硬超时：真实定时器，默认 150s，必须大于生产设密 90s。
// 到点时如果还没开始设密：回报“密码没有改”，并且不放锁，直到这次依赖真正结束。
// 如果设密已经开始：不报“无法确认”，等设密的真实结果再回报。伪造 now() 不能抢走锁。
const DEFAULT_DEP_TIMEOUT_MS = 150000;

const PUBLIC_SESSION_ID_FIELDS = [
  'uniqueSessionIds',
  'revokedXidIds',
  'xidIds',
  'extSessionIds',
  'sessionIds',
  'webPushIds',
  'wsIds',
  'closedWsIds',
  'channels',
];

function resolveDepTimeoutMs(opts) {
  const requested = Number(opts && opts.depTimeoutMs);
  if (Number.isFinite(requested) && requested > 0 &&
      (opts.allowShortDepTimeoutForTest === true || requested > PROD_SETPASS_TIMEOUT_MS)) {
    return requested;
  }
  return DEFAULT_DEP_TIMEOUT_MS;
}

function redactSessionIds(sessions) {
  if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) return sessions;
  const out = Object.assign({}, sessions);
  for (const field of PUBLIC_SESSION_ID_FIELDS) delete out[field];
  return out;
}

// 新密码强度（与注册口径对齐并加固：注册仅 8–64 位，见
// server/register/server.js validatePasswordInput）
function validateNewPassword(pw, pw2, username, oldPw) {
  pw = String(pw || ''); pw2 = String(pw2 || '');
  if (pw !== pw2) return { ok: false, code: 'PASSWORD_MISMATCH', msg: '两次输入的新密码不一致，请检查后重试。' };
  if (pw.length < 8) return { ok: false, code: 'PASSWORD_WEAK', msg: '新密码至少 8 位，请检查后重试。' };
  if (pw.length > 64) return { ok: false, code: 'PASSWORD_WEAK', msg: '新密码最多 64 位，请检查后重试。' };
  if (oldPw && pw === String(oldPw)) return { ok: false, code: 'PASSWORD_SAME', msg: '新密码不能与当前密码相同。' };
  if (username && pw.toLowerCase() === String(username).toLowerCase()) return { ok: false, code: 'PASSWORD_WEAK', msg: '新密码不能与账号相同。' };
  if (/^(.)\1+$/.test(pw)) return { ok: false, code: 'PASSWORD_WEAK', msg: '新密码不能全部由同一字符组成。' };
  const classes = (/[a-zA-Z]/.test(pw) ? 1 : 0) + (/[0-9]/.test(pw) ? 1 : 0) + (/[^a-zA-Z0-9]/.test(pw) ? 1 : 0);
  if (classes < 2 && pw.length < 12) return { ok: false, code: 'PASSWORD_WEAK', msg: '新密码须包含字母与数字（或长度至少 12 位）。' };
  return { ok: true };
}

// 删号数据处置清单（到期执行时逐项跑 deps.steps 同名函数；
// 缺失步骤记 NOT_RUN，不冒充完成。retain 类为依法/财务留存，不删。）
const DELETION_CHECKLIST = [
  { id: 'fence-account', label: '锁定本次注册身份并停止新会话、发钥和数据写入', kind: 'purge' },
  { id: 'revoke-sessions', label: '撤销全部会话（xid/本站会话/在线连接）', kind: 'purge' },
  { id: 'revoke-api-keys', label: '作废并删除全部 API 密钥及轮换历史', kind: 'purge' },
  { id: 'revoke-automation', label: '撤销自动化密钥、授权、重连票据和待执行任务', kind: 'purge' },
  { id: 'unbind-devices', label: '解绑全部设备槽位（电脑/移动端）', kind: 'purge' },
  { id: 'void-entitlements', label: '作废/收回名下密钥与 Pro 权益、积分清零', kind: 'purge' },
  { id: 'delete-profile', label: '删除统一档案（昵称/头像/自定义主题图标）', kind: 'purge' },
  { id: 'delete-theme', label: '删除主题、图标和生成任务', kind: 'purge' },
  { id: 'delete-feedback', label: '删除有账号归属的反馈记录', kind: 'purge' },
  { id: 'delete-unattributed-feedback', label: '核对并清除其他反馈系统的本人记录', kind: 'purge' },
  { id: 'delete-owned-files', label: '删除暂存文件内容和全部索引', kind: 'purge' },
  { id: 'clear-registration', label: '清除本次注册台账', kind: 'purge' },
  { id: 'clear-freeze-bans', label: '清除本人冻结、封禁和判定缓存残留', kind: 'purge' },
  { id: 'detach-retained', label: '解除许可历史、订单和审计中的本人关联', kind: 'purge' },
  { id: 'delete-social', label: '删除好友关系与论坛个人资料及本人内容', kind: 'purge' },
  { id: 'device-fingerprint', label: '删除本人设备指纹关联（共享/改绑保留他人）', kind: 'purge' },
  { id: 'delete-account', label: '删除控制台账号本体（不封禁）', kind: 'purge' },
  { id: 'retain-orders', label: '订单/支付记录依法留存（与账号解绑标识）', kind: 'retain' },
  { id: 'retain-audit', label: '审计日志留痕（账号标识哈希化保留）', kind: 'retain' },
];

const CONFIRMABLE_WEB_DETAILS = new Set(['closed-and-restored', 'no-active-sessions', 'already-locked']);

function isWebPushConfirmed(wp) {
  if (!wp || typeof wp !== 'object' || Array.isArray(wp)) return false;
  if (wp.ok === false || wp.pushed !== true || wp.error) return false;
  return CONFIRMABLE_WEB_DETAILS.has(wp.detail);
}

function countKnownWebSessions(user) {
  if (!user || typeof user !== 'object' || Array.isArray(user)) return null;
  if (Array.isArray(user.wssessions)) return user.wssessions.length;
  if (Array.isArray(user.sessions)) return user.sessions.length;
  if (Number.isInteger(user.wscount) && user.wscount >= 0) return user.wscount;
  if (Number.isInteger(user.sessionCount) && user.sessionCount >= 0) return user.sessionCount;
  return null;
}

// 无在线会话时直接回 no-active-sessions，不要再做锁定位翻转。
// 会话数未知时仍走原锁定翻转。已锁定由调用方在这之前返回 already-locked。
function decideWebForceClose(user) {
  const count = countKnownWebSessions(user);
  if (count === 0) return { action: 'return', result: { pushed: true, detail: 'no-active-sessions' } };
  return { action: 'toggle-lock', reason: count == null ? 'unknown-session-count' : 'has-sessions' };
}

function buildInvalidationReceipt(input) {
  input = input || {};
  const ids = new Set();
  for (const id of Array.isArray(input.xidIds) ? input.xidIds : []) {
    if (typeof id === 'string' && id.trim()) ids.add('xid:' + id.trim());
  }
  for (const id of Array.isArray(input.extIds) ? input.extIds : []) {
    if (typeof id === 'string' && id.trim()) ids.add('ext:' + id.trim());
  }
  const uniqueSessionIds = [...ids].sort();
  const webPush = input.webPush && typeof input.webPush === 'object' ? input.webPush : {};
  return {
    uniqueSessionIds,
    revokedCount: uniqueSessionIds.length,
    allRevoked: isWebPushConfirmed(webPush),
    webPush,
  };
}

// Use elapsed time for this boot, including ext restarts. A new OS boot must
// establish its own epoch from server time. This clock is deletion-only.
function deletionClock(opts) {
  const wall = typeof opts.now === 'function' ? opts.now : Date.now;
  const elapsed = typeof opts.monotonicNow === 'function' ? opts.monotonicNow :
    (opts.now ? null : () => Number(process.hrtime.bigint() / 1000000n));
  const valid = t => Number.isSafeInteger(t) && t > 0 && Number.isFinite(new Date(t).getTime());
  const fs = require('node:fs');
  const path = require('node:path');
  let anchor;
  function loadAnchor() {
    const sample = { wall: wall(), elapsed: elapsed() };
    if (!valid(sample.wall) || !Number.isSafeInteger(sample.elapsed) || sample.elapsed < 0) return null;
    if (!opts.dataDir) return sample;
    const boot = opts.bootId || fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(boot)) return null;
    const file = path.join(opts.dataDir, 'account-deletion-clock.' + boot + '.json');
    fs.mkdirSync(opts.dataDir, { recursive: true });
    if (!fs.existsSync(file)) {
      const tmp = file + '.' + crypto.randomUUID();
      try {
        fs.writeFileSync(tmp, JSON.stringify(sample), { flag: 'wx', mode: 0o600 });
        // Publish once without replacing another process's epoch.
        fs.linkSync(tmp, file);
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
      finally { try { fs.unlinkSync(tmp); } catch {} }
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const clock = () => {
    try {
      if (!elapsed) { const t = wall(); return valid(t) ? t : 0; }
      anchor ||= loadAnchor();
      const offset = elapsed();
      if (!valid(anchor?.wall) || !Number.isSafeInteger(anchor.elapsed) || anchor.elapsed < 0 ||
          !Number.isSafeInteger(offset) || offset < anchor.elapsed) return 0;
      const t = anchor.wall + (offset - anchor.elapsed);
      return valid(t) ? t : 0;
    } catch { return 0; }
  };
  clock.bootId = opts.bootId || null;
  return clock;
}
const badClock = () => ({ ok: false, code: 'DELETION_CLOCK_UNAVAILABLE', msg: '暂时无法核对注销时间，请稍后再试。' });

function createAccountSelfService(opts) {
  opts = opts || {};
  const dataDir = opts.dataDir || null;
  const audit = typeof opts.audit === 'function' ? opts.audit : () => {};
  const coolingMs = Number(opts.coolingMs) > 0 ? Number(opts.coolingMs) : COOLING_MS_DEFAULT;
  const nowFn = deletionClock(opts);

  const journal = createDeletionJournal({ dataDir, now: nowFn, audit, items: DELETION_CHECKLIST,
    resolveSubject: opts.resolveSubject });
  const unavailable = () => ({ ok: false, code: 'IO', msg: '暂时无法核对注销状态，请稍后再试。' });
  function storageAvailable() {
    try { journal.snapshot(); return true; } catch { return false; }
  }

  // 失败限流（内存，口径同 licVerifyHit：5 次锁 1 小时）
  const failState = new Map();
  function locked(key, now) {
    const s = failState.get(key);
    return !!(s && s.lockedUntil > now);
  }
  function hit(key, ok, now) {
    let s = failState.get(key);
    if (!s) { s = { fails: 0, lockedUntil: 0 }; failState.set(key, s); }
    if (s.lockedUntil > now) return true;
    if (ok) { s.fails = 0; return false; }
    s.fails += 1;
    if (s.fails >= FAIL_LIMIT) { s.lockedUntil = now + LOCK_MS; s.fails = 0; return true; }
    return false;
  }

  // 并发改密互斥。第一请求还在 Map 里时，第二请求一律 CONCURRENT_CHANGE。
  // 依赖挂起只由注入的定时器（生产是 setTimeout）打断，默认 150 秒。
  const scheduleTimeout = typeof opts.scheduleTimeout === 'function'
    ? opts.scheduleTimeout
    : (fn, ms) => setTimeout(fn, ms);
  const clearScheduled = typeof opts.clearScheduledTimeout === 'function'
    ? opts.clearScheduledTimeout
    : (handle) => clearTimeout(handle);
  const depTimeoutMs = resolveDepTimeoutMs(opts);
  const inFlightChange = new Map();

  function extractDeduplicatedCount(sessions) {
    const idFields = [
      'uniqueSessionIds',
      'revokedXidIds', 'xidIds',
      'extSessionIds', 'sessionIds',
      'webPushIds', 'wsIds', 'closedWsIds',
    ];
    let hasIdList = false;
    const uniqueIds = new Set();
    for (const field of idFields) {
      if (Array.isArray(sessions[field])) {
        hasIdList = true;
        for (const id of sessions[field]) {
          if (typeof id === 'string' && id.trim()) uniqueIds.add(id.trim());
        }
      }
    }
    if (sessions.channels && typeof sessions.channels === 'object' && !Array.isArray(sessions.channels)) {
      for (const ch of Object.values(sessions.channels)) {
        if (Array.isArray(ch)) {
          hasIdList = true;
          for (const id of ch) {
            if (typeof id === 'string' && id.trim()) uniqueIds.add(id.trim());
          }
        }
      }
    }
    if (hasIdList) {
      return { hasCount: true, count: uniqueIds.size, deduplicated: true };
    }
    const directFields = ['revokedCount', 'count', 'revoked'];
    for (const k of directFields) {
      if (typeof sessions[k] === 'number' && Number.isInteger(sessions[k]) && sessions[k] >= 0) {
        return { hasCount: true, count: sessions[k], deduplicated: false };
      }
    }
    const detailFields = ['revokedXids', 'extSessionsCleared', 'closedWs'];
    const counts = [];
    for (const k of detailFields) {
      if (typeof sessions[k] === 'number' && Number.isInteger(sessions[k]) && sessions[k] >= 0) {
        counts.push(sessions[k]);
      }
    }
    // 没有会话 id 时取三路最大值，禁止把同一会话加三次。
    // 这只是数值封顶，没有 id 集合，不能标成已去重。
    if (counts.length) return { hasCount: true, count: Math.max(...counts), deduplicated: false };
    return { hasCount: false, count: null, deduplicated: false };
  }

  function evaluateSessionsRevoked(sessions) {
    if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) {
      return { confirmed: false, revokedCount: null, zeroOtherSessions: false, deduplicated: false };
    }
    if (sessions.error || sessions.ok === false || sessions.allRevoked === false) {
      return { confirmed: false, revokedCount: null, zeroOtherSessions: false, deduplicated: false };
    }
    const cnt = extractDeduplicatedCount(sessions);
    if (Array.isArray(sessions.uniqueSessionIds) && Number.isInteger(sessions.revokedCount) && sessions.revokedCount >= 0) {
      const listed = new Set();
      for (const id of sessions.uniqueSessionIds) {
        if (typeof id === 'string' && id.trim()) listed.add(id.trim());
      }
      if (listed.size !== sessions.revokedCount) {
        return { confirmed: false, revokedCount: null, zeroOtherSessions: false, unverifiable: true, deduplicated: cnt.deduplicated };
      }
    }
    const hasWebPush = Object.prototype.hasOwnProperty.call(sessions, 'webPush') && sessions.webPush !== undefined;
    const webPushOk = hasWebPush ? isWebPushConfirmed(sessions.webPush) : false;
    if (hasWebPush && !webPushOk) {
      return { confirmed: false, revokedCount: cnt.count, zeroOtherSessions: false, deduplicated: cnt.deduplicated };
    }
    const channelConfirmed = webPushOk || sessions.allRevoked === true;
    if (!channelConfirmed || !cnt.hasCount) {
      return { confirmed: false, revokedCount: cnt.count, zeroOtherSessions: false, deduplicated: cnt.deduplicated };
    }
    return {
      confirmed: true,
      revokedCount: cnt.count,
      zeroOtherSessions: cnt.count === 0,
      deduplicated: cnt.deduplicated,
    };
  }

  // ---- 自助改密 ----
  // deps: verifyPassword(u,p)->bool, hashPassword(p)->{salt,hash},
  //       setPasswordHash(u,salt,hash)->{ok}, invalidateSessions(u)->summary
  async function changePassword(input, deps) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, code: 'VALIDATION', msg: '改密参数格式不正确。' };
    }
    const username = typeof input.username === 'string' ? input.username.trim().toLowerCase() : '';
    const ip = typeof input.ip === 'string' ? input.ip : '';
    const now = typeof opts.now === 'function' ? opts.now() : Date.now();
    const lockKey = 'cp:' + username + ':' + ip;
    if (!username) return { ok: false, code: 'VALIDATION', msg: '账号不能为空。' };
    if (typeof input.currentPassword !== 'string' || !input.currentPassword || input.currentPassword.length > 256) {
      return { ok: false, code: 'VALIDATION', msg: '请输入当前密码。' };
    }
    if (typeof input.newPassword !== 'string' || typeof input.newPassword2 !== 'string') {
      return { ok: false, code: 'VALIDATION', msg: '新密码参数格式不正确。' };
    }
    if (locked(lockKey, now)) {
      audit({ ev: 'account-change-password', username, ok: false, why: 'locked', ip });
      return { ok: false, code: 'VERIFY_LOCKED', msg: '失败次数过多，请 1 小时后再试。' };
    }
    const v = validateNewPassword(input.newPassword, input.newPassword2, username, input.currentPassword);
    if (!v.ok) return v; // 强度问题不计失败次数
    if (!deps || typeof deps.verifyPassword !== 'function' || typeof deps.hashPassword !== 'function' || typeof deps.setPasswordHash !== 'function') {
      audit({ ev: 'account-change-password', username, ok: false, why: 'setpass-unavailable', ip });
      return { ok: false, code: 'SETPASS_UNAVAILABLE', msg: '改密通道暂未开通，请稍后再试或联系站长。' };
    }
    const existingLock = inFlightChange.get(username);
    if (existingLock) {
      audit({ ev: 'account-change-password', username, ok: false, why: 'concurrent', ip });
      return { ok: false, code: 'CONCURRENT_CHANGE', msg: '正在处理该账号的改密请求，请稍后再试。' };
    }
    const lockToken = crypto.randomBytes(8).toString('hex');
    const lockEntry = { token: lockToken, acquiredAt: now, setpassStarted: false };
    inFlightChange.set(username, lockEntry);
    let timeoutHandle = null;
    let abandoned = false;
    let callerDone = false;
    let finishCaller = () => {};
    const outcome = new Promise((resolve) => { finishCaller = resolve; });
    const finish = (value) => {
      if (callerDone) return;
      callerDone = true;
      finishCaller(value);
    };
    const timeoutResult = () => ({
      ok: false,
      code: 'DEP_TIMEOUT',
      passwordChanged: false,
      confirmed: true,
      alarm: 'dep-timeout-before-setpass',
      lockHeld: true,
      msg: '改密依赖超时。密码没有被修改。这次校验结束前，不会接受同一账号的另一笔改密。',
    });
    const giveUp = () => abandoned === true;
    const releaseLock = () => {
      const cur = inFlightChange.get(username);
      if (cur && cur.token === lockToken) inFlightChange.delete(username);
    };
    const work = (async () => {
      let passwordChanged = false;
      try {
        let okOld = false;
        try {
          okOld = await deps.verifyPassword(username, input.currentPassword);
        } catch (e) {
          if (giveUp()) return;
          const rateLimited = hit(lockKey, false, now);
          audit({ ev: 'account-change-password', username, ok: false, why: 'verify-error', ip, rateLimited });
          finish({ ok: false, code: 'VERIFY_ERROR', passwordChanged: false, msg: '密码校验服务暂时不可用，请稍后再试。' });
          return;
        }
        if (giveUp()) return;
        if (!okOld) {
          hit(lockKey, false, now);
          audit({ ev: 'account-change-password', username, ok: false, why: 'bad-current', ip });
          finish({ ok: false, code: 'VERIFY_FAILED', passwordChanged: false, msg: '当前密码不正确，无法修改。' });
          return;
        }
        hit(lockKey, true, now);
        let saltHash;
        try { saltHash = await deps.hashPassword(input.newPassword); }
        catch (e) {
          if (giveUp()) return;
          finish({ ok: false, code: 'IO', passwordChanged: false, msg: '服务器暂时无法处理，请稍后再试。' });
          return;
        }
        if (giveUp()) return;
        lockEntry.setpassStarted = true;
        let setOut;
        try { setOut = await deps.setPasswordHash(username, saltHash.salt, saltHash.hash); }
        catch (e) { setOut = { ok: false }; }
        passwordChanged = !!(setOut && setOut.ok);
        const alarm = abandoned ? 'dep-timeout-during-setpass' : undefined;
        if (abandoned) {
          audit({ ev: 'account-change-password', username, ok: passwordChanged, why: 'dep-timeout-during-setpass', ip, passwordChanged });
        }
        if (!passwordChanged) {
          audit({ ev: 'account-change-password', username, ok: false, why: 'setpass-failed', ip });
          finish({
            ok: false,
            code: 'SETPASS_FAILED',
            passwordChanged: false,
            alarm,
            msg: '修改未成功，请稍后再试；如仍不成功，请联系站长。',
          });
          return;
        }
        let sessions = null;
        if (typeof deps.invalidateSessions === 'function') {
          try { sessions = await deps.invalidateSessions(username); } catch (e) { sessions = { error: String(e && e.message) }; }
        }
        const revokeEval = evaluateSessionsRevoked(sessions);
        const sessionsRevoked = revokeEval.confirmed;
        const publicSessions = redactSessionIds(sessions);
        audit({ ev: 'account-change-password', username, ok: true, ip, sessionsInvalidated: sessionsRevoked, revokedCount: revokeEval.revokedCount, zeroOtherSessions: revokeEval.zeroOtherSessions, deduplicated: revokeEval.deduplicated === true, alarm });
        const base = {
          ok: true,
          passwordChanged: true,
          alarm,
          sessionsRevoked,
          zeroOtherSessions: revokeEval.zeroOtherSessions === true,
          revokedCount: revokeEval.revokedCount,
          deduplicated: revokeEval.deduplicated === true,
          sessions: publicSessions,
        };
        if (!sessionsRevoked) {
          finish({
            ...base,
            code: 'SESSIONS_UNCONFIRMED',
            zeroOtherSessions: false,
            msg: '密码已修改，但旧登录会话撤销尚未全部确认（含在线网页推送通道），请手动检查其他设备退出状态。',
          });
          return;
        }
        if (revokeEval.zeroOtherSessions) {
          finish({ ...base, revokedCount: 0, msg: '密码已修改成功，当前无其他活跃会话需要退出。' });
          return;
        }
        finish({ ...base, msg: '密码已修改，全部登录会话已失效，请用新密码重新登录。' });
      } catch (e) {
        finish({
          ok: false,
          code: 'IO',
          passwordChanged,
          alarm: abandoned ? 'dep-timeout-during-setpass' : undefined,
          msg: '服务器暂时无法处理，请稍后再试。',
        });
      } finally {
        if (timeoutHandle != null) clearScheduled(timeoutHandle);
        releaseLock();
        if (!callerDone) finish(timeoutResult());
      }
    })();
    timeoutHandle = scheduleTimeout(() => {
      abandoned = true;
      audit({ ev: 'account-change-password', username, ok: false, why: 'dep-timeout-lock-held', ip, setpassStarted: lockEntry.setpassStarted === true });
      if (!lockEntry.setpassStarted) finish(timeoutResult());
    }, depTimeoutMs);
    void work;
    return outcome;
  }

  // ---- 自助删号：申请（二次确认 + 冷静期）----
  async function requestDeletion(input, deps) {
    const username = String((input && input.username) || '').trim().toLowerCase();
    const ip = String((input && input.ip) || '');
    const now = nowFn();
    if (!now) return badClock();
    const lockKey = 'del:' + username + ':' + ip;
    if (!username) return { ok: false, code: 'VALIDATION', msg: '账号不能为空。' };
    let existing, subject;
    try { existing = journal.read(username); subject = journal.subjectFor(username); }
    catch { return unavailable(); }
    if (existing && existing.status === 'pending') {
      return { ok: false, code: 'DELETION_PENDING', msg: '注销申请已在冷静期内，可在到期前撤销。', executeAfter: existing.executeAfter };
    }
    if (String((input && input.confirmText) || '').trim() !== '注销') {
      return { ok: false, code: 'CONFIRM_MISMATCH', msg: '请在确认框输入「注销」二字。' };
    }
    if (locked(lockKey, now)) {
      audit({ ev: 'account-delete-request', username, ok: false, why: 'locked', ip });
      return { ok: false, code: 'VERIFY_LOCKED', msg: '失败次数过多，请 1 小时后再试。' };
    }
    if (!deps || typeof deps.verifyPassword !== 'function') {
      return { ok: false, code: 'SETPASS_UNAVAILABLE', msg: '注销通道暂未开通，请稍后再试或联系站长。' };
    }
    let okPw;
    try { okPw = await deps.verifyPassword(username, String(input.password || '')); }
    catch { return { ok: false, code: 'VERIFY_ERROR' }; }
    if (okPw !== true) {
      hit(lockKey, false, now);
      audit({ ev: 'account-delete-request', username, ok: false, why: 'bad-password', ip });
      return { ok: false, code: 'VERIFY_FAILED', msg: '密码不正确，无法提交注销申请。' };
    }
    hit(lockKey, true, now);
    // 异步核验期间可能已有另一笔申请，不能重置其冷静期。
    const requestedAt = nowFn();
    const rec = { requestedAt, executeAfter: requestedAt + coolingMs, status: 'pending', ip,
      authorityAt: Number.isSafeInteger(deps.authorityAt) ? deps.authorityAt : requestedAt,
      authoritySource: typeof deps.authoritySource === 'string' && deps.authoritySource ? deps.authoritySource : 'server-clock',
      clockBootId: nowFn.bootId || null,
      operationId: crypto.randomUUID(), ...(subject === undefined ? {} : { subject }) };
    try {
      if (!journal.owns(username, rec)) return { ok: false, code: 'SUBJECT_CHANGED' };
      journal.replace(username, existing, rec);
    } catch (e) {
      if (e.code === 'DELETION_CHANGED') return { ok: false, code: e.code, msg: '注销状态已变化，请重新查询。' };
      return unavailable();
    }
    // 申请即失效其他会话（防盗号后继续操作）；当前会话由调用方决定
    let sessions = null;
    if (typeof deps.invalidateSessions === 'function') {
      try { sessions = await deps.invalidateSessions(username, { deletion: true }); }
      catch { sessions = { ok: false, code: 'SESSION_REVOKE' }; }
    }
    const attempted = typeof deps.invalidateSessions === 'function';
    const sessionRevoked = attempted ? evaluateSessionsRevoked(sessions).confirmed : null;
    const coolingDays = Math.max(1, Math.round(coolingMs / 86400000));
    const ok = !attempted || sessionRevoked;
    audit({ ev: 'account-delete-request', username, ok, pending: true, ip, executeAfter: rec.executeAfter, sessionRevoked });
    return { ok, pending: true, ...(ok ? {} : { code: 'DELETION_REQUEST_REVOKE' }),
      msg: ok ? '注销申请已记录，冷静期 ' + coolingDays + ' 天。可在账号页面核对注销状态。'
        : '注销申请已记录，其他会话的退出尚未确认。请核对注销状态或联系站长。',
      executeAfter: rec.executeAfter, sessionRevoked,
      sessions: attempted ? { allRevoked: sessionRevoked, revokedCount: evaluateSessionsRevoked(sessions).revokedCount } : null };
  }

  // ---- 冷静期内撤销 ----
  async function cancelDeletion(input, deps) {
    const username = String((input && input.username) || '').trim().toLowerCase();
    const ip = String((input && input.ip) || '');
    const now = nowFn();
    if (!now) return badClock();
    const lockKey = 'del:' + username + ':' + ip;
    let rec;
    try {
      rec = journal.read(username);
      if (rec && !journal.owns(username, rec)) return { ok: false, code: 'SUBJECT_CHANGED' };
    } catch { return unavailable(); }
    if (journal.started(rec)) return { ok: false, code: 'COOLING_EXPIRED', msg: '注销处理已开始，无法撤销。' };
    if (!rec || rec.status !== 'pending') return { ok: false, code: 'NOT_PENDING', msg: '当前没有进行中的注销申请。' };
    if (now >= rec.executeAfter) return { ok: false, code: 'COOLING_EXPIRED', msg: '冷静期已结束，注销已进入执行阶段，无法撤销。' };
    // Only trusted login completion code may supply a receipt. No HTTP
    // request body, session refresh, or login-check result is forwarded here.
    if (Object.hasOwn(input, 'loginReceipt')) {
      if (typeof opts.consumeLogin !== 'function' || typeof opts.resolveSubject !== 'function') {
        return { ok: false, code: 'LOGIN_VERIFIER_UNAVAILABLE' };
      }
      let claim, subject;
      try {
        subject = opts.resolveSubject(username);
        claim = await opts.consumeLogin(input.loginReceipt, { username, subject, requestedAt: rec.requestedAt });
      } catch { return { ok: false, code: 'LOGIN_VERIFIER_UNAVAILABLE' }; }
      const t = nowFn();
      if (!claim || claim.ok !== true || claim.identityConfirmed !== true ||
          claim.kind !== 'interactive' || claim.delegated !== false ||
          claim.username !== username || claim.actor !== username ||
          typeof subject !== 'string' || !subject || claim.subject !== subject ||
          (rec.subject !== undefined && rec.subject !== subject) ||
          typeof claim.eventId !== 'string' || !claim.eventId.trim() ||
          !Number.isSafeInteger(claim.verifiedAt) || claim.verifiedAt < rec.requestedAt || claim.verifiedAt > t ||
          !Number.isSafeInteger(claim.expiresAt) || claim.expiresAt <= t) {
        return { ok: false, code: 'LOGIN_NOT_CONFIRMED' };
      }
    } else {
      // Preserve the existing, separate manual cancellation route.
      if (locked(lockKey, now)) return { ok: false, code: 'VERIFY_LOCKED', msg: '失败次数过多，请 1 小时后再试。' };
      if (!deps || typeof deps.verifyPassword !== 'function') return { ok: false, code: 'SETPASS_UNAVAILABLE', msg: '通道暂未开通，请联系站长。' };
      let okPw;
      try { okPw = await deps.verifyPassword(username, String(input.password || '')); }
      catch { return { ok: false, code: 'VERIFY_ERROR' }; }
      if (okPw !== true) {
        hit(lockKey, false, now);
        audit({ ev: 'account-delete-cancel', username, ok: false, why: 'bad-password', ip });
        return { ok: false, code: 'VERIFY_FAILED', msg: '密码不正确，无法撤销。' };
      }
      hit(lockKey, true, now);
    }
    const checkedAt = nowFn();
    if (checkedAt >= rec.executeAfter) return { ok: false, code: 'COOLING_EXPIRED', msg: '冷静期已结束，无法撤销。' };
    try {
      if (!journal.owns(username, rec)) return { ok: false, code: 'SUBJECT_CHANGED' };
      journal.replace(username, rec, { ...rec, status: 'cancelled', cancelledAt: checkedAt });
    } catch (e) {
      if (e.code === 'DELETION_CHANGED') return { ok: false, code: 'NOT_PENDING', msg: '申请状态已变化，请先重新查询。' };
      return unavailable();
    }
    audit({ ev: 'account-delete-cancel', username, ok: true, ip });
    return { ok: true, msg: '注销申请已撤销，账号恢复正常使用。' };
  }

  function deletionStatus(username) {
    const user = String(username || '').trim().toLowerCase();
    const st = journal.status(user);
    if (st.ok === false || !st.status) return st;
    let rec;
    try { rec = journal.read(user); } catch { return st; }
    return { ...st, authorityAt: (rec && rec.authorityAt) || st.requestedAt,
      authoritySource: (rec && rec.authoritySource) || 'server-clock',
      clockBootId: rec ? (rec.clockBootId || null) : null };
  }
  function deletionScope() {
    return DELETION_CHECKLIST.map((item) => ({ id: item.id, kind: item.kind, label: item.label }));
  }
  function listDue() {
    const now = nowFn();
    if (!now) return [];
    let deletions;
    try { deletions = journal.snapshot().deletions; } catch { return []; }
    return Object.keys(deletions).filter((u) => {
      const r = deletions[u];
      return r && r.status === 'pending' && now >= r.executeAfter;
    }).map((u) => ({ username: u, executeAfter: deletions[u].executeAfter }));
  }
  async function executeOne(username, deps) {
    const user = String(username || '').trim().toLowerCase();
    let rec;
    try { rec = journal.read(user); } catch { return { ok: false, code: 'IO', username: user }; }
    if (rec && rec.status === 'executed') {
      return deps && deps.idempotencyKey
        ? { ok: true, code: 'ALREADY_EXECUTED', username: user }
        : { ok: false, code: 'NO_LONGER_DUE', username: user };
    }
    if (!rec || rec.status !== 'pending' || nowFn() < rec.executeAfter) {
      return { ok: false, code: 'NO_LONGER_DUE', username: user };
    }
    const out = await journal.executeOne(user, deps || {});
    return out || { ok: false, code: 'NO_LONGER_DUE', username: user };
  }
  // 登录门钩子：冷静期内供 login-check 附加标记（不直接拦登录，
  // 撤销入口须可达；是否限制功能由调用方按标记处置）
  function deletionGate(username) {
    const st = deletionStatus(username);
    if (st.ok === false) return { deletionPending: null, deletionStatusUnavailable: true };
    return st.pending ? { deletionPending: true, deletionExecuteAfter: st.executeAfter,
      deletionAuthorityAt: st.authorityAt,
      deletionAuthoritySource: st.authoritySource || 'server-clock' } : { deletionPending: false };
  }

  const executeDue = journal.executeDue;
  return { changePassword, requestDeletion, cancelDeletion, deletionStatus, deletionGate, deletionScope, executeDue, executeOne, listDue,
    decideWebForceClose, buildInvalidationReceipt, redactSessionIds,
    _state: journal.snapshot, _storageAvailable: storageAvailable };
}

module.exports = {
  createAccountSelfService,
  validateNewPassword,
  DELETION_CHECKLIST,
  COOLING_MS_DEFAULT,
  DEFAULT_DEP_TIMEOUT_MS,
  PROD_SETPASS_TIMEOUT_MS,
  decideWebForceClose,
  buildInvalidationReceipt,
  redactSessionIds,
  isWebPushConfirmed,
};
