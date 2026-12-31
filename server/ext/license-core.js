'use strict';
/*
 * QFRemote 许可核心（阶段 C-2，2.3.1 付费密钥体系）
 * ================================================================
 * 单一数据源、单写者：许可/密钥/封禁/订单/设备映射/注册成功台账只存
 * /opt/qfremote-license/ 一处，唯一写者＝扩展服务进程内的本模块。
 * loginshim / register-svc 只经 127.0.0.1 内网接口（密钥文件鉴权）读写。
 *
 * 密钥记录三维拆分（整改表 R-04）：
 *  lifecycle 生命周期维：unactivated | activated | expired | revoked
 *  link      账号联动维：normal | frozen | banned（只随账号状态变）
 *  timing    计时维（按天专属）：none | active | paused | exhausted
 * 暂停计时纯事件驱动（R-05 秒级）：进入暂停落盘 pauseStartMs，退出时把
 * 暂停时长累计进 pausedAccumMs；无任何人工拨动入口。
 * 密钥串全局唯一（R-01）：state.keyStrHashes 保存全部历史串的 sha256，
 * 生成冲突自动重试；退役串永久留档、永不再生成。
 * 密钥原文只存于 state.json（0600）；日志/镜像一律掩码。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {publicRegistrationIP,registrationExclusions}=require('../registration-ip.cjs');

const PLANS = {
  trial: { id: 'trial', name: 'QFRemote 试用套餐', price: 0, days: 3 },
  permanent: { id: 'permanent', name: 'QFRemote 永久套餐', price: 18, days: null },
  d30: { id: 'd30', name: 'QFRemote 30日套餐', price: 9.9, days: 30 },
  d7: { id: 'd7', name: 'QFRemote 7日套餐', price: 6, days: 7 },
  d1: { id: 'd1', name: 'QFRemote 1日套餐', price: 2, days: 1 },
  // Pro 三档（双余额定稿：1天¥2/7天¥6/30天¥18，不出售永久Pro）
  pro1: { id: 'pro1', name: 'QFRemote Pro 1日', price: 2, days: 1, pro: true },
  pro7: { id: 'pro7', name: 'QFRemote Pro 7日', price: 6, days: 7, pro: true },
  pro30: { id: 'pro30', name: 'QFRemote Pro 30日', price: 18, days: 30, pro: true },
  // 邀请奖励专用档（3 天普通会员）：不可购买/不可生成/不可下单，仅 grantNormalDays 发放
  reward3: { id: 'reward3', name: 'QFRemote 邀请奖励 3日', price: 0, days: 3, rewardOnly: true },
};
const PRO_POINTS_COST = 2000; // 2000积分换7天Pro
const PRO_POINTS_DAYS = 7;
const KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 大写字母+数字，去易混字符
const OWNER_EMAIL = 'a718983610@gmail.com';

function dayKey(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
function startOfDayMs(dk) { return Date.parse(dk + 'T00:00:00+08:00'); }
function fmtShanghai(ms) {
  if (!ms) return '';
  try { return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric' }).format(new Date(ms)); }
  catch (e) { return ''; }
}
// 用户面日期（X 年 X 月 X 日，与 loginshim/双壳口径一致）
function fmtDateCn(ms) {
  if (!ms) return '';
  try { return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(ms)); }
  catch (e) { return ''; }
}
function maskKey(str) {
  if (!str) return '—';
  const parts = String(str).split('-');
  if (parts.length !== 5) return '•••••';
  return parts[0] + '-•••••-•••••-•••••-' + parts[4];
}
function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }

// ---------- 设备槽位（站长 2026-12-12 权益统一：普通会员一密钥可绑
// 两台电脑＋两台移动设备（Android/iPhone/iPad 共 2）；Pro 不限（null=UNLIMITED），
// 过期降级。原为两台电脑＋一部手机） ----------
// 存储形状：slots.pc＝设备码哈希数组、slots.mobile＝设备码哈希数组
// （数组顺序＝绑定顺序，最早绑的在前）。旧存量 state.json 中 pc/mobile
// 为字符串/null，加载时由 migrateSlots 无损迁移（字符串→单元素数组、null→空数组）。
const SLOT_CAPS = { pc: 2, mobile: 2 };
function emptySlots() { return { pc: [], mobile: [] }; }
function slotList(k, slot) {
  if (!k || !k.slots) return [];
  const v = k.slots[slot];
  if (Array.isArray(v)) return v.filter(Boolean);
  return v ? [v] : [];
}
function slotHas(k, slot, hash) { return !!hash && slotList(k, slot).includes(hash); }
function slotCount(k, slot) { return slotList(k, slot).length; }
function slotAnyBound(k) { return slotCount(k, 'pc') > 0 || slotCount(k, 'mobile') > 0; }
function migrateSlots(k) {
  if (!k || typeof k !== 'object') return false;
  if (!k.slots || typeof k.slots !== 'object') { k.slots = emptySlots(); return true; }
  let changed = false;
  const pc = k.slots.pc;
  if (!Array.isArray(pc)) { k.slots.pc = pc ? [pc] : []; changed = true; }
  else { const f = pc.filter(Boolean); if (f.length !== pc.length) { k.slots.pc = f; changed = true; } }
  if (!Array.isArray(k.slots.mobile)) { k.slots.mobile = k.slots.mobile ? [k.slots.mobile] : []; changed = true; }
  else { const mf = k.slots.mobile.filter(Boolean); if (mf.length !== k.slots.mobile.length) { k.slots.mobile = mf; changed = true; } }
  return changed;
}
function slotAdd(k, slot, hash) {
  migrateSlots(k);
  if (slot === 'mobile') { if (!k.slots.mobile.includes(hash)) k.slots.mobile.push(hash); return; }
  if (!k.slots.pc.includes(hash)) k.slots.pc.push(hash);
}
// 换绑替换（#26 红线）：同类槽位中最早绑定的那台被替换，新设备追加到
// 绑定顺序末尾；mobile 与 pc 同构（数组）。返回被替换设备的哈希。
function slotReplaceEarliest(k, slot, hash) {
  migrateSlots(k);
  if (slot === 'mobile') { const old = k.slots.mobile.length ? k.slots.mobile[0] : null; k.slots.mobile = k.slots.mobile.slice(1); k.slots.mobile.push(hash); return old; }
  const old = k.slots.pc.length ? k.slots.pc[0] : null;
  k.slots.pc = k.slots.pc.slice(1); k.slots.pc.push(hash);
  return old;
}

function defaultState() {
  return {
    version: 1,
    accounts: {},      // username -> {username, createdAt, legacy, trial:{startDay, expiresMs}|null, contactEmail}
    keys: {},          // keyId -> key record
    keyStrHashes: {},  // sha256(full string) -> keyId（全部历史串，含退役）
    bans: [],          // 统一封禁台账（只追加状态回写，不删）
    orders: {},        // orderId -> order
    grantsByOrder: {}, // orderId -> 发钥幂等记录（FIX-B1-4：与发放同表同 save 落盘，重试按此查重回原钥）
    deviceAccounts: {},// deviceCodeHash -> {accounts:[], banned:false, platform}
    regLedger: { byDevice: {}, byIp: {} }, // deviceHash/ip -> {username, at}
    bindAbuse: {},     // username -> {attempts:[ms], offenses:n}
    deviceReviews: [], // B6 设备异常待审记录（16:53 裁决：不即时永封，进审核队列）
    transfers: [],     // 密钥转赠记录（每把仅一次）
    shadowEvents: [],  // 影子模式拟处置记录（最多留 500 条）
    audit: [],         // 状态查询/验密审计（R-06，最多留 1000 条）
  };
}

function createLicenseCore(opts) {
  const dir = (opts && opts.dir) || '/opt/qfremote-license';
  const registrationExcluded=registrationExclusions(opts?.registrationServerIPs ?? process.env.QFR_REGISTRATION_EXCLUDED_IPS);
  const registrationLedgerIP=ip=>publicRegistrationIP(ip,registrationExcluded);
  const stateFile = path.join(dir, 'state.json');
  const configFile = path.join(dir, 'config.json');
  const bansLog = path.join(dir, 'bans.jsonl');
  const mailQueue = path.join(dir, 'mail-queue.jsonl');
  const mirrorFile = (opts && opts.mirrorFile) || '/opt/qfremote-friends/data/provider-mirror/license/status.json';
  // 时间源注入（沙箱测试用假时间轴；生产不传，默认 Date.now）：
  // writeMirror 内部用同一时钟，保证 save→镜像快照→懒过期联动与调用方
  // 传入的 now 参数同轴，避免测试里假时间与真实墙钟互相打架。
  const clock = (opts && typeof opts.clock === 'function') ? opts.clock : Date.now;
  function stateUnavailable(reason) {
    const err = new Error('License ledger unavailable (' + reason + '); no state was initialized or written.');
    err.code = 'LICENSE_STATE_UNAVAILABLE';
    return err;
  }
  const plainRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const initializedFile = path.join(dir, 'state.initialized');
  let persisted = false;
  function loadState() {
    let raw;
    try { raw = fs.readFileSync(stateFile, 'utf8'); }
    catch (e) {
      if (e.code !== 'ENOENT' || !(opts && opts.allowEmptyState === true)) {
        throw stateUnavailable(e.code === 'ENOENT' ? 'missing' : 'read');
      }
      // Only explicit fresh/test provisioning may start empty. Even there,
      // an existing dangling link or an interrupted prior write is not fresh.
      try {
        fs.lstatSync(stateFile);
        throw stateUnavailable('existing-but-unreadable');
      } catch (probe) {
        if (probe.code !== 'ENOENT') throw stateUnavailable('existing-but-unreadable');
      }
      let prior = [];
      try { prior = fs.readdirSync(dir); }
      catch (probe) { if (probe.code !== 'ENOENT') throw stateUnavailable('directory-read'); }
      if (prior.some((name) => name === 'state.initialized' || name.startsWith('state.json.') || ['bans.jsonl', 'mail-queue.jsonl'].includes(name))) {
        throw stateUnavailable('prior-state-artifacts');
      }
      return defaultState();
    }
    let saved;
    try { saved = JSON.parse(raw); }
    catch (_) { throw stateUnavailable('parse'); }
    const mapFields = ['accounts', 'keys', 'keyStrHashes', 'orders', 'grantsByOrder', 'deviceAccounts', 'regLedger', 'bindAbuse'];
    const arrayFields = ['bans', 'deviceReviews', 'transfers', 'shadowEvents', 'audit'];
    if (!plainRecord(saved) || saved.version !== 1 ||
        !['accounts','keys','keyStrHashes','grantsByOrder','bans','regLedger'].every((field) => Object.hasOwn(saved, field)) ||
        !mapFields.every((field) => !Object.hasOwn(saved, field) || plainRecord(saved[field])) ||
        !arrayFields.every((field) => !Object.hasOwn(saved, field) || Array.isArray(saved[field])) ||
        !Object.values(saved.keys).every(plainRecord)) throw stateUnavailable('schema');
    try { fs.writeFileSync(initializedFile, '1\n', {flag:'wx',mode:0o600}); }
    catch (e) { if (e.code!=='EEXIST') throw stateUnavailable('marker-write'); }
    persisted = true;
    return Object.assign(defaultState(), saved);
  }
  let state = loadState();
  // #26 存量迁移：旧 state.json 里 slots.pc 为单值字符串/null 的记录，
  // 加载时无损迁为数组（已绑设备一个不丢），下次 save() 即以新形状落盘。
  for (const k of Object.values(state.keys)) migrateSlots(k);

  function readConfig() {
    const dflt = { shadow: true, testUsers: [], payEnabled: false, simPayEnabled: false, b10WindowMs: 600000, b10Threshold: 3, transferTtlMs: 72 * 3600000 };
    try { return Object.assign(dflt, JSON.parse(fs.readFileSync(configFile, 'utf8'))); } catch (e) { return dflt; }
  }
  function save() {
    if (persisted && !fs.existsSync(stateFile)) {
      const error = new Error('License state disappeared. Restore before restarting.');
      error.code = 'LICENSE_STATE_UNAVAILABLE';
      throw error;
    }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = stateFile + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, stateFile);
    persisted = true;
    fs.writeFileSync(initializedFile, '1\n', { mode: 0o600 });
    writeMirror();
  }
  function appendLine(file, obj) { try { fs.appendFileSync(file, JSON.stringify(obj) + '\n', { mode: 0o600 }); } catch (e) {} }
  // 客服只读镜像：掩码级公开状态（无密钥原文、无判定细节）
  const isB6B7B9 = (code) => ['B6', 'B7', 'B9'].includes(String(code || '').toUpperCase()); // F-4（发版前全量审 P3）：封禁 code 大小写归一的单一口径，banLinkOf/writeMirror/syncAccountLinkage 三处共用
  // 封禁链判定（P5-010）：与 syncAccountLinkage 的 link==='banned' 逐字同口径——
  // 生效封禁中存在「永久」或 code∈{B6,B7,B9} 即为封禁链。功能门只认此判定，
  // 冻结类（B1/B8 等）不扩大口径。
  function banLinkOf(username, now) {
    const bans = activeBansFor(username, now);
    if (!bans || !bans.length) return false;
    return bans.some((b) => b.permanent) || bans.some((b) => isB6B7B9(b.code)); // DEV-18/G-10：code 大小写归一（F-4 后走 isB6B7B9 单一口径）
  }
  const mirrorPublishStats = { publishFailures: 0, lastPublishError: null }; // DS-R22-2：镜像发布失败可见性（累计失败数＋最近失败），经 mirrorStats() 供 ext overview 带出
  function writeMirror() {
    try {
      const now = clock();
      const out = Object.create(null); // DEV-27（七审 S-2）：镜像映射用无原型对象，'constructor'/'__proto__' 类键名不撞原型链
      for (const u of Object.keys(state.accounts)) {
        const v = buildStatusView(u, now);
        out[u] = { displayStatus: v.displayStatus, planName: v.planName, maskedKey: v.maskedKey, trialExpiresMs: v.trialExpiresMs, keyExpiresMs: v.keyExpiresMs, webEnabled: v.webEnabled, webBy: v.webBy, everBanned: v.everBanned, activeBanCode: v.activeBan ? String(v.activeBan.code || '').toUpperCase() : null, banLink: banLinkOf(u, now) }; // DEV-22/F2：与 account-link 输出统一归一
      }
      // 补齐：只有封禁记录、没有许可账号的登录名（纯 MC 账号被封）——不补则
      // 下游读镜像取不到条目、封禁形同虚设（P5-010 采纳 DS 实现稿 O3）。
      for (const b of state.bans) {
        if (!b || b.status !== 'active' || b.targetType !== 'account' || !b.target) continue;
        if (b.endsAt && b.endsAt <= now) continue;
        const u = String(b.target); // DEV-26（六审 BUG-A）：键用 target 原样——全链精确匹配（activeBansFor 的 b.target === username），改写大小写会让 banLinkOf 永远查不到本条
        if (!u || out[u]) continue;
        if (!(b.permanent || isB6B7B9(b.code))) continue; // DEV-26：联动判定直接对本条 ban（与 banLinkOf 同口径），不再拿改写过的键回查
        out[u] = { displayStatus: 'banned', planName: null, maskedKey: null, trialExpiresMs: null, keyExpiresMs: null, webEnabled: false, webBy: null, everBanned: true, activeBanCode: String(b.code || '').toUpperCase(), banLink: true }; // DEV-22/F2＋DEV-23/#2：空码落 '' 与 account-link 及主循环统一（原 || null 与两处契约相左）
      }
      fs.mkdirSync(path.dirname(mirrorFile), { recursive: true });
      try { const dir = path.dirname(mirrorFile); const base = path.basename(mirrorFile) + '.tmp-'; const cutoff = Date.now() - 5 * 60 * 1000; for (const f of fs.readdirSync(dir)) { if (!f.startsWith(base)) continue; try { if (fs.statSync(path.join(dir, f)).mtimeMs < cutoff) fs.unlinkSync(path.join(dir, f)); } catch (e) {} } } catch (e) {} // DEV-23/#3＋DEV-24/DEV-25：只清 5 分钟前的残留（含自身 pid 旧残留——清扫在本轮写 tmp 之前，在场的必是旧账），活进程在写的 tmp 不碰
      const tmp = mirrorFile + '.tmp-' + process.pid; // DEV-22/F4：固定名多写者并发会互踩，pid 后缀隔离
      fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o640 });
      // DEV-21：先对 tmp chown 再 rename（原子替换且落位即可读）；原「先 rename 后 chown」有不可读窗口、chown 失败即永久不可读
      let publishable = false; // DEV-25（五审 BUG-1/P1）：chown 未成绝不发布——宁可保留可读的旧镜像，也不用属主不可读的新镜像覆盖它
      try { const pw = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find((l) => l.startsWith('qffriends:')); if (pw) { const f = pw.split(':'); fs.chownSync(tmp, Number(f[2]), Number(f[3])); publishable = true; } else { try { console.error(JSON.stringify({ ev: 'ban-mirror-chown-skip', why: 'qffriends-not-in-passwd' })); } catch (e2) {} } } catch (e) { try { console.error(JSON.stringify({ ev: 'ban-mirror-chown-failed', err: String(e && e.message) })); } catch (e2) {} } // DEV-24/S3：无 qffriends 条目时跳过 chown 必须留痕
      if (publishable) { fs.renameSync(tmp, mirrorFile); if (mirrorPublishStats.lastPublishError) { mirrorPublishStats.lastPublishError = null; try { console.error(JSON.stringify({ ev: 'ban-mirror-publish-recovered', publishFailures: mirrorPublishStats.publishFailures })); } catch (e2) {} } } else { try { fs.unlinkSync(tmp); } catch (e) {} mirrorPublishStats.publishFailures += 1; mirrorPublishStats.lastPublishError = { at: now, why: 'chown-unavailable-kept-old-mirror' }; try { console.error(JSON.stringify({ ev: 'ban-mirror-not-published', why: 'chown-unavailable-kept-old-mirror', publishFailures: mirrorPublishStats.publishFailures })); } catch (e2) {} }
    } catch (e) { mirrorPublishStats.publishFailures += 1; mirrorPublishStats.lastPublishError = { at: Date.now(), why: 'outer', err: String(e && e.message) }; try { console.error(JSON.stringify({ ev: 'ban-mirror-write-failed', err: String(e && e.message), publishFailures: mirrorPublishStats.publishFailures })); } catch (e2) {} } // DEV-18/G-05：镜像写失败必须可见（原空 catch 吞噬＝F-02 同类静默机制）
  }
  function queueOwnerMail(subject, bodyObj) {
    appendLine(mailQueue, { at: new Date().toISOString(), to: OWNER_EMAIL, subject, body: bodyObj, status: 'queued' });
  }
  function shadowLog(ev) {
    state.shadowEvents.push(Object.assign({ at: Date.now() }, ev));
    if (state.shadowEvents.length > 500) state.shadowEvents = state.shadowEvents.slice(-500);
  }
  function enforceFor(cfg, usernames) {
    if (!cfg.shadow) return true;
    return usernames.every((u) => cfg.testUsers.includes(u));
  }

  // ---------- 账号与试用 ----------
  function ensureAccount(username, now, meta) {
    let a = state.accounts[username];
    if (!a) {
      a = { username, createdAt: now, legacy: !(meta && meta.fromRegister), trial: null, contactEmail: (meta && meta.email) || null };
      if (meta && meta.fromRegister) {
        // 计时口径（站长 16:53 裁决）：试用＝注册时刻起满 72 小时（自然日口径作废）
        a.trial = { startAt: now, expiresMs: now + 72 * 3600000 };
      }
      state.accounts[username] = a;
    }
    return a;
  }
  function accountKeys(username) { return Object.values(state.keys).filter((k) => k.username === username); }
  function activeKeys(username, now) {
    return accountKeys(username).filter((k) => (k.lifecycle === 'unactivated' || k.lifecycle === 'activated') && effectiveExpiry(k, now) > now);
  }
  // 账号级已用名额（2026-12-14 修复多钥叠加）：普通合同是账号级 2+2，
  // 不是每把钥各一份。已激活在效钥同类槽位哈希并集 + trialSlots 并集去重；
  // 存量超额只拦新增、不踢已绑（already 判定在各入口先行）。
  function accountSlotHashes(username, slot, now) {
    const set = new Set();
    for (const k of activeKeys(username, now).filter((x) => x.lifecycle === 'activated'))
      for (const h of slotList(k, slot)) set.add(h);
    const acct = state.accounts[username];
    // trialSlots 只在试用窗有效期内计入；试用结束的历史槽不占付费名额、
    // 状态视图也不再显示（与既有 trial status 口径一致）。
    if (acct && acct.trialSlots && acct.trial && acct.trial.expiresMs > now)
      for (const h of slotList({ slots: acct.trialSlots }, slot)) set.add(h);
    return set;
  }
  function effectiveExpiry(k, now) {
    if (!k.expiresBaseMs) return Infinity;
    let exp = k.expiresBaseMs + (k.pausedAccumMs || 0);
    if (k.timing === 'paused' && k.pauseStartMs) exp += (now - k.pauseStartMs);
    return exp;
  }
  // 激活（裁决批⑥）：生命周期转 activated；仅首次激活（activatedAt 为空）
  // 才落计时起点——到期点＝激活时刻＋（套餐天数＋叠加未起算天数 extraDays）
  // ×24 小时。已激活过的密钥（转赠领取后回未激活再绑定等）activatedAt
  // 已在，沿原到期点续行，剩余时效不重置（17:04 口径不变）。
  function activateKey(k, now) {
    if (k.lifecycle === 'unactivated') k.lifecycle = 'activated';
    if (k.activatedAt == null) {
      k.activatedAt = now;
      const plan = PLANS[k.plan];
      if (plan && plan.days) {
        const days = plan.days + (k.extraDays || 0);
        k.extraDays = 0;
        k.expiresBaseMs = now + days * 86400000;
        k.timing = 'active';
      }
    }
  }
  // 站长绑定发放「发放并立即激活」（2026-12-13 方案A）：仅激活该账号名下
  // 指定钥；已激活幂等、已收回/过期跳过不误激活。落盘并回生命周期与到期点。
  function activateIssuedKey(username, keyId, now, meta) {
    const k = state.keys[keyId];
    if (!k || k.username !== username) return { ok: false, code: 'KEY_NOT_FOUND', lifecycle: null, expiresMs: null };
    if (k.lifecycle === 'revoked' || k.lifecycle === 'expired') {
      return { ok: false, code: 'KEY_NOT_ACTIVATABLE', lifecycle: k.lifecycle, expiresMs: k.expiresBaseMs ? effectiveExpiry(k, now) : null };
    }
    const was = k.lifecycle;
    if (was === 'unactivated') {
      activateKey(k, now);
      appendLine(bansLog, { ev: 'key-admin-activated-on-issue', username, keyId: k.id, plan: k.plan, by: (meta && meta.actor) || 'owner-admin', at: now });
      save();
    }
    return { ok: true, activated: was === 'unactivated', alreadyActivated: was === 'activated', lifecycle: k.lifecycle, expiresMs: k.expiresBaseMs ? effectiveExpiry(k, now) : null };
  }
  // 网页版付费权益判定（2026-12-13 站长实测修复）：付费来源钥天然开通；
  // 付费发放叠加到既有免费钥时来源不改标（§11.4，转赠资格不变），但
  // 真实付费已入账，须另记 webEntitled 开通网页版，否则选了「付费购买
  // 入账（开通网页版）」实际仍未开通。只认已激活钥（调用方同口径）。
  function hasPaidWebEntitlement(k) { return !!k && (k.source === 'paid' || k.webEntitled === true); }
  function markPaidWebEntitlement(k, now, orderId) {
    if (!k || k.source === 'paid') return false;
    const was = k.webEntitled === true;
    k.webEntitled = true; k.webEntitledAt = now;
    if (orderId) k.webEntitledOrderId = orderId;
    return !was;
  }
  // 「密钥已过期」提示带到期日期（裁决批①）：G5/L14 与粘贴领取过期分支共用
  function expiredText(k, now) {
    const exp = k && k.expiresBaseMs ? effectiveExpiry(k, now) : null;
    return exp ? ('密钥已过期，已于 ' + fmtDateCn(exp) + ' 到期。') : '密钥已过期。';
  }
  // 未起算密钥的剩余秒数（全额：套餐天数＋未起算叠加天数），回收/作废留档用
  function unstartedRemainingSec(k) {
    const plan = PLANS[k.plan];
    return (((plan && plan.days) || 0) + (k.extraDays || 0)) * 86400;
  }
  // 主密钥选择（裁决批⑤＋2026-10-26 双钥并存缺陷修复）：先分档——已
  // 激活优先于未激活（未激活钥不得遮蔽在用权益：未起算钥 effectiveExpiry
  // ＝Infinity，若不先分档将恒压过正在计时的钥，账号被误呈「未激活」，
  // 实证见 patrol-20261026/work/dualkey-20261026/DIAGNOSIS.md）；同档内
  // 永久优先，其次剩余时长最长（未激活未起算＝Infinity 视为最长），再按
  // 创建时间新者优先。供状态视图与 /me 展示。
  function primaryKeyOf(keys, now) {
    const live = keys.filter((k) => k.lifecycle === 'unactivated' || k.lifecycle === 'activated');
    const pool = live.length ? live : keys;
    return pool.slice().sort((a, b) => {
      const aa = a.lifecycle === 'activated' ? 1 : 0, ab = b.lifecycle === 'activated' ? 1 : 0;
      if (aa !== ab) return ab - aa;
      const pa = a.plan === 'permanent' ? 1 : 0, pb = b.plan === 'permanent' ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ea = effectiveExpiry(a, now), eb = effectiveExpiry(b, now);
      if (ea !== eb) return eb - ea;
      return b.createdAt - a.createdAt;
    })[0] || null;
  }

  // ---------- 封禁台账 ----------
  function activeBansFor(username, now) {
    return state.bans.filter((b) => b.status === 'active' && b.targetType === 'account' && b.target === username && (!b.endsAt || b.endsAt > now));
  }
  function activeDeviceBan(deviceCodeHash, now) {
    return state.bans.find((b) => b.status === 'active' && b.targetType === 'device' && b.target === deviceCodeHash && (!b.endsAt || b.endsAt > now)) || null;
  }
  function expireBans(now) {
    let changed = false;
    const deviceHashesToRecheck = new Set();
    for (const b of state.bans) {
      if (b.status === 'active' && b.endsAt && b.endsAt <= now) {
        b.status = 'expired'; b.liftedAt = now; b.liftedBy = 'auto-expire'; changed = true;
        if (b.targetType === 'device') deviceHashesToRecheck.add(b.target);
      }
    }
    // DS-R01 B6 存量自愈（门二问题 1 随批补）：旧版本下封禁已自动过期、但
    // banned 旗残留的设备不在本次翻转集合内——逐台以 activeDeviceBan 复核，
    // 无生效设备封禁者清旗并计 changed（与下方本次到期清旗同口径）。
    for (const dh of Object.keys(state.deviceAccounts)) {
      const d = state.deviceAccounts[dh];
      if (d && d.banned && !activeDeviceBan(dh, now)) { d.banned = false; changed = true; }
    }
    if (changed) {
      for (const u of Object.keys(state.accounts)) syncAccountLinkage(u, now);
      // DS-R01 B6（license-batch-20261029）：设备封禁自动到期与 liftBan 同口径
      // 清 deviceAccounts.banned 旗——原实现只处理账号联动，设备旗残留 true
      // 使 reportDevice 恒回 banned:true 且多账号异常建单被永久堵死。仅当该
      // 设备已无其他生效设备封禁时才清。
      for (const dh of deviceHashesToRecheck) {
        const d = state.deviceAccounts[dh];
        if (d && !activeDeviceBan(dh, now)) d.banned = false;
      }
      // DS-R32（dsr01-fix-batch-20261029）：expireBans 自身完成状态翻转后必须落盘。此前只改内存，
      // 若不随后被其他 save 捕获，过期落账停留在单例内存、重启即回读旧
      // paused 累计。仅 changed 时保存。
      save();
    }
    return changed;
  }
  // 联动：link 维 + 暂停计时（纯事件/到期驱动，无人工入口）
  // K2 裁决登记（2026-12-13，按双余额正式合同第三章第 4 点）：
  //   - 普通与 Pro 为独立余额，升级/持有 Pro 本身不是普通时间暂停事件，
  //     普通按天钥依自身合同继续计时，Pro 到期不复活已到期普通钥；
  //   - 仅冻结/限期封禁暂停普通计时，解冻时把暂停区间累计进
  //     pausedAccumMs，且恢复动作本身必须标记 changed 落盘（M12 重载一致）；
  //   - 存量旧版 Pro 暂停（proPausedAt）首次观察即恢复：已暂停时长照旧
  //     累计保留，不自动改写存量到期点，此后不再因 Pro 暂停。
  function syncAccountLinkage(username, now) {
    const bans = activeBansFor(username, now);
    const hasPerm = bans.some((b) => b.permanent);
    const hasTimed = bans.some((b) => !b.permanent);
    const frozenByBan = hasTimed && !hasPerm;
    const link = hasPerm || bans.some((b) => isB6B7B9(b.code)) ? 'banned' : (bans.length ? 'frozen' : 'normal'); // F-4：原此处直比 b.code 未归一，与 banLinkOf 口径不一致（潜伏），现统一 isB6B7B9
    let changed = false;
    for (const k of accountKeys(username)) {
      if (k.lifecycle === 'expired' || k.lifecycle === 'revoked') continue;
      const newLink = hasPerm ? 'banned' : link;
      if (k.link !== newLink) { k.link = newLink; changed = true; }
      if (k.proPausedAt) { k.proPausedAt = null; changed = true; }
      if (k.expiresBaseMs) {
        if (k.timing === 'active' && frozenByBan) {
          k.timing = 'paused'; k.pauseStartMs = now;
          changed = true;
        } else if (k.timing === 'paused' && !frozenByBan) {
          k.pausedAccumMs = (k.pausedAccumMs || 0) + (now - (k.pauseStartMs || now)); k.pauseStartMs = null; k.timing = 'active';
          changed = true;
        }
      }
    }
    return changed;
  }
  function applyBan(input, now) {
    // input: {targetType, target, code, permanent, days, actor, evidence}
    // DEV-28（八审 BUG-1）：非永久封禁必须显式给 endsAt（有限数或 null＝手动解除型）或正数 days；漏传直接抛错响亮失败，不许静默生成「非永久但永不过期」记录。现行 10 个调用点全合规（普查在 REPORT），本抛错现行不可达。
    if (!input || typeof input !== 'object') throw new Error('applyBan: input must be an object'); // DEV-30（十审 S2）
    if (!Number.isFinite(now)) throw new Error('applyBan: now must be a finite ms number'); // DEV-29（九审存疑 1）
    if (input.permanent !== true && !(Number.isFinite(input.endsAt) || input.endsAt === null || (Number.isFinite(input.days) && input.days > 0 && Number.isFinite(now + input.days * 86400000) && (now + input.days * 86400000) <= 8640000000000000))) throw new Error('applyBan: non-permanent ban requires finite endsAt, explicit null endsAt, or positive days'); // DEV-29（九审 BUG-1）＋DEV-30（十审 P3-1：days 乘积须有限）：守卫与归一化同一合法口径，能落 null 的只剩显式 null（B8 手动解除型；显式 null 与 days 并传时 null 优先）
    const target = input.targetType === 'account' ? String(input.target || '').trim().toLowerCase() : input.target; // DS-R22-4：账号型 target 单点归一（全链小写隐式契约显式化，存量零大写无迁移面）；device 型（哈希）不动
    const ban = {
      id: 'ban_' + crypto.randomBytes(6).toString('hex'),
      targetType: input.targetType, target: target, code: input.code,
      permanent: input.permanent === true, // DEV-27（七审 #1）：严格布尔——字符串 "false" 不得被 !! 折成永久封禁；现行调用方全传真布尔，语义不变
      startsAt: now, endsAt: input.permanent === true ? null : (Number.isFinite(input.endsAt) ? input.endsAt : (input.endsAt === null ? null : (Number.isFinite(input.days) && input.days > 0 ? now + input.days * 86400000 : null))), // DEV-27（七审 #2/#3）：endsAt 只认有限数（ISO 串等异型值回落 days 路径，不再透传成永不过期）；显式 null＝手动解除型（B8 站长冻结既定语义，调用点 server.js admin-freeze 在案）
      status: 'active', actor: input.actor || 'system', evidence: String(input.evidence || '').slice(0, 300),
      // Only an intentionally public explanation may reach user-facing gates.
      // Internal moderation evidence is never repurposed as a public reason.
      publicReason: typeof input.publicReason === 'string' ? input.publicReason.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 160) : null,
      appealId: null, liftedAt: null, liftedBy: null,
    };
    state.bans.push(ban);
    appendLine(bansLog, { ev: 'ban-applied', id: ban.id, targetType: ban.targetType, target: ban.targetType === 'device' ? ban.target.slice(0, 12) : ban.target, code: ban.code, permanent: ban.permanent, endsAt: ban.endsAt, actor: ban.actor, at: now });
    if (ban.targetType === 'account') {
      if (ban.permanent) {
        // 永封即时回收全部套餐密钥（按天钥存封禁前剩余秒数，申诉恢复用，
        // R-02/R-05；永久钥无到期点、快照记 null，恢复支按套餐分流）。
        // 裁决批⑥后未激活密钥无到期点（长期有效）同样须回收：剩余按全额
        // （套餐天数＋未起算叠加）计，并标记回收时未激活，恢复时还原为
        // 未激活未起算状态，不因恢复动作起算计时。
        for (const k of accountKeys(ban.target)) {
          if (k.lifecycle === 'unactivated' || k.lifecycle === 'activated') {
            // DS-R01 B2（license-batch-20261029）：定版「永久封禁直接收回密钥」
            // 无套餐豁免，永久套餐钥同在回收范围（原条件 plan!=='permanent'
            // 使其永封后仍 activated、无回收落账）。
            k.remainingSecAtRecycle = k.plan === 'permanent'
              ? null
              : (k.expiresBaseMs
                ? Math.max(0, Math.floor((effectiveExpiry(k, now) - now) / 1000))
                : unstartedRemainingSec(k));
            k.recycledWhileUnactivated = (k.activatedAt == null);
            k.lifecycle = 'revoked'; k.revokedReason = 'permaban'; k.revokedBanId = ban.id; k.timing = 'exhausted';
          }
        }
      }
      syncAccountLinkage(ban.target, now);
    } else if (ban.targetType === 'device') {
      const d = state.deviceAccounts[ban.target]; if (d) d.banned = true;
    }
    queueOwnerMail('QFRemote 封禁通知 ' + ban.code, { banId: ban.id, code: ban.code, targetType: ban.targetType, permanent: ban.permanent, endsAt: ban.endsAt, actor: ban.actor });
    save();
    return ban;
  }
  function liftBan(ban, now, opts) {
    opts = opts || {};
    ban.status = 'lifted'; ban.liftedAt = now; ban.liftedBy = opts.by || 'system';
    if (ban.appealId == null && opts.appealId) ban.appealId = opts.appealId;
    appendLine(bansLog, { ev: 'ban-lifted', id: ban.id, by: ban.liftedBy, appealId: opts.appealId || null, at: now });
    if (ban.targetType === 'device') { const d = state.deviceAccounts[ban.target]; if (d && !activeDeviceBan(ban.target, now)) d.banned = false; }
    if (ban.targetType === 'account') {
      // DS-R37（dsr01-fix-batch-20261029）：解一封前先确认该账号是否仍有其它生效
      // 永久封禁；若仍处于永封中，本笔解封不恢复任何回收钥（其它联动照常），
      // 防止解一封即复活仍应被其它永封回收的密钥。
      const otherPermActive = activeBansFor(ban.target, now).some((b) => b.permanent && b.id !== ban.id);
      if (ban.permanent && opts.restoreKeys && !otherPermActive) {
        // R-02：仅恢复因永封回收的密钥，逐项校验回收原因与对应封禁；
        // 'payment-fraud'（订单判假回收，revokedBanId 同为本笔封禁）申诉推翻
        // 判假时同路径恢复——判假是封禁结论的一部分，结论被推翻回收即失去依据。
        // 【DEV-1 施工线偏差，待门二裁定】恢复匹配在 R-02 原「revokedBanId===本笔」
        // 之外放宽为「回收源封禁已非 active」：liftAllActiveBans 按台账序逐笔解，
        // 回收源封禁恒在前——只认本笔时先解它会被上方余封守卫挡下、随后解余封
        // 时又不匹配，钥将永久卡 revoked（全解反而不恢复）。本放宽仅在
        // !otherPermActive（已无任何生效永封）时生效，不改变「有余封不恢复」。
        for (const k of accountKeys(ban.target)) {
          const ownerBanGone = k.revokedBanId === ban.id
            || (k.revokedBanId && !state.bans.some((b) => b.id === k.revokedBanId && b.status === 'active'));
          if (k.lifecycle === 'revoked' && (k.revokedReason === 'permaban' || k.revokedReason === 'payment-fraud') && ownerBanGone) {
            if (k.recycledWhileUnactivated) {
              // 回收时未激活未起算：恢复原状，不落到期点、不起算（裁决批⑥）
              k.lifecycle = 'unactivated'; k.expiresBaseMs = null; k.timing = 'none'; k.pausedAccumMs = 0; k.pauseStartMs = null;
            } else {
              // 恢复口径（F-2 新增范围修复）：以「回收时是否已激活」为准
              // （recycledWhileUnactivated=false 即回收前已激活），不按槽位
              // 推断——#24 一键兑换激活的密钥可以已激活但尚未绑任何设备，
              // 按槽位推断会把它误降为未激活却带着在跑的到期点，状态自相矛盾。
              k.lifecycle = 'activated';
              if (k.plan === 'permanent') {
                // DS-R01 B2：永久钥无到期点，恢复只还原生命周期与计时态。
                // 计时态回 'none'——activateKey 对永久钥从不起算（plan.days
                // 为 null），封禁前其 timing 恒为 'none'，不得留 exhausted
                // 或因恢复动作起算。
                k.pausedAccumMs = 0; k.pauseStartMs = null; k.timing = 'none';
              } else if (k.expiresBaseMs) { k.expiresBaseMs = now + (k.remainingSecAtRecycle || 0) * 1000; k.pausedAccumMs = 0; k.pauseStartMs = null; k.timing = 'active'; }
            }
            k.everBanned = true; k.revokedReason = null; k.revokedBanId = null; k.recycledWhileUnactivated = false;
          }
        }
      }
      syncAccountLinkage(ban.target, now);
    }
    save();
  }

  // ---------- 密钥 ----------
  function genKeyString() {
    for (let attempt = 0; attempt < 20; attempt++) {
      const parts = [];
      for (let s = 0; s < 5; s++) { let p = ''; for (let i = 0; i < 5; i++) p += KEY_ALPHABET[crypto.randomInt(KEY_ALPHABET.length)]; parts.push(p); }
      const str = parts.join('-');
      if (!state.keyStrHashes[sha(str)]) return str; // R-01：冲突自动重试
    }
    throw new Error('key-gen-collision');
  }
  const deferredIssueCommit = Symbol('commit with enclosing ledger transaction');
  function issueKey(username, planId, source, now, meta, transaction) {
    const plan = PLANS[planId]; if (!plan || plan.pro) throw new Error('bad-plan');
    // DS-R01 B3（license-batch-20261029）：来源三分——paid 付费／free 免费发放／
    // points 积分兑换（福利中心专用）。网页门只认 paid，points 与 free 同落
    // 非付费侧、不开网页；generateUnboundKey 不放行 points（站长生成面无此档）。
    if (source !== 'paid' && source !== 'free' && source !== 'points' && source !== 'invite') throw new Error('source-required');
    ensureAccount(username, now, {});
    const str = genKeyString();
    const rec = {
      id: 'key_' + crypto.randomBytes(6).toString('hex'), str, username, plan: planId, planName: plan.name,
      source, createdAt: now,
      lifecycle: 'unactivated', link: 'normal', timing: 'none',
      // 计时自激活起算（站长 2026-10-25 19:46 裁决批⑥，覆盖 16:53 的购买
      // 起算）：发码时不落到期点，未激活不过期（长期有效）；首次激活时由
      // activateKey 按套餐天数＋extraDays 落 expiresBaseMs、自激活时刻起
      // 算满 N×24 小时。已激活密钥的既有计时/暂停/叠加口径不变。
      expiresBaseMs: null, activatedAt: null, extraDays: 0,
      pausedAccumMs: 0, pauseStartMs: null, remainingSecAtRecycle: null,
      slots: { pc: [], mobile: [] }, everBanned: false, transferredOnce: false, // #26 统一：pc/mobile 均为哈希数组（容量各 2，Pro 不限）
      orderId: (meta && meta.orderId) || null, issuedBy: (meta && meta.actor) || 'system',
      revokedReason: null, revokedBanId: null,
    };
    if (source === 'points' && meta && meta.welfareRedemptionId) {
      rec.welfareRedemptionId = meta.welfareRedemptionId;
      rec.sourceNote = '积分兑换（免费）';
    }
    // DS-R39（dsr01-fix-batch-20261029，门一 Q3 裁定「发钥即置 revoked」）：永久封禁
    // 期间发放的钥无法产生可用权益，按「发钥即已回收」落账——revokedReason/
    // revokedBanId/recycledWhileUnactivated 与 applyBan 永封回收同口径；该笔
    // 永封被 liftBan(restoreKeys) 解除时此钥恢复为未激活未起算。不抛错，
    // 避免积分兑换（先扣分后发钥）/购买发放路径异常穿透导致扣分丢权益。
    const permBanAtIssue = activeBansFor(username, now).find((b) => b.permanent);
    if (permBanAtIssue) {
      rec.remainingSecAtRecycle = plan.days ? unstartedRemainingSec(rec) : null;
      rec.recycledWhileUnactivated = true;
      rec.lifecycle = 'revoked';
      rec.revokedReason = 'permaban';
      rec.revokedBanId = permBanAtIssue.id;
      rec.timing = 'exhausted';
      rec.revokedAt = now;
      rec.revokedBy = rec.issuedBy;
    }
    state.keys[rec.id] = rec; state.keyStrHashes[sha(str)] = rec.id;
    // 重新获得密钥：转赠领取后的原主人 G1 门标记与强制下线指令一并解除（17:29）
    const acct2 = state.accounts[username];
    if (acct2 && acct2.transferOutGate) delete acct2.transferOutGate;
    syncAccountLinkage(username, now);
    if (transaction !== deferredIssueCommit) save();
    return rec;
  }
  function lookupWelfareKey(username, id) {
    const direct = accountKeys(username).filter((k) => k.source === 'points' && k.welfareRedemptionId === id);
    const stacked = accountKeys(username).filter((k) => k.welfareStamps && k.welfareStamps[id]);
    if (direct.length + stacked.length > 1) throw new Error('welfare grant has conflicting records');
    if (direct.length) return direct[0];
    if (!stacked.length) return null;
    const k = stacked[0]; const stamp = k.welfareStamps[id];
    // 叠加发放的权威回查视图：档位/来源按本次兑换记，目标钥本身不改标
    // （付费钥叠加积分天数后来源仍为付费、网页权益不变）。
    return Object.assign({}, k, {
      welfareRedemptionId: id, plan: stamp.plan, source: 'points',
      stacked: true, stackedDays: stamp.days,
      newExpiresMs: k.expiresBaseMs ? effectiveExpiry(k, stamp.at) : null,
    });
  }
  function issueWelfareKey(username, plan, now, id) {
    if (!/^welfare-[0-9a-f]{32}$/.test(id)) throw new Error('invalid welfare transaction identity');
    const prior = lookupWelfareKey(username, id);
    if (prior) {
      if (prior.plan !== plan) throw new Error('welfare grant has conflicting plan');
      return prior;
    }
    if (activeBansFor(username, now).length) throw new Error('welfare issuance is unavailable');
    const snapshot = structuredClone(state);
    try {
      // 积分兑换会员天数可叠加（站长 2026-12-14 令）：已有在效按天会员时
      // 不再发一把并行新钥（兑换激活后与旧钥重叠计时、白白浪费），而是把
      // 天数顺延到现有会员上——已激活的延长到期点，未激活的累计 extraDays
      // 激活时一并起算。与购买叠加同一落点口径：已激活取到期最晚者，
      // 无在用才落未激活；不叠试用钥（换卡会退役、叠上去的天数会丢），
      // 不叠永久钥（无需天数）。无在效按天会员才发新钥入待兑换列表。
      lazyExpireKeys(username, now);
      const dailyPool = activeKeys(username, now).filter((k) => k.plan !== 'permanent' && k.plan !== 'trial');
      const target = dailyPool.filter((k) => k.lifecycle === 'activated').sort((a, b) => effectiveExpiry(b, now) - effectiveExpiry(a, now))[0]
        || dailyPool.filter((k) => k.lifecycle === 'unactivated').sort((a, b) => a.createdAt - b.createdAt)[0]
        || null;
      if (target) {
        const days = PLANS[plan].days;
        if (target.expiresBaseMs) target.expiresBaseMs += days * 86400000;
        else target.extraDays = (target.extraDays || 0) + days;
        const stamps = target.welfareStamps || (target.welfareStamps = {});
        stamps[id] = { plan, days, at: now };
        appendLine(bansLog, { ev: 'welfare-days-stacked', username, keyId: target.id, plan, days, at: now });
        save();
        return lookupWelfareKey(username, id);
      }
      return issueKey(username, plan, 'points', now, { actor: 'points-welfare', welfareRedemptionId: id });
    } catch (e) {
      // save() can throw only before it commits state.json; mirror publication
      // is best-effort and handles its own errors. Drop only uncommitted memory.
      state = snapshot;
      throw e;
    }
  }
  // ---------- 站长生成不绑账号钥串（站长 2026-10-26 13:54 令） ----------
  // 与 issueKey 的区别：不绑任何账号（username=null）、不建账号、不联动
  // 任何账号状态。钥入同一许可台账，形态与转售未激活钥一致（未激活、
  // 未起算、长期有效），归属在首个粘贴兑换时由 claimByKeyString 的生成
  // 钥分支落定。来源在生成时定版：paid 开通网页版、free 不开通（#⑥ 与
  // ledger source 口径，与后台「给账号发放」同一套来源语义）。生成记
  // generatedBy/generatedAt 供站长后台「生成记录」对账，认领后仍保留。
  function generateUnboundKey(planId, source, now, meta) {
    const plan = PLANS[planId]; if (!plan || planId === 'trial' || plan.pro || plan.rewardOnly) throw new Error('bad-plan');
    if (source !== 'paid' && source !== 'free') throw new Error('source-required');
    const actor = (meta && meta.actor) || 'owner-admin';
    const str = genKeyString();
    const rec = {
      id: 'key_' + crypto.randomBytes(6).toString('hex'), str, username: null, plan: planId, planName: plan.name,
      source, createdAt: now,
      lifecycle: 'unactivated', link: 'normal', timing: 'none',
      expiresBaseMs: null, activatedAt: null, extraDays: 0,
      pausedAccumMs: 0, pauseStartMs: null, remainingSecAtRecycle: null,
      slots: { pc: [], mobile: [] }, everBanned: false, transferredOnce: false,
      orderId: null, issuedBy: actor,
      revokedReason: null, revokedBanId: null,
      unbound: true, generatedBy: actor, generatedAt: now, claimedBy: null, claimedAt: null,
    };
    state.keys[rec.id] = rec; state.keyStrHashes[sha(str)] = rec.id;
    appendLine(bansLog, { ev: 'key-generated-unbound', keyId: rec.id, plan: planId, source, by: actor, at: now });
    save();
    return rec;
  }
  // 生成记录（站长后台对账面）：仅生成钥（generatedBy 在册者），新者
  // 在前。全文串只回「未认领」者（站长交付对方用、刷新不丢）；已认领/
  // 已作废只回掩码。状态派生（门二 BUG-1 整改，按 revokedReason 分流）：
  // revoked 且 revokedReason=generated-void＝站长主动作废（voided）；
  // revoked 且已有认领人＝认领后被回收（claimed-revoked：封禁回收
  // permaban／订单判假 payment-fraud／升永久 upgrade-permanent 等），
  // 认领人信息保留供对账；revoked 且未认领又非 generated-void＝理论面
  // （封禁回收按账号遍历、username=null 永不命中，当前不可达），派生
  // revoked 并回 revokedReason 供页面如实标注。其余：username 已落定
  // ＝已认领，未落定＝未认领。
  function listGeneratedKeys(limit) {
    const cap = Math.max(1, Math.min(100, Number(limit) || 30));
    return Object.values(state.keys)
      .filter((k) => k.generatedBy)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, cap)
      .map((k) => ({
        id: k.id,
        str: (k.username == null && k.lifecycle === 'unactivated') ? k.str : null,
        masked: maskKey(k.str),
        plan: k.plan, planName: k.planName, source: k.source, sourceNote: k.sourceNote || null,
        createdAt: k.createdAt, generatedBy: k.generatedBy,
        status: k.lifecycle === 'revoked'
          ? (k.revokedReason === 'generated-void' ? 'voided' : (k.username ? 'claimed-revoked' : 'revoked'))
          : (k.username ? 'claimed' : 'unclaimed'),
        claimedBy: k.claimedBy || k.username || null, claimedAt: k.claimedAt || null,
        revokedReason: k.revokedReason || null,
        lifecycle: k.lifecycle,
      }));
  }
  // 生成钥作废（P6-GK2 最小作废面，站长后台生成记录行「作废」钮专用）：
  // 仅限未认领的生成钥（generatedBy 在册、unbound 且 username 未落定）；
  // 已认领钥归账号处置面，不走此路；已作废拒绝重复作废。置 revoked 后
  // 认领侧在生成钥分支以 lifecycle!==unactivated 统一回 KEY_INVALID，
  // 串哈希留档不变、永不再生成。revokedReason=generated-void 不与封禁
  // 推翻路径的 permaban/payment-fraud 混淆（revokedBanId 恒 null）。
  function voidGeneratedKey(keyId, now, meta) {
    const k = state.keys[keyId];
    if (!k || !k.generatedBy || !k.unbound || k.username != null) {
      return { ok: false, code: 'NOT_VOIDABLE', msg: '该密钥不能在此作废：仅未认领的生成密钥可作废，已认领的请走账号处置。' };
    }
    if (k.lifecycle === 'revoked') {
      return { ok: false, code: 'ALREADY_VOIDED', msg: '该生成密钥已作废。' };
    }
    const actor = (meta && meta.actor) || 'owner-admin';
    k.lifecycle = 'revoked'; k.revokedReason = 'generated-void'; k.revokedAt = now; k.revokedBy = actor;
    appendLine(bansLog, { ev: 'key-generated-voided', keyId: k.id, plan: k.plan, source: k.source, by: actor, at: now });
    save();
    return { ok: true, keyId: k.id, maskedKey: maskKey(k.str) };
  }
  // 账号密钥收回（P6-GK3，站长 2026-10-26 14:53 令，站长后台「账号
  // 列表」行内「收回密钥」专用）：把账号名下全部在效密钥（unactivated/
  // activated）一次性置 revoked，revokedReason='admin-reclaim'。
  // 字段口径复用 applyBan 永封回收支（剩余秒数快照＋timing exhausted）
  // 与 voidGeneratedKey（revokedAt/revokedBy 落账＋bansLog 台账行）。
  // 与永封回收的分歧三处（DESIGN.md 三）：①覆盖全部套餐含永久与试用
  // （无封禁兜底，不全收账号回不到未激活态）；②显式清空绑定槽位并在
  // 回执/台账留释放数（永封保留 slots 是给 liftBan 恢复保真，本路无
  // 恢复路径，保留只会让状态视图把已释放名额继续报成占用）；③结构性
  // 不可恢复——liftBan 恢复支只认 revokedReason∈{permaban,
  // payment-fraud} 且 revokedBanId===ban.id，本路 reason 不同且
  // revokedBanId 恒 null，任何现行解封/改判/申诉路径都碰不到。
  // 该钥名下 pending 转赠（含待领取）随钥死同步以 endTransfer 终结
  // （与 expireTransfers 对死钥的终态同款）。不建封禁记录、不碰
  // keyStrHashes。2026-12-13 修复：收回同步结束账号维试用窗并清试用
  // 槽，否则试用在期账号收回后仍可登录（站长实测）。Pro 为独立权益，
  // 不随普通密钥收回清零，回执明示 proUntil 供站长核对。
  function reclaimAccountKeys(username, now, meta) {
    const acct = state.accounts[username];
    if (!acct) return { ok: false, code: 'ACCOUNT_NOT_FOUND', msg: '该账号没有许可记录，无需收回。' };
    const actor = (meta && meta.actor) || 'owner-admin';
    // 先落到期（与 evaluate/buildStatusView 的读时落账同口径）：已过期未落账的钥
    // 不算在效，收回范围与 activeKeys 的在效判定对齐（DeepSeek 门二确信缺陷 #3 整改）。
    lazyExpireKeys(username, now);
    expireDeadPausedKeys(username, now); // 暂停态死钥同批落账（门二复核 S1 整改）
    const targets = accountKeys(username).filter((k) => k.lifecycle === 'unactivated' || k.lifecycle === 'activated');
    const trialWasActive = !!(acct.trial && acct.trial.expiresMs > now);
    if (!targets.length && !trialWasActive) return { ok: false, code: 'NO_LIVE_KEYS', msg: '该账号名下没有可收回的密钥。' };
    const reclaimed = [];
    for (const k of targets) {
      const releasedSlots = { pc: slotCount(k, 'pc'), mobile: slotCount(k, 'mobile') };
      // 永久钥无期限，快照记 null 而非 0 秒（DeepSeek 门二存疑 D2 核实成立后整改）；
      // 其余按既有两分支（已定到期点的算剩余秒、未起算的算未起算余量）。
      k.remainingSecAtRecycle = (PLANS[k.plan] && PLANS[k.plan].days)
        ? (k.expiresBaseMs
          ? Math.max(0, Math.floor((effectiveExpiry(k, now) - now) / 1000))
          : unstartedRemainingSec(k))
        : null;
      k.recycledWhileUnactivated = (k.activatedAt == null);
      const wasLifecycle = k.lifecycle;
      k.lifecycle = 'revoked'; k.revokedReason = 'admin-reclaim'; k.revokedBanId = null;
      k.revokedAt = now; k.revokedBy = actor; k.timing = 'exhausted'; k.pauseStartMs = null;
      k.slots = { pc: [], mobile: [] };
      for (const t of state.transfers) {
        if (t.status === 'pending' && t.keyId === k.id) endTransfer(t, 'key-expired', 'key-reclaimed', now);
      }
      reclaimed.push({
        keyId: k.id, maskedKey: maskKey(k.str), plan: k.plan, planName: k.planName,
        source: k.source, wasLifecycle, releasedSlots, remainingSec: k.remainingSecAtRecycle,
      });
    }
    // 台账汇总释放数与回执同源（逐钥 releasedSlots 之和），兑现设计 §一
    // 「释放数写进回执与台账」（写码参与对照 C-05 采纳；§四清单已回填）。
    const releasedTotal = reclaimed.reduce((a, x) => ({ pc: a.pc + x.releasedSlots.pc, mobile: a.mobile + x.releasedSlots.mobile }), { pc: 0, mobile: 0 });
    let trialEnded = false;
    if (trialWasActive) { acct.trial.expiresMs = now; acct.trial.endedByReclaimAt = now; trialEnded = true; }
    if (acct.trialSlots) acct.trialSlots = emptySlots();
    const proUntil = (typeof acct.proUntil === 'number' && acct.proUntil > now) ? acct.proUntil : null;
    appendLine(bansLog, { ev: 'key-admin-reclaimed', username, keyIds: reclaimed.map((r) => r.keyId), plans: reclaimed.map((r) => r.plan), releasedSlots: releasedTotal, trialEnded, proUntil, by: actor, at: now });
    save();
    return { ok: true, username, reclaimed, trialEnded, proUntil };
  }
  // 暂停态死钥落账：冻结/封禁的联动暂停（syncAccountLinkage）不先落到期，
  // 钥在名义到期之后才被暂停时，到期点滑动公式下其剩余恒 ≤0、永不复活；
  // lazyExpireKeys 按既有语义整体跳过 paused，此形态由本函数在本批收回/
  // 预览口径内单独落为 expired，保证列表计数/preview/core 三处一致
  // （DeepSeek 门二复核存疑 S1 核实成立后整改）。健康暂停钥的
  // effectiveExpiry 恒 >now，永不被此函数触碰。
  function expireDeadPausedKeys(username, now) {
    let changed = false;
    for (const k of accountKeys(username)) {
      if ((k.lifecycle === 'unactivated' || k.lifecycle === 'activated') && k.timing === 'paused' && effectiveExpiry(k, now) <= now) {
        k.lifecycle = 'expired'; k.timing = 'exhausted'; k.pauseStartMs = null; changed = true;
        appendLine(bansLog, { ev: 'key-expired', keyId: k.id, username, at: now });
      }
    }
    if (changed) save();
  }
  function lazyExpireKeys(username, now) {
    let changed = false;
    // 先同步冻结暂停/解冻恢复（及存量旧版 Pro 暂停恢复），再做到期翻转；
    // Pro 本身不暂停普通计时，普通钥到期不因 Pro 在效而延后。
    changed = syncAccountLinkage(username, now) || changed;
    for (const k of accountKeys(username)) {
      if ((k.lifecycle === 'unactivated' || k.lifecycle === 'activated') && k.expiresBaseMs && k.timing !== 'paused' && effectiveExpiry(k, now) <= now) {
        k.lifecycle = 'expired'; k.timing = 'exhausted'; changed = true;
        appendLine(bansLog, { ev: 'key-expired', keyId: k.id, username, at: now });
      }
    }
    if (changed) save();
  }

  // ---------- F-05 名额预留 ----------
  // 未绑定设备被放行前必须先原子占槽：本模块是单进程单写者，查槽→slotAdd→
  // save() 全程同步、无 await 间隙，并发请求在事件循环里逐个串行执行，
  // 不会出现两台设备同时看到空槽、双双放行超额。save() 失败回滚占槽并
  // 抛错（fail-closed），绝不放行未落盘的预留。已占槽设备重复判定幂等。
  // 候选＝已激活在效钥（试用钥发放即已激活，同在此列）；账号只有试用窗、
  // 无试用钥（存量/开通未确认残留）时占账号级 trialSlots，口径同 SLOT_CAPS。
  function reserveDeviceSlot(username, deviceHash, platform, now) {
    const slot = platform === 'mobile' ? 'mobile' : 'pc';
    const acct = state.accounts[username];
    const cap = proState(username, now).proActive ? Infinity : (SLOT_CAPS[slot] || 1);
    const gateKeys = activeKeys(username, now).filter((k) => k.lifecycle === 'activated');
    const trialActive = !!(acct && acct.trial && acct.trial.expiresMs > now);
    if (!gateKeys.length && !trialActive) return { ok: false, code: 'NO_ENTITLEMENT', slot };
    // 已占槽（任一在效钥或试用槽）直接幂等放行，不重复占。
    const boundKey = gateKeys.find((k) => slotHas(k, slot, deviceHash));
    if (boundKey) return { ok: true, already: true, slot, keyId: boundKey.id };
    if (acct && acct.trialSlots && slotHas({ slots: acct.trialSlots }, slot, deviceHash)) {
      return { ok: true, already: true, slot, trial: true };
    }
    // 账号级聚合已满 → G3，第二把空槽也不放行（Pro cap=Infinity 不拦）。
    if (accountSlotHashes(username, slot, now).size >= cap) return { ok: false, code: 'G3', slot, trial: !gateKeys.length && trialActive };
    // 优先占付费/非试用钥的槽，试用钥兜底；同档按创建时间先者。
    const candidates = gateKeys.slice().sort((a, b) =>
      ((a.plan === 'trial') - (b.plan === 'trial')) || ((a.createdAt || 0) - (b.createdAt || 0)));
    const target = candidates.find((k) => slotCount(k, slot) < cap);
    if (target) {
      slotAdd(target, slot, deviceHash);
      try { save(); } catch (err) {
        if (slot === 'mobile') target.slots.mobile = target.slots.mobile.filter((h) => h !== deviceHash);
        else target.slots.pc = target.slots.pc.filter((h) => h !== deviceHash);
        throw err;
      }
      return { ok: true, reserved: true, slot, keyId: target.id, trial: target.plan === 'trial' };
    }
    if (!gateKeys.length && trialActive) {
      if (!acct.trialSlots) acct.trialSlots = emptySlots();
      migrateSlots(acct.trialSlots ? { slots: acct.trialSlots } : acct);
      if (slotCount({ slots: acct.trialSlots }, slot) >= cap) return { ok: false, code: 'G3', slot, trial: true };
      slotAdd({ slots: acct.trialSlots }, slot, deviceHash);
      try { save(); } catch (err) {
        if (slot === 'mobile') acct.trialSlots.mobile = acct.trialSlots.mobile.filter((h) => h !== deviceHash);
        else acct.trialSlots.pc = acct.trialSlots.pc.filter((h) => h !== deviceHash);
        throw err;
      }
      return { ok: true, reserved: true, slot, trial: true };
    }
    return { ok: false, code: 'G3', slot };
  }

  // ---------- 许可判定（登录门） ----------
  function evaluate(username, now, ctx) {
    ctx = ctx || {};
    // QFClash 已全删（2026-11-05 站长令）：渠道只剩 web/software，
    // 任何其他 channel 值（含残留的 qfclash）一律按 software 口径判，
    // 不再有免槽位/免绑定的内嵌渠道分支。
    ctx = Object.assign({}, ctx, { channel: ctx.channel === 'web' ? 'web' : 'software' });
    const cfg = readConfig();
    expireBans(now); lazyExpireKeys(username, now);
    ensureAccount(username, now, {});
    const acct = state.accounts[username];
    const bans = activeBansFor(username, now);
    const deviceHash = ctx.deviceCode ? sha(ctx.deviceCode) : null;
    const devBan = deviceHash ? activeDeviceBan(deviceHash, now) : null;
    const base = { username, shadow: cfg.shadow, enforce: enforceFor(cfg, [username]) };
    if (devBan && ctx.channel === 'software') return Object.assign(base, { allow: false, code: 'DEVICE_BANNED', banId: devBan.id, msgCode: 'L3' });
    if (deviceHash && ctx.channel === 'software' && state.deviceReviews.some((r) => r.deviceHash === deviceHash && r.status === 'pending')) {
      return Object.assign(base, { allow: false, code: 'DEVICE_REVIEW', msgCode: 'L3R', note: 'device-review-pending' });
    }
    if (bans.length) {
      const perm = bans.find((b) => b.permanent);
      if (perm) return Object.assign(base, { allow: false, code: 'BAN_PERM', banId: perm.id, banCode: perm.code, banCategory: perm.publicReason || null, msgCode: perm.code === 'B6' ? 'L2' : 'L4' });
      const b = bans[0];
      return Object.assign(base, { allow: false, code: 'BAN_UNTIL', banId: b.id, banCode: b.code, banCategory: b.publicReason || null, endsAt: b.endsAt, msgCode: b.code === 'B10' ? 'L12' : 'L5' });
    }
    const keys = activeKeys(username, now);
    // DS-R01 P0 修复（2026-10-26）：门控只认已激活钥。未激活钥 effectiveExpiry
    // ＝Infinity（未起算），若计入门控集，买钥/发钥后不激活即可三面放行且
    // 计时永不启动（实证 PROOF.md S1/S2/S7/S8）。activeKeys 本身保留未激活
    // 语义供展示与主钥选取（DK 口径不动）；此处派生门控集 gateKeys 与待激活
    // 集 pendingKeys——待激活集命中时回 G1 未激活（激活入口在 G1 面内，
    // #46/#48 合法面不受影响），排在 G5/G2 之前：名下有待激活新钥时先引导
    // 激活，不误报过期/试用结束。与双池设计（DESIGN-dualkey §8「在用钥＝
    // 已激活」）同向。
    const gateKeys = keys.filter((k) => k.lifecycle === 'activated');
    const pendingKeys = keys.filter((k) => k.lifecycle === 'unactivated');
    const hasAnyKey = accountKeys(username).length > 0;
    const expiredDaily = accountKeys(username).some((k) => k.lifecycle === 'expired' && k.plan !== 'trial');
    // G5 附带最近到期点，供三端拦截面渲染「已于 X 到期」（裁决批①）
    const g5ExpiryMs = (() => { const xs = accountKeys(username).filter((k) => k.lifecycle === 'expired' && k.plan !== 'trial' && k.expiresBaseMs); return xs.length ? Math.max.apply(null, xs.map((k) => effectiveExpiry(k, now))) : null; })();
    const expiredTrial = accountKeys(username).some((k) => k.lifecycle === 'expired' && k.plan === 'trial');
    // DS-R23 P3-1：试用窗到期时间只认有限数值——expiresMs 缺失/null 时 null 会被 <= 误判为已过期；
    // G2 携带的到期时间优先取试用窗记录，缺失时从已过期试用钥的实际到期点回收，再缺为 null。
    const g2TrialExpiresMs = (winExp) => {
      if (typeof winExp === 'number' && isFinite(winExp)) return winExp;
      const tk = accountKeys(username).find((x) => x.lifecycle === 'expired' && x.plan === 'trial');
      if (!tk) return null;
      const e = effectiveExpiry(tk, now);
      return (typeof e === 'number' && isFinite(e)) ? e : null;
    };
    const trialWinExp = (acct.trial && typeof acct.trial.expiresMs === 'number' && isFinite(acct.trial.expiresMs)) ? acct.trial.expiresMs : null;
    const trialOver = expiredTrial || (trialWinExp !== null && trialWinExp <= now);
    // 转赠领取后原主人回 G1（站长 2026-10-25 17:29 定版）：名下已无有效密钥、
    // 无其他按天过期钥（那是 G5）、试用也不在有效期内时，一律按未激活 G1
    // 拦截并带 forceLogout 标志——不再落 G2/G4。标记在领取落盘时置位
    // （transferOutGate），账号重新获得有效密钥（发码/购买）时清除。
    if (!keys.length && acct.transferOutGate && !expiredDaily && !(acct.trial && acct.trial.expiresMs > now)) {
      return Object.assign(base, { allow: false, code: 'G1', msgCode: 'L9', forceLogout: true, transferOutGate: true });
    }
    if (ctx.channel === 'web') {
      const paidValid = gateKeys.some((k) => hasPaidWebEntitlement(k));
      if (paidValid) return Object.assign(base, { allow: true, code: 'OK' });
      // 最新口径（详版 M-L51/55，2026-12-13 翻门）：试用 3 天仅 Win/Android，
      // 网页版远控须真实付费权益；2026-10-28 试用网页放行旧令明确废止。
      // 试用在期走 G4「网页版尚未开通」（非 G2 试用已到期）；积分 Pro/免费
      // 来源钥不计真实付费，同样不满足 Web 资格。存量试用网页登录上线后
      // 将被拦，属预期翻门（回滚=恢复本段试用放行 + webEnabled 试用项）。
      if (acct.trial && acct.trial.expiresMs > now) return Object.assign(base, { allow: false, code: 'G4', msgCode: 'L13', trial: true, trialExpiresMs: acct.trial.expiresMs });
      if (pendingKeys.length) return Object.assign(base, { allow: false, code: 'G1', msgCode: 'L9' });
      if (expiredDaily && !gateKeys.length) return Object.assign(base, { allow: false, code: 'G5', msgCode: 'L14', keyExpiresMs: g5ExpiryMs });
      // 红线（试用到期照旧硬拦）落点单列 G2：G4 文案已改为只针对免费来源钥
      // （赠送/活动发放/积分兑换），不能再承接「试用到期」，否则会把用户的试用钥
      // 说成赠送/活动钥，并丢掉到期时间与「购买后继续」引导。
      // 边界：用 <= now 判过期，与 software 等号口径一致，且不依赖 lazyExpireKeys
      // 何时把试用钥翻成 expired；名下仍有非试用已激活钥（如赠送钥）时不下 G2，让其落 G4
      // 走「免费来源钥不含网页版」文案。
      const hasActivatedNonTrial = gateKeys.some((k) => k.plan !== 'trial');
      if (trialOver && !hasActivatedNonTrial) return Object.assign(base, { allow: false, code: 'G2', msgCode: 'L8', trialExpiresMs: g2TrialExpiresMs(trialWinExp) });
      // 存量老用户（无试用、无任何密钥记录）在网页端同样走 G1（设计稿 G1 拦截面含网页版）；
      // 免费来源持钥者走 G4。
      if (!hasAnyKey && !acct.trial) return Object.assign(base, { allow: false, code: 'G1', msgCode: 'L9' });
      return Object.assign(base, { allow: false, code: 'G4', msgCode: 'L13' });
    }
    // software 渠道
    if (gateKeys.length) {
      if (ctx.deviceCode && ctx.platform) {
        // F-05：未绑定设备放行前原子预留占槽（试用钥同在 gateKeys 内，
        // 同口径）；每把在效钥该类槽位全满才 G3（DS-R31＋#26 容量口径不变）。
        const r = reserveDeviceSlot(username, deviceHash, ctx.platform, now);
        if (!r.ok) return Object.assign(base, { allow: false, code: 'G3', msgCode: 'L10' });
        return Object.assign(base, { allow: true, code: 'OK', slotReserved: !!r.reserved, slotAlready: !!r.already });
      }
      return Object.assign(base, { allow: true, code: 'OK' });
    }
    if (acct.trial && acct.trial.expiresMs > now) {
      // F-05 试用同理：只有试用窗、无试用钥时占账号级试用槽，满额 G3。
      if (ctx.deviceCode && ctx.platform) {
        const r = reserveDeviceSlot(username, deviceHash, ctx.platform, now);
        if (!r.ok) return Object.assign(base, { allow: false, code: 'G3', msgCode: 'L10', trial: true, trialExpiresMs: acct.trial.expiresMs });
        return Object.assign(base, { allow: true, code: 'OK', trial: true, trialExpiresMs: acct.trial.expiresMs, slotReserved: !!r.reserved, slotAlready: !!r.already });
      }
      return Object.assign(base, { allow: true, code: 'OK', trial: true, trialExpiresMs: acct.trial.expiresMs });
    }
    if (pendingKeys.length) return Object.assign(base, { allow: false, code: 'G1', msgCode: 'L9' });
    // 付费钥过期优先判 G5（已付费用户），无付费钥过期才落 G2——两状态严格区分（17:01 定版）
    if (expiredDaily) return Object.assign(base, { allow: false, code: 'G5', msgCode: 'L14', keyExpiresMs: g5ExpiryMs });
    if (trialOver) return Object.assign(base, { allow: false, code: 'G2', msgCode: 'L8', trialExpiresMs: g2TrialExpiresMs(trialWinExp) });
    return Object.assign(base, { allow: false, code: 'G1', msgCode: 'L9' });
  }

  // ---------- 设备上报 / B6（16:53 裁决：废止即时永封，改待审） ----------
  // 一设备出现第二个账号：不自动封禁。生成「设备异常待审记录」进审核队列，
  // 裁决前该设备码暂停新登录（只拦不封，提示「设备异常登录」），并要求壳侧
  // 强制登出该设备上的相关会话（响应 forceLogout 标记）。裁决「违规成立」
  // 才执行两账号永封＋封设备码；「不成立」关闭记录不留封禁；拿不准标转站长。
  function reportDevice(username, deviceCode, platform, now) {
    ensureAccount(username, now, {});
    const dh = sha(deviceCode);
    let d = state.deviceAccounts[dh];
    if (!d) { d = state.deviceAccounts[dh] = { accounts: [], banned: false, platform, reviewedPairs: [] }; }
    if (!d.accounts.includes(username)) d.accounts.push(username);
    let review = null;
    if (d.accounts.length >= 2 && !d.banned) {
      const pairKey = d.accounts.slice().sort().join('|');
      const open = state.deviceReviews.find((r) => r.deviceHash === dh && r.status === 'pending');
      if (!open && !(d.reviewedPairs || []).includes(pairKey)) {
        review = {
          id: 'drev_' + crypto.randomBytes(6).toString('hex'), deviceHash: dh, platform,
          accounts: d.accounts.slice(), status: 'pending', escalated: false,
          createdAt: now, decidedAt: null, decidedBy: null, decision: null,
          evidence: 'same-device-multi-account',
        };
        state.deviceReviews.push(review);
        queueOwnerMail('QFRemote 设备异常待审 ' + review.id, { reviewId: review.id, accounts: review.accounts, platform });
        appendLine(bansLog, { ev: 'device-review-created', id: review.id, device: dh.slice(0, 12), accounts: review.accounts, at: now });
      } else if (open) review = open;
    }
    save();
    const suspended = !!(state.deviceReviews.find((r) => r.deviceHash === dh && r.status === 'pending'));
    // 17:29：转赠领取后原主人的软件会话同样走 forceLogout 通道下线
    const gateForce = !!forceLogoutState(username, now);
    // F-05：上报即预留占槽（与 evaluate 同一原子路径，重复上报幂等）；
    // 封禁/待审/转赠门下不占槽，无权益（NO_ENTITLEMENT）不占槽——放行与否
    // 仍由紧随其后的 evaluate 判定，满额时 evaluate 回 G3。
    let slot = null;
    if (!suspended && !gateForce && !d.banned && !activeBansFor(username, now).length && !activeDeviceBan(dh, now)) {
      lazyExpireKeys(username, now);
      slot = reserveDeviceSlot(username, dh, platform, now);
    }
    return { deviceHash: dh, accounts: d.accounts.length, banned: !!d.banned, reviewPending: suspended, reviewId: review ? review.id : null, forceLogout: suspended || gateForce, transferOutGate: gateForce, slotReserved: !!(slot && slot.reserved), slotAlready: !!(slot && slot.already), slotFull: !!(slot && !slot.ok && slot.code === 'G3') };
  }
  // 转赠领取后原主人的强制下线状态（17:29）：标记在领取落盘瞬间置于转出方
  // 账号（transferOutGate），且其名下确无有效密钥、无在期试用时生效；账号
  // 重新获得有效密钥即自动失效（issueKey 清除标记）。供 evaluate /
  // reportDevice / 扩展服务（心跳与会话撤销）同一口径查询。
  function forceLogoutState(username, now) {
    const acct = state.accounts[username];
    if (!acct || !acct.transferOutGate) return null;
    // DS-R30（dsr01-fix-batch-20261029）：与 evaluate 同口径先做读时过期翻转，避免已到期未翻的按天钥
    // 漏判 expiredDaily，导致转赠后原主人经 G1 强下线的门被错误保持。
    lazyExpireKeys(username, now);
    if (activeKeys(username, now).length) return null;
    if (acct.trial && acct.trial.expiresMs > now) return null;
    // DS-R30：expiredDaily 排除且优先于 G1，与 evaluate 转赠门一致；
    // 不存在非试用过期钥时才可落 G1 强制下线。
    const expiredDaily = accountKeys(username).some((k) => k.lifecycle === 'expired' && k.plan !== 'trial');
    if (expiredDaily) return null;
    return { active: true, since: acct.transferOutGate.at, transferId: acct.transferOutGate.transferId, keyId: acct.transferOutGate.keyId, gateAfter: 'G1' };
  }
  function decideDeviceReview(reviewId, decision, actor, now) {
    const r = state.deviceReviews.find((x) => x.id === reviewId);
    if (!r) return { ok: false, code: 'NOT_FOUND' };
    if (r.status !== 'pending') return { ok: false, code: 'ALREADY_DECIDED', status: r.status };
    if (decision === 'escalate') { r.escalated = true; save(); return { ok: true, escalated: true }; }
    if (decision === 'dismissed') {
      r.status = 'closed'; r.decision = 'dismissed'; r.decidedAt = now; r.decidedBy = actor;
      const d = state.deviceAccounts[r.deviceHash];
      if (d) { d.reviewedPairs = d.reviewedPairs || []; const pk = r.accounts.slice().sort().join('|'); if (!d.reviewedPairs.includes(pk)) d.reviewedPairs.push(pk); }
      appendLine(bansLog, { ev: 'device-review-dismissed', id: r.id, by: actor, at: now });
      save();
      return { ok: true, dismissed: true };
    }
    if (decision === 'violation') {
      r.status = 'closed'; r.decision = 'violation'; r.decidedAt = now; r.decidedBy = actor;
      for (const t of r.accounts) applyBan({ targetType: 'account', target: t, code: 'B6', permanent: true, actor: 'review-' + actor, evidence: 'device-review-' + r.id }, now);
      applyBan({ targetType: 'device', target: r.deviceHash, code: 'B6', permanent: true, actor: 'review-' + actor, evidence: 'device-review-' + r.id }, now);
      appendLine(bansLog, { ev: 'device-review-violation', id: r.id, by: actor, at: now });
      save();
      return { ok: true, violation: true, accounts: r.accounts };
    }
    return { ok: false, code: 'VALIDATION' };
  }
  // #38 站长改判（仅站长后台 actor='owner' 带 override 调用；助手接口永不
  // 走此路径）：已裁定的设备异常记录可反向改判。违规→不成立：解除本记录
  // 产生的全部生效封禁（账号封禁 restoreKeys 恢复被回收密钥、设备封禁同
  // 步解除），并把涉事账号对记入 reviewedPairs 防同对重复建单；不成立→
  // 违规：按 decideDeviceReview 违规口径补上封禁（evidence 同为
  // 'device-review-<id>'，保证再改判时能精确定位解除）。改判全程留痕
  // （overrideHistory），原结论不销毁。
  function overrideDeviceReview(reviewId, decision, actor, now) {
    const r = state.deviceReviews.find((x) => x.id === reviewId);
    if (!r) return { ok: false, code: 'NOT_FOUND' };
    if (decision !== 'violation' && decision !== 'dismissed') return { ok: false, code: 'VALIDATION' };
    if (r.status === 'pending') return decideDeviceReview(reviewId, decision, actor, now);
    if (r.decision === decision) return { ok: false, code: 'OVERRIDE_SAME_DECISION', msg: '改判结论与原结论相同，无需改判。' };
    if (!Array.isArray(r.overrideHistory)) r.overrideHistory = [];
    const hist = { at: now, by: actor, from: r.decision, to: decision };
    if (r.decision === 'violation' && decision === 'dismissed') {
      const ev = 'device-review-' + r.id;
      for (const b of state.bans.filter((x) => x.status === 'active' && x.evidence === ev)) {
        liftBan(b, now, { by: actor, restoreKeys: true });
      }
      r.decision = 'dismissed'; r.decidedAt = now; r.decidedBy = actor;
      r.overrideHistory.push(hist);
      const d = state.deviceAccounts[r.deviceHash];
      if (d) { d.reviewedPairs = d.reviewedPairs || []; const pk = r.accounts.slice().sort().join('|'); if (!d.reviewedPairs.includes(pk)) d.reviewedPairs.push(pk); }
      appendLine(bansLog, { ev: 'device-review-override-dismissed', id: r.id, by: actor, at: now });
      save();
      return { ok: true, dismissed: true, accounts: r.accounts, override: true };
    }
    if (r.decision === 'dismissed' && decision === 'violation') {
      for (const t of r.accounts) applyBan({ targetType: 'account', target: t, code: 'B6', permanent: true, actor: 'review-override-' + actor, evidence: 'device-review-' + r.id }, now);
      applyBan({ targetType: 'device', target: r.deviceHash, code: 'B6', permanent: true, actor: 'review-override-' + actor, evidence: 'device-review-' + r.id }, now);
      r.decision = 'violation'; r.decidedAt = now; r.decidedBy = actor;
      r.overrideHistory.push(hist);
      const d = state.deviceAccounts[r.deviceHash];
      if (d && Array.isArray(d.reviewedPairs)) { const pk = r.accounts.slice().sort().join('|'); d.reviewedPairs = d.reviewedPairs.filter((x) => x !== pk); }
      appendLine(bansLog, { ev: 'device-review-override-violation', id: r.id, by: actor, at: now });
      save();
      return { ok: true, violation: true, accounts: r.accounts, override: true };
    }
    return { ok: false, code: 'OVERRIDE_NOT_APPLICABLE', msg: '该记录当前情形不支持改判。' };
  }

  // ---------- 绑定 / B10 ----------
  function bindKey(username, keyStr, deviceCode, platform, now) {
    const cfg = readConfig();
    ensureAccount(username, now, {});
    const dh = sha(deviceCode);
    const rec = Object.values(state.keys).find((k) => k.str === String(keyStr || '').trim().toUpperCase());
    const fail = (code, msg) => {
      // 计犯：窗口内失败次数达阈值记一次犯（单次只提示、不计犯）
      const ab = state.bindAbuse[username] || (state.bindAbuse[username] = { attempts: [], offenseTimes: [], offenses: 0 });
      if (!Array.isArray(ab.offenseTimes)) ab.offenseTimes = [];
      ab.attempts = ab.attempts.filter((t) => now - t < cfg.b10WindowMs);
      ab.attempts.push(now);
      let offense = null;
      let offenseApplied = false;
      if (ab.attempts.length >= cfg.b10Threshold) {
        ab.attempts = [];
        // P13 结案（站长 16:59）：一年窗口——以最近一次犯次为锚，相邻犯次间隔
        // 满一年即断链清零、重新起算；一年内再犯沿链累计升级。每次犯次存时间戳。
        const YEAR = 365 * 86400000;
        let eff = 1;
        for (let i = ab.offenseTimes.length - 1; i >= 0; i--) {
          const prev = ab.offenseTimes[i];
          const newer = i === ab.offenseTimes.length - 1 ? now : ab.offenseTimes[i + 1];
          if (newer - prev < YEAR) eff += 1; else break;
        }
        offense = eff;
        const banInput = offense === 1 ? { code: 'B10', permanent: false, endsAt: now + 1 * 86400000 }
          : offense === 2 ? { code: 'B10', permanent: false, endsAt: now + 7 * 86400000 }
          : { code: 'B10', permanent: true };
        // 影子纯净（阶段 F 深查修复）：影子/名单外只记拟处置（shadowLog），
        // 犯次台账（offenseTimes/offenses）只在真实执法时落盘——否则影子期
        // 的拟犯次会污染一年窗口梯度，关影子后被追溯计犯。
        if (enforceFor(cfg, [username])) {
          ab.offenseTimes.push(now);
          ab.offenses = eff; // 有效犯次（梯度判定口径），历史时间戳全量留档
          offenseApplied = true;
          applyBan(Object.assign({ targetType: 'account', target: username, actor: 'risk-b10', evidence: 'bind-abuse-offense-' + offense }, banInput), now);
        }
        else { shadowLog({ ev: 'b10-would-offense', username, offense }); }
      }
      save();
      return { ok: false, code, msg, offense, offenseApplied };
    };
    if (!rec || rec.username !== username) return fail('KEY_INVALID', '密钥无效或不属于该账号，请核对后重试。');
    // DS-R01 B5（license-batch-20261029）：绑定前先按全局口径懒过期翻转——
    // 原实现只认 lifecycle 字面值，已到期未翻转的钥可绑定成功（占槽＋假成功）。
    // lazyExpireKeys 跳过 timing==='paused' 的钥，封禁暂停中的钥不误判过期；
    // rec 为台账对象引用，翻转后下方 expired 判定直接生效。
    lazyExpireKeys(username, now);
    if (rec.lifecycle === 'expired') return { ok: false, code: 'G5', msg: expiredText(rec, now) + '请购买新密钥。', expiredAt: rec.expiresBaseMs ? effectiveExpiry(rec, now) : null };
    if (rec.lifecycle === 'revoked') return { ok: false, code: 'KEY_REVOKED', msg: '该密钥已作废，无法绑定。' };
    const slot = platform === 'mobile' ? 'mobile' : 'pc';
    migrateSlots(rec);
    if (slotHas(rec, slot, dh)) return { ok: true, already: true, slot }; // 本设备重复确认不算失败
    // 设备已绑在账号其他在效钥/trialSlots：不重复占槽，照常激活本钥后回 already。
    if (accountSlotHashes(username, slot, now).has(dh)) {
      activateKey(rec, now);
      syncAccountLinkage(username, now);
      save();
      return { ok: true, already: true, slot };
    }
    if (!proState(username, now).proActive && (accountSlotHashes(username, slot, now).size >= SLOT_CAPS[slot] || slotCount(rec, slot) >= SLOT_CAPS[slot])) {
      // DS-R01 B4（license-batch-20261029）：槽满提示不是违规——定版「该密钥
      // 已被绑定」只提示、不计 B10 犯次。原实现走 fail() 无条件计 attempts，
      // 正常用户 10 分钟内重试 3 次即被记犯冻号。此处不经 fail()、不动
      // bindAbuse，回执形状与 fail() 一致；save() 保留上方 migrateSlots 与
      // ensureAccount 的结构落盘。
      save();
      return { ok: false, code: 'KEY_BOUND', msg: '该密钥已被绑定，无法再次绑定。普通会员合同名额为 2 台电脑和合计 2 台移动设备（Android、iPhone、iPad）；实际可绑定数量以账号当前额度为准。异常绑定行为将按《用户协议》相关约定处理。', offense: null, offenseApplied: false };
    }
    slotAdd(rec, slot, dh);
    activateKey(rec, now); // 首次绑定即激活：未起算密钥自此刻起算（裁决批⑥）
    // DS-R38（dsr01-fix-batch-20261029）：激活后立即联动账号状态——限时封禁/冻结
    // 下的新钥须即刻进入 paused（pauseStartMs=now），不再等下一次 evaluate
    // 才暂停（原实现新钥在冻结期内仍正常计时耗天数）。
    syncAccountLinkage(username, now);
    save();
    return { ok: true, slot };
  }

  // ---------- 换绑设备申诉（站长 2026-10-25 17:37 提出、18:39 确认定版，设计稿 §11.9） ----------
  // 【校验分离硬规矩（18:39 定版，验收级）】换绑是同类别槽位替换：同类槽位
  // 已占用正是换绑的前提。本节的提交资格与审核执行是独立的替换路径，
  // 严禁复用普通绑定 bindKey 的「槽满即拒」校验，严禁以「绑定数额已满」
  // 拦截换绑的提交、审核与生效。普通超额新增绑定仍走 bindKey 原路径，
  // 其 KEY_BOUND/G3 口径一字不变。
  // 槽位存储口径：slots 内保存的是设备码的 sha256 哈希（与 deviceAccounts、
  // 设备封禁台账同一口径），换绑台账中的「旧设备码/新设备码」均以此哈希落盘。
  function rebindKeyFor(username, platform, now) {
    // 目标密钥：有效密钥中优先选同类槽位已被占用的那把（换绑对象），
    // 否则取状态视图同口径的主密钥（最新创建的有效密钥）。
    const act = activeKeys(username, now);
    if (!act.length) return null;
    return act.find((k) => slotCount(k, platform) > 0) || act.slice().sort((a, b) => b.createdAt - a.createdAt)[0];
  }
  function rebindEligibility(username, deviceCode, platform, now) {
    return rebindEligibilityByHash(username, sha(String(deviceCode || '')), platform, now);
  }
  function rebindEligibilityByHash(username, dh, platform, now) {
    // 提交端资格（与执行端 executeRebind 同一判定，提交时先拦、执行时复核）：
    // 无有效密钥 / 同类槽位为空 → 不入换绑队列，引导走普通绑定；
    // 新设备已绑在本账号同槽 → 按「已绑定」收口，不产生重复绑定。
    ensureAccount(username, now, {});
    lazyExpireKeys(username, now);
    const slot = platform === 'mobile' ? 'mobile' : 'pc';
    const key = rebindKeyFor(username, slot, now);
    if (!key) return { ok: false, code: 'NO_VALID_KEY', msg: '该账号暂无有效密钥，无法换绑。请先购买密钥，再按普通方式绑定设备。' };
    // #26：pc 槽位为容量 2 的数组——非空即可换绑；新设备已在同类已绑列表
    // 内（含两台中的任一台）按 ALREADY_BOUND 收口；oldDeviceCode 记将
    // 被替换的那台＝同类槽位中最早绑定的（数组首元素）。
    const boundList = slotList(key, slot);
    // 并集判已绑：新设备绑在账号另一把钥/trialSlots 同样 ALREADY_BOUND，
    // 不替换旧设备、不重复登记（2026-12-14 多钥叠加修复附带项）。
    const unionBound = accountSlotHashes(username, slot, now);
    if (!boundList.length && !unionBound.size) return { ok: false, code: 'SLOT_EMPTY', keyId: key.id, msg: '该类设备槽位尚未绑定设备，无需换绑。请登录后按普通方式绑定本设备。' };
    if (boundList.includes(dh) || unionBound.has(dh)) return { ok: false, code: 'ALREADY_BOUND', keyId: key.id, slot, oldDeviceCode: dh, newDeviceCodeHash: dh, msg: '本设备已绑定在您的账号上，无需换绑，可直接登录使用。' };
    return { ok: true, keyId: key.id, planName: key.planName, slot, oldDeviceCode: boundList[0], newDeviceCodeHash: dh };
  }
  function executeRebind(input, now) {
    const deviceCode = String((input && input.deviceCode) || '');
    if (!deviceCode) return { ok: false, code: 'VALIDATION', msg: '换绑执行参数不完整。' };
    return executeRebindByHash({ username: input.username, platform: input.platform, newDeviceCodeHash: sha(deviceCode), appealId: input.appealId, actor: input.actor }, now);
  }
  function executeRebindByHash(input, now) {
    // 审核通过的执行动作（人工裁决的补救通道：即时真实执行，不随影子模式
    // 打折）。单事务落盘：同类旧设备解绑 → 新设备绑入 → 台账事件 → 通知
    // 入队，四步同在本函数内完成、只 save() 一次，中途不经过任何容量校验。
    // 申诉台账只存设备码哈希（与槽位/封禁台账同口径），故执行走哈希入口。
    const username = String((input && input.username) || '').toLowerCase();
    const slot = (input && input.platform) === 'mobile' ? 'mobile' : 'pc';
    const dhIn = String((input && input.newDeviceCodeHash) || '');
    if (!username || !dhIn) return { ok: false, code: 'VALIDATION', msg: '换绑执行参数不完整。' };
    const elig = rebindEligibilityByHash(username, dhIn, slot, now);
    if (!elig.ok) {
      if (elig.code === 'ALREADY_BOUND') {
        // 已绑定收口：不产生重复绑定，台账留一条收口记录即视为执行完成
        appendLine(bansLog, { ev: 'rebind-already-bound', appealId: input.appealId || null, username, slot, keyId: elig.keyId || null, at: now });
        return { ok: true, alreadyBound: true, keyId: elig.keyId || null, slot };
      }
      return elig;
    }
    const dh = elig.newDeviceCodeHash;
    // 执行校验：新设备码为封禁设备码 → 拒绝执行（回写审核备注由裁决层完成）
    if (activeDeviceBan(dh, now)) return { ok: false, code: 'DEVICE_BANNED', msg: '新设备已被限制登录，换绑未执行。' };
    const key = state.keys[elig.keyId];
    // #26 红线：换绑是同类替换，严禁被容量拦截——pc 两台绑满时走这里
    // 替换最早绑定的那台（slotReplaceEarliest），不经过 bindKey 容量校验。
    const oldHash = slotReplaceEarliest(key, slot, dh);
    activateKey(key, now); // 换绑执行同样构成激活（裁决批⑥）
    appendLine(bansLog, { ev: 'rebind-executed', appealId: input.appealId || null, username, keyId: key.id, slot, oldDeviceCode: oldHash, newDeviceCodeHash: dh, actor: input.actor || 'appeal-review', at: now });
    queueOwnerMail('QFRemote 换绑申诉已通过 ' + (input.appealId || ''), { appealId: input.appealId || null, username, slot, keyId: key.id, actor: input.actor || 'appeal-review' });
    save();
    return { ok: true, keyId: key.id, slot, oldDeviceCode: oldHash, newDeviceCodeHash: dh };
  }

  // ---------- 注册门 ----------
  function registerCheck(deviceHash, ip, now) {
    if (registrationExcluded===null && ip) return {allow:false,reason:'origin-unverified'};
    if (deviceHash && state.regLedger.byDevice[deviceHash]) return { allow: false, reason: 'device' };
    const key=registrationLedgerIP(ip);
    if (key && (Object.hasOwn(state.regLedger.byIp,key) ||
        (key.includes(':') && Object.keys(state.regLedger.byIp).some(prior=>registrationLedgerIP(prior)===key)))) {
      return { allow: false, reason: 'ip' };
    }
    return { allow: true };
  }
  function registerSuccess(username, deviceHash, ip, now) {
    // Same rollback boundary as issueWelfareKey: one atomic state file update.
    const snapshot = structuredClone(state);
    try {
      if (deviceHash) state.regLedger.byDevice[deviceHash] = { username, at: now };
      const key=registrationLedgerIP(ip);
      if (key) state.regLedger.byIp[key] = { username, at: now };
      ensureAccount(username, now, { fromRegister: true });
      // 定版（站长 17:01）：注册成功即自动发放试用密钥并入账——同 5×5 格式与
      // 全局唯一规则，来源「免费发放」，状态「已激活」，到期＝注册时刻＋72 小时，
      // 与试用计时、注册台账在同一落账链里完成（幂等：已有试用钥不重发）。
      const acct = state.accounts[username];
      if (!acct.trialKeyId) {
        const tk = issueKey(username, 'trial', 'free', now, { actor: 'register' }, deferredIssueCommit);
        tk.lifecycle = 'activated';
        tk.activatedAt = now; tk.timing = 'active'; // 试用钥发放即已激活起算（裁决批⑥衔接：试用不起算点另定为注册时刻，照旧）
        tk.expiresBaseMs = acct.trial ? acct.trial.expiresMs : now + 72 * 3600000;
        acct.trialKeyId = tk.id;
      }
      save();
    } catch (err) {
      state = snapshot;
      throw err;
    }
    return state.accounts[username];
  }

  // Trusted composition only. No public endpoint and no username-only deletion.
  // The local authority confirms a disabled stable subject and attests exact row ownership.
  function purgeRegistrationLedger({account,subject}={}) {
    if (typeof opts?.verifyClosedRegistrationRows!=='function'||
        typeof account!=='string'||typeof subject!=='string'||!account||!subject) return {ok:false,noEffect:true};
    let approval;
    try { approval=opts.verifyClosedRegistrationRows({account,subject}); }
    catch { return {ok:false,noEffect:true}; }
    if (approval?.account!==account||approval.subject!==subject||!Array.isArray(approval.rows)) return {ok:false,noEffect:true};
    const buckets=['byDevice','byIp'];
    const actual=buckets.flatMap(bucket=>Object.entries(state.regLedger[bucket])
      .filter(([,row])=>row?.username===account).map(([key,row])=>({bucket,key,at:row.at})));
    if (approval.rows.length!==actual.length||actual.some(r=>!Number.isSafeInteger(r.at)||
        approval.rows.filter(x=>x&&x.bucket===r.bucket&&x.key===r.key&&x.at===r.at).length!==1)) return {ok:false,noEffect:true};
    if(!actual.length)return {ok:true,removed:0};
    const snapshot=structuredClone(state);
    try {
      for(const row of actual)delete state.regLedger[row.bucket][row.key];
      save();
    } catch (e) {state=snapshot;throw e;}
    return {ok:true,removed:actual.length};
  }

  // ---------- Pro 权益（写入方：购买/积分兑换；到期自动降级） ----------
  function permanentProOf(acct) {
    return (acct && acct.permanentPro && acct.permanentPro.status === 'active') ? acct.permanentPro : null;
  }
  function proState(username, now) {
    const acct = state.accounts[username];
    const perm = permanentProOf(acct);
    const raw = acct ? (acct.proUntil ?? acct.proExpiresMs ?? null) : null;
    const proUntil = (typeof raw === 'number' && Number.isFinite(raw)) ? raw : null;
    const proActive = !!perm || !!(acct && (proUntil !== null ? proUntil > now : acct.proActive === true));
    return { proActive, proUntil: perm ? null : proUntil, permanent: !!perm, pcMax: proActive ? null : SLOT_CAPS.pc, mobileMax: proActive ? null : SLOT_CAPS.mobile };
  }
  // 限期 Pro 按天发放（购买/积分/邀请共用同一账本，来源只记流水）。
  // 永久 Pro 生效期间限期余额暂停保全（会员合同第三章）：只记 retained
  // 流水、不推进 proUntil；永久撤销时按保全剩余恢复（见 revokePermanentPro）。
  function grantProDays(username, days, source, now, meta) {
    // 与 issueWelfareKey 同款回滚边界：save() 抛错时内存不留未落盘权益，
    // 避免上层退分后内存里 Pro 仍生效、重启后又消失的账实不一致。
    const snapshot = structuredClone(state);
    try { return grantProDaysInner(username, days, source, now, meta); }
    catch (e) { state = snapshot; throw e; }
  }
  function grantProDaysInner(username, days, source, now, meta) {
    if (!Number.isFinite(days) || days <= 0) throw new Error('bad-pro-days');
    ensureAccount(username, now, {});
    const acct = state.accounts[username];
    const grantId = (meta && (meta.orderId || meta.redemptionId || meta.grantId)) || null;
    const planId = (meta && meta.plan) || null;
    if (!Array.isArray(acct.proGrants)) acct.proGrants = [];
    if (grantId) {
      const prior = acct.proGrants.find((g) => g.id === grantId);
      if (prior) {
        if (prior.days !== days || (planId && prior.plan && prior.plan !== planId)) throw new Error('pro-grant-conflict');
        return { pro: true, duplicated: true, proUntil: permanentProOf(acct) ? null : (acct.proUntil || null), permanent: !!permanentProOf(acct), retained: !!prior.retained, plan: prior.plan || planId };
      }
    }
    const rec = { id: grantId || ('pro_' + crypto.randomBytes(6).toString('hex')), plan: planId, days, source: source || 'paid', at: now };
    if (permanentProOf(acct)) {
      rec.retained = true;
      acct.proGrants.push(rec);
      save();
      appendLine(bansLog, { ev: 'pro-granted-retained-permanent', username, days, source: rec.source, at: now });
      return { pro: true, duplicated: false, proUntil: null, permanent: true, retained: true, plan: planId, key: null };
    }
    const base = Math.max(now, (typeof acct.proUntil === 'number' && acct.proUntil > now) ? acct.proUntil : now);
    acct.proUntil = base + days * 86400000;
    acct.proActive = true;
    rec.proUntil = acct.proUntil;
    acct.proGrants.push(rec);
    // 双余额独立计时：发 Pro 不暂停普通钥；此处仅同步冻结联动与存量旧暂停恢复
    syncAccountLinkage(username, now);
    save();
    appendLine(bansLog, { ev: 'pro-granted', username, plan: planId, days, source: rec.source, proUntil: acct.proUntil, at: now });
    return { pro: true, duplicated: false, proUntil: acct.proUntil, permanent: false, retained: false, plan: planId, key: null };
  }
  function grantPro(username, planId, source, now, meta) {
    const plan = PLANS[planId];
    if (!plan || !plan.pro) throw new Error('bad-pro-plan');
    return grantProDays(username, plan.days, source, now, Object.assign({}, meta, { plan: planId }));
  }
  // 积分兑换 Pro 的权威回查：按 welfareId（即发放时 redemptionId）查 proGrants。
  function lookupProGrant(username, id) {
    const acct = state.accounts[username];
    const grants = (acct && Array.isArray(acct.proGrants)) ? acct.proGrants.filter((g) => g.id === id) : [];
    if (grants.length > 1) throw new Error('pro grant has conflicting records');
    if (!grants.length) return null;
    const g = grants[0];
    return { id: g.id, welfareRedemptionId: g.id, username, plan: g.plan || null, days: g.days, source: g.source, proUntil: g.proUntil ?? null, retained: !!g.retained };
  }
  // 永久 Pro 发放（活动领取/管理员合法授予）：手动领取路径调用，不自动发放。
  // 幂等：已有有效永久 Pro 直接回 duplicated；限期剩余保全待撤销时恢复。
  function grantPermanentPro(username, source, now, meta) {
    const snapshot = structuredClone(state);
    try { return commitPermanentPro(username, source, now, meta); }
    catch (e) { state = snapshot; throw e; }
  }
  function commitPermanentPro(username, source, now, meta) {
    ensureAccount(username, now, {});
    const acct = state.accounts[username];
    const grantId = (meta && (meta.grantId || meta.orderId || meta.redemptionId)) || null;
    if (permanentProOf(acct)) return { pro: true, permanent: true, duplicated: true, proUntil: null };
    const remainingMs = (typeof acct.proUntil === 'number' && acct.proUntil > now) ? acct.proUntil - now : 0;
    acct.permanentPro = { status: 'active', source: source || 'invite', at: now, grantId, pausedLimitedProRemainingMs: remainingMs };
    acct.proActive = true;
    syncAccountLinkage(username, now);
    save();
    appendLine(bansLog, { ev: 'permanent-pro-granted', username, source: acct.permanentPro.source, grantId, pausedLimitedProRemainingMs: remainingMs, at: now });
    return { pro: true, permanent: true, duplicated: false, proUntil: null };
  }
  // 永久 Pro 撤销：仅独立纠错案件/终审不通过时由管理面调用（增长合同第七章），
  // 不得由风控任务直接删权益。撤销后恢复保全的限期 Pro 剩余。
  function revokePermanentPro(username, reason, now, meta) {
    const acct = state.accounts[username];
    const perm = permanentProOf(acct);
    if (!perm) return { ok: false, code: 'NO_PERMANENT_PRO' };
    const expectedGrantId = meta?.expectedGrantId;
    if (expectedGrantId !== undefined
        && (typeof expectedGrantId !== 'string' || !expectedGrantId || perm.grantId !== expectedGrantId)) {
      return { ok: false, code: 'PERMANENT_GRANT_MISMATCH' };
    }
    const remainingMs = Number(perm.pausedLimitedProRemainingMs) || 0;
    perm.status = 'revoked'; perm.revokedAt = now; perm.revokeReason = String(reason || 'correction');
    perm.revokedBy = (meta && meta.actor) || 'admin';
    if (remainingMs > 0) { acct.proUntil = now + remainingMs; acct.proActive = true; }
    else if (!(typeof acct.proUntil === 'number' && acct.proUntil > now)) acct.proActive = false;
    syncAccountLinkage(username, now);
    save();
    appendLine(bansLog, { ev: 'permanent-pro-revoked', username, reason: perm.revokeReason, by: perm.revokedBy, restoredLimitedProMs: remainingMs, at: now });
    return { ok: true, permanent: false, proUntil: acct.proUntil || null, restoredLimitedProMs: remainingMs };
  }
  // 普通会员按天奖励发放（邀请奖励落账）：幂等 grantId。
  // 落点序：永久普通→保留记录不虚构到期（会员合同第四章）；在用按天钥
  // 顺延到期；未激活按天钥累计 extraDays；试用在期顺延试用；否则发
  // reward3 未激活钥（自激活起算，与裁决批⑥一致）。
  function grantNormalDays(username, days, source, now, meta) {
    // 新钥、天数和幂等流水共用一次原子提交。落盘异常不能留下可被下次
    // save 顺带写入的“半笔”，也不能把内存里的失败记录当作已到账。
    const snapshot = structuredClone(state);
    try { return commitNormalDays(username, days, source, now, meta); }
    catch (e) { state = snapshot; throw e; }
  }
  function commitNormalDays(username, days, source, now, meta) {
    if (!Number.isFinite(days) || days <= 0) throw new Error('bad-normal-days');
    ensureAccount(username, now, {});
    const acct = state.accounts[username];
    const grantId = (meta && meta.grantId) || null;
    if (!Array.isArray(acct.normalGrants)) acct.normalGrants = [];
    if (grantId) {
      const prior = acct.normalGrants.find((g) => g.id === grantId);
      if (prior) {
        if (prior.days !== days) throw new Error('normal-grant-conflict');
        return Object.assign({ duplicated: true }, prior.result || {});
      }
    }
    const rec = { id: grantId || ('ng_' + crypto.randomBytes(6).toString('hex')), days, source: source || 'invite', at: now, status: 'granted' };
    const live = activeKeys(username, now);
    const permKey = live.find((k) => k.plan === 'permanent');
    let result;
    if (permKey) {
      rec.retained = true; rec.keyId = permKey.id;
      result = { retained: true, keyId: permKey.id, msg: '奖励已获得，当前永久普通资格无需消耗限期普通时间。' };
    } else {
      const daily = live.filter((k) => k.plan !== 'permanent' && k.plan !== 'trial');
      const target = daily.filter((k) => k.lifecycle === 'activated').sort((a, b) => effectiveExpiry(b, now) - effectiveExpiry(a, now))[0]
        || daily.filter((k) => k.lifecycle === 'unactivated').sort((a, b) => a.createdAt - b.createdAt)[0] || null;
      // 不叠加到试用钥：试用转付费换卡会退役试用钥，叠上去的奖励天数
      // 将随之消失。无按天钥时发 reward3 未激活钥保全（自激活起算）。
      if (target && target.expiresBaseMs) {
        target.expiresBaseMs += days * 86400000;
        if (grantId) { const gs = target.grantStamps || (target.grantStamps = {}); gs[grantId] = days; }
        rec.keyId = target.id; rec.stacked = true;
        result = { stacked: true, keyId: target.id, newExpiresMs: effectiveExpiry(target, now) };
      } else if (target) {
        target.extraDays = (target.extraDays || 0) + days;
        if (grantId) { const gs = target.grantStamps || (target.grantStamps = {}); gs[grantId] = days; }
        rec.keyId = target.id; rec.stacked = true; rec.pendingActivation = true;
        result = { stacked: true, pendingActivation: true, keyId: target.id };
      } else {
        const nk = issueKey(username, 'reward3', source === 'invite' ? 'invite' : 'free', now, { actor: (meta && meta.actor) || 'growth' }, deferredIssueCommit);
        if (days !== 3) nk.extraDays = (nk.extraDays || 0) + (days - 3);
        if (grantId) { const gs = nk.grantStamps || (nk.grantStamps = {}); gs[grantId] = days; }
        rec.keyId = nk.id; rec.issued = true;
        result = { issued: true, keyId: nk.id, maskedKey: maskKey(nk.str) };
      }
    }
    rec.result = result;
    acct.normalGrants.push(rec);
    save();
    appendLine(bansLog, { ev: 'normal-days-granted', username, days, source: rec.source, grantId: rec.id, retained: !!rec.retained, at: now });
    return Object.assign({ duplicated: false }, result);
  }
  // 奖励天数回收（防刷处罚/纠错专用，管理面调用并留痕）：只回收对应
  // grantId 的未消耗部分；已消耗部分记 unrecoverableDays 不倒扣其他权益。
  function revokeDaysGrant(username, grantId, now, meta) {
    const acct = state.accounts[username];
    if (!acct || !grantId) return { ok: false, code: 'NOT_FOUND' };
    const reason = String((meta && meta.reason) || 'correction');
    const actor = (meta && meta.actor) || 'admin';
    const ng = (acct.normalGrants || []).find((g) => g.id === grantId);
    if (ng) {
      if (ng.status === 'revoked') return { ok: true, duplicated: true };
      let unrecoverableDays = 0;
      const k = ng.keyId ? state.keys[ng.keyId] : null;
      if (ng.retained) { /* 保留记录直接作废 */ }
      else if (k && ng.issued && k.lifecycle === 'unactivated') {
        k.lifecycle = 'revoked'; k.revokedReason = 'growth-reward-revoked'; k.timing = 'exhausted';
      } else if (k && k.expiresBaseMs) {
        const cutMs = ng.days * 86400000;
        const floor = Math.max(now, k.activatedAt || now);
        const newExp = Math.max(floor, k.expiresBaseMs - cutMs);
        unrecoverableDays = Math.max(0, (cutMs - (k.expiresBaseMs - newExp)) / 86400000);
        k.expiresBaseMs = newExp;
        if (k.plan === 'trial' && acct.trial) acct.trial.expiresMs = newExp;
      } else if (k) {
        const cut = Math.min(k.extraDays || 0, ng.days);
        k.extraDays = (k.extraDays || 0) - cut;
        unrecoverableDays = ng.days - cut;
      } else unrecoverableDays = ng.days;
      ng.status = 'revoked'; ng.revokedAt = now; ng.revokeReason = reason; ng.revokedBy = actor; ng.unrecoverableDays = unrecoverableDays;
      save();
      appendLine(bansLog, { ev: 'normal-days-revoked', username, grantId, reason, by: actor, unrecoverableDays, at: now });
      return { ok: true, unrecoverableDays };
    }
    const pg = (acct.proGrants || []).find((g) => g.id === grantId);
    if (pg) {
      if (pg.status === 'revoked') return { ok: true, duplicated: true };
      let unrecoverableDays = 0;
      if (!pg.retained && typeof acct.proUntil === 'number') {
        const cutMs = pg.days * 86400000;
        const newUntil = Math.max(now, acct.proUntil - cutMs);
        unrecoverableDays = Math.max(0, (cutMs - (acct.proUntil - newUntil)) / 86400000);
        acct.proUntil = newUntil;
        if (acct.proUntil <= now && !permanentProOf(acct)) acct.proActive = false;
      }
      pg.status = 'revoked'; pg.revokedAt = now; pg.revokeReason = reason; pg.revokedBy = actor; pg.unrecoverableDays = unrecoverableDays;
      syncAccountLinkage(username, now);
      save();
      appendLine(bansLog, { ev: 'pro-days-revoked', username, grantId, reason, by: actor, unrecoverableDays, at: now });
      return { ok: true, unrecoverableDays };
    }
    return { ok: false, code: 'NOT_FOUND' };
  }
  // 付费普通会员状态（买 Pro 前置判据）：有效真实付费普通权益——
  // 付费来源、非试用、未过期（含未激活未起算的付费钥与永久付费）。
  // 试用/免费/积分/邀请/已到期一律不算（登记册 M-01）。
  function paidStandardState(username, now) {
    const keys = accountKeys(username);
    const paid = keys.filter((k) => hasPaidWebEntitlement(k) && k.plan !== 'trial' && !PLANS[k.plan]?.pro
      && (k.lifecycle === 'unactivated' || k.lifecycle === 'activated') && effectiveExpiry(k, now) > now);
    return {
      hasValidPaidStandard: paid.length > 0,
      hasPermanentPaidStandard: paid.some((k) => k.plan === 'permanent'),
      everPaidStandard: keys.some((k) => hasPaidWebEntitlement(k) && k.plan !== 'trial'),
    };
  }
  // 买 Pro 前置校验（会员合同第二章 RF-Q09）：首次购买付费 Pro 须有
  // 有效付费普通会员；已合法取得过付费 Pro 者续购不重复卡前置（取得后
  // 独立生效）；邀请/积分 Pro 不推导付费购买资格；已有永久 Pro 不再
  // 开放新增限期 Pro 购买（第三章）；封禁/冻结中不可购买。
  function proPurchaseGate(username, now) {
    if (activeBansFor(username, now).length) return { ok: false, code: 'ACCOUNT_BANNED', msg: '账号当前处于封禁或冻结状态，无法购买 Pro。' };
    const acct = state.accounts[username];
    if (permanentProOf(acct)) return { ok: false, code: 'ALREADY_PERMANENT_PRO', msg: '您已拥有永久 Pro，无需再购买限期 Pro。' };
    const std = paidStandardState(username, now);
    if (std.hasValidPaidStandard) return { ok: true, basis: 'paid-standard' };
    const everPaidPro = !!(acct && Array.isArray(acct.proGrants) && acct.proGrants.some((g) => g.source === 'paid' && g.status !== 'revoked'));
    if (everPaidPro) return { ok: true, basis: 'paid-pro-renewal' };
    return { ok: false, code: 'PRO_REQUIRES_PAID_STANDARD', msg: '首次购买 Pro 须先拥有有效付费普通会员，请先购买普通会员后再升级 Pro。试用、免费、积分或邀请权益不能替代付费普通会员。' };
  }

  // ---------- 订单 / 支付 ----------
  function createOrder(username, planId, now) {
    const plan = PLANS[planId]; if (!plan) throw new Error('bad-plan');
    // DS-R40（dsr01-fix-batch-20261029）：试用套餐无订单支付面，createOrder 与
    // grantPurchase 同口径拒绝 trial，避免生成只能卡在 pending_payment 的坏单。
    if (planId === 'trial' || plan.rewardOnly) throw new Error('bad-plan');
    if (planId === 'permanent') throw new Error('plan-retired');
    ensureAccount(username, now, {});
    const order = { id: 'ord_' + crypto.randomBytes(8).toString('hex'), username, plan: planId, amount: plan.price, status: 'pending_payment', createdAt: now, keyId: null, channel: 'web' };
    state.orders[order.id] = order; save();
    return order;
  }
  function simPayCallback(orderId, amount, now) {
    const order = state.orders[orderId];
    if (!order) return { ok: false, code: 'NOT_FOUND' };
    if (order.status === 'paid' && (order.keyId || (PLANS[order.plan] && PLANS[order.plan].pro))) return { ok: true, duplicated: true }; // 幂等：同单只发一次
    if (Number(amount) !== order.amount) { order.status = 'exception'; save(); return { ok: false, code: 'AMOUNT_MISMATCH' }; }
    let g;
    try {
      g = grantPurchase(order.username, order.plan, 'paid', now, { orderId: order.id, actor: 'sim-pay' });
    } catch (e) {
      // DS-R40（门一 Q4 裁定，新 code GRANT_FAILED）：grantPurchase 对 trial/坏档/
      // 冲突等抛错必须落订单异常并回失败，不得让异常穿透支付回调把订单
      // 永久卡在 pending_payment；错误摘要入 note 供对账。
      order.status = 'exception';
      order.note = 'grant-failed:' + String((e && e.message) || e).slice(0, 120);
      save();
      return { ok: false, code: 'GRANT_FAILED', msg: '支付回调发放失败，请核对订单与套餐。' };
    }
    if (g.alreadyPermanent) { order.status = 'exception'; order.note = 'already-permanent'; save(); return { ok: false, code: 'ALREADY_PERMANENT', msg: '该账号已持有永久套餐，不可重复购买。' }; }
    order.status = 'paid'; order.paidAt = now; order.keyId = g.key ? g.key.id : null; save();
    return { ok: true, duplicated: false, stacked: !!g.stacked, swapped: !!g.swapped, keyId: g.key ? g.key.id : null, maskedKey: g.key ? maskKey(g.key.str) : null, pro: !!g.pro, proUntil: g.proUntil || null };
  }

  // ---------- 购买发放（16:53 裁决：按天续购叠加、永久不可叠加） ----------
  // 【FIX-B1-4 幂等包装（DS-B1-4：发钥与 orders 落盘非原子）】
  // 发放记录 grantsByOrder 与发放同表（license state）、由发放自身的 save()
  // 落盘。orders 侧落盘失败或进程崩溃后同 orderId 重试时：先查记录回原钥；
  // 记录未及补写时按归属戳恢复（发钥钥的 orderId 戳／叠加钥的
  // lastGrantOrderId 戳，均随发放自身的 save 落盘）。alreadyPermanent 不是
  // 发放（零变更），不落记录，以免挡住站长事后处置后的正当重试。
  function grantPurchase(username, planId, source, now, meta) {
    const plan = PLANS[planId]; if (!plan) throw new Error('bad-plan');
    if (plan.pro) return grantPro(username, planId, source, now, meta);
    if (planId === 'trial') throw new Error('bad-plan');
    const orderId = (meta && meta.orderId) || null;
    if (orderId) {
      const gbo = state.grantsByOrder || (state.grantsByOrder = {});
      const rec = gbo[orderId];
      if (rec) {
        // 记录在：先核对归属与套餐——不一致＝orderId 冲突（状态损坏或未来
        // 调用方误用），失败关闭并留审计，绝不把他人/他档的发放当本单结果
        // 回（门一 F5 残余防线；现行全部调用点的 orderId 均由服务端生成、
        // 全局唯一，正常路径不可达此分支）。
        if (rec.username !== username || rec.plan !== planId) {
          appendLine(bansLog, { ev: 'grant-record-conflict', orderId, recUsername: rec.username, recPlan: rec.plan, username, plan: planId, at: now });
          throw new Error('grant-order-conflict');
        }
        const key = rec.keyId ? state.keys[rec.keyId] : null;
        if (key) {
          // 已发放钥其后被人工回收（永封/判假回收）：不把撤销钥当发放成功
          // 返回，失败关闭留人工对账（门一 F3）；封禁解除按 R-02 恢复原钥后，
          // 同单重试自动重新命中返回，语义自洽。
          if (key.lifecycle === 'revoked') {
            appendLine(bansLog, { ev: 'grant-hit-revoked-key', orderId, keyId: key.id, username, revokedReason: key.revokedReason || null, at: now });
            throw new Error('grant-key-revoked');
          }
          return { key, stacked: !!rec.stacked, swapped: !!rec.swapped, voidedDaily: !!rec.voidedDaily, newExpiresMs: rec.newExpiresMs != null ? rec.newExpiresMs : null, duplicated: true };
        }
        // 记录在而钥不在：状态损坏级异常——留审计后落恢复查找；恢复亦无果
        // 时失败关闭（门一 F4），禁止回落正常发放造成二次发放。
        appendLine(bansLog, { ev: 'grant-record-key-missing', orderId, keyId: rec.keyId || null, username, at: now });
      }
      // 崩溃恢复：上一 attempt 发放已落盘、记录未及补写——按归属戳找回原钥
      // （叠加路径查逐单戳记 grantStamps，单字段 lastGrantOrderId 仅作兼容兜底）
      const issued = Object.values(state.keys).find((k) => k.username === username && k.orderId === orderId);
      const stackedKey = issued ? null : Object.values(state.keys).find((k) => k.username === username && ((k.grantStamps && k.grantStamps[orderId]) || k.lastGrantOrderId === orderId));
      const found = issued || stackedKey;
      if (found) {
        // DS-R34（dsr01-fix-batch-20261029）：恢复校验按来源分流——orderId 命中的
        // 发行钥（issued）必须与订单 plan 一致；grantStamps/lastGrantOrderId
        // 命中的叠加钥（stackedKey）只核归属戳，其 plan 仍为叠加前旧档、
        // 不得比对（原实现对叠加恢复一律抛 grant-order-conflict 把订单卡死）。
        if (issued && found.plan !== planId) {
          appendLine(bansLog, { ev: 'grant-record-conflict', orderId, keyId: found.id, recPlan: found.plan, username, plan: planId, at: now });
          throw new Error('grant-order-conflict');
        }
        if (found.lifecycle === 'revoked') {
          appendLine(bansLog, { ev: 'grant-hit-revoked-key', orderId, keyId: found.id, username, revokedReason: found.revokedReason || null, via: 'recovery', at: now });
          throw new Error('grant-key-revoked');
        }
        const wasSwap = issued ? completeSwapRemainder(username, found, now) : false;
        gbo[orderId] = { keyId: found.id, username, plan: planId, source, at: now, stacked: !!stackedKey, swapped: wasSwap, voidedDaily: false, newExpiresMs: null, recovered: true };
        save();
        appendLine(bansLog, { ev: 'grant-recovered', orderId, keyId: found.id, username, via: issued ? 'key-orderId' : 'grantStamps', at: now });
        return { key: found, stacked: !!stackedKey, swapped: wasSwap, voidedDaily: false, newExpiresMs: null, duplicated: true, recovered: true };
      }
      if (rec) throw new Error('grant-record-key-missing');
    }
    const g = grantPurchaseInner(username, planId, source, now, meta);
    if (orderId && g && g.key && !g.alreadyPermanent) {
      const gbo = state.grantsByOrder || (state.grantsByOrder = {});
      gbo[orderId] = { keyId: g.key.id, username, plan: planId, source, at: now, stacked: !!g.stacked, swapped: !!g.swapped, voidedDaily: !!g.voidedDaily, newExpiresMs: g.newExpiresMs != null ? g.newExpiresMs : null };
      save();
    }
    return g;
  }
  // 换卡半途补完：换卡分支「试用退役＋新钥」由 issueKey 的 save 同表落盘，
  // 槽位承继/激活在其后的第二次 save；崩溃落在两次 save 之间时新钥在册但
  // 槽位未承继、激活未定。配对必须精确（门二 P1）：只有换卡首 save 落盘的
  // 链接戳 convertedByOrderId 与本钥 orderId 相同，才证明本钥系该试用钥的
  // 换卡产物；「账号有过换卡史」不构成证明——续费全新发钥（旧付费钥过期
  // 后再购）在记录落盘失败后走恢复时，误取历史试用钥会把待激活新钥提前
  // 激活（计时起点错位）并把老设备槽位越权带入新钥。无戳的历史残留
  // （B1-4 之前换卡未落链接戳）仅在不可能误认时才补完：候选唯一、且本钥
  // 是该账号唯一的付费钥（不存在更早的换卡产物）——续费误判场景必有旧
  // 付费钥在册，天然被此条排除。激活判定与原分支同口径——槽位非空或原
  // 试用已激活（wasActivated 快照随首 save 落盘；无快照的残留按注册契约
  // 「试用发放即已激活」取 true），补齐原实现漏掉的「试用已激活但零槽位」
  // 情形。落盘由恢复分支的记录 save 一并完成。
  function completeSwapRemainder(username, nk, now) {
    const trials = accountKeys(username).filter((k) => k.plan === 'trial' && k.lifecycle === 'revoked' && k.revokedReason === 'trial-converted');
    if (!trials.length) return false;
    let trialKey = trials.find((k) => k.convertedByOrderId && nk.orderId && k.convertedByOrderId === nk.orderId) || null;
    if (!trialKey) {
      const residue = trials.filter((k) => !k.convertedByOrderId);
      const otherPaid = accountKeys(username).filter((k) => k.plan !== 'trial' && k.id !== nk.id);
      if (residue.length === 1 && otherPaid.length === 0) trialKey = residue[0];
      if (!trialKey) return false;
    }
    const wasActivated = trialKey.convertedWasActivated != null ? !!trialKey.convertedWasActivated : true;
    if (!slotAnyBound(nk)) {
      const inherited = { pc: slotList(trialKey, 'pc').slice(), mobile: slotList(trialKey, 'mobile').slice() };
      if (inherited.pc.length || inherited.mobile.length) {
        nk.slots = inherited;
        appendLine(bansLog, { ev: 'trial-card-swapped', oldKeyId: trialKey.id, newKeyId: nk.id, username, inheritedSlots: { pc: slotCount(trialKey, 'pc'), mobile: slotCount(trialKey, 'mobile') }, at: now, recovered: true });
      }
    }
    if (slotAnyBound(nk) || wasActivated) activateKey(nk, now);
    return true;
  }
  function grantPurchaseInner(username, planId, source, now, meta) {
    const plan = PLANS[planId]; if (!plan) throw new Error('bad-plan');
    if (planId === 'trial') throw new Error('bad-plan');
    const orderId = (meta && meta.orderId) || null;
    ensureAccount(username, now, {});
    lazyExpireKeys(username, now);
    // 门二 P2：自此以下各分支都会在落盘前改写共享 state（换卡先改试用钥、
    // 永久先作废按天钥、发钥先入表），任一步抛错（save 写盘失败等）若不回
    // 滚，半成品会留在进程单例里、被后续无关 save 整表落盘（试用已退役+
    // 裸钥在册，而订单侧已回滚、幂等记录未落）。故先整表快照，抛错即整表
    // 还原、字面零变更；已落盘部分（issueKey 的 save 先行成功而后续步抛
    // 错）由重试时的幂等记录/归属戳恢复收束，与内存还原不冲突。
    const snapshot = JSON.parse(JSON.stringify(state));
    try {
      return grantPurchaseInnerExec(username, planId, source, now, meta, plan, orderId);
    } catch (e) {
      state = snapshot;
      throw e;
    }
  }
  function grantPurchaseInnerExec(username, planId, source, now, meta, plan, orderId) {
    if (planId === 'permanent' && !(meta && meta.keepLegacyPermanent === true)) {
      throw new Error('plan-retired');
    }
    // 试用→付费换卡（站长 17:02 定版）：持有有效试用密钥时购任一付费档，整卡
    // 换新——原试用钥退役留档（revokedReason=trial-converted，串永不再用），
    // 新钥自动承继试用钥已占槽位（记台账），来源记付费、网页权益随之开通。
    const trialKey = activeKeys(username, now).find((k) => k.plan === 'trial');
    if (trialKey && source === 'paid') {
      migrateSlots(trialKey);
      const inherited = { pc: slotList(trialKey, 'pc').slice(), mobile: slotList(trialKey, 'mobile').slice() }; // #26 统一：pc/mobile 均承继整个哈希数组（各最多 2 台）
      const wasActivated = trialKey.lifecycle === 'activated';
      trialKey.lifecycle = 'revoked'; trialKey.revokedReason = 'trial-converted'; trialKey.timing = 'exhausted';
      // 门一 F2：换卡链接与激活快照在 issueKey 之前落位，随其首个 save 一并
      // 落盘——崩溃恢复据此精确配对并还原 wasActivated，不再靠内存变量。
      trialKey.convertedByOrderId = orderId; trialKey.convertedWasActivated = wasActivated;
      const nk = issueKey(username, planId, source, now, meta);
      nk.slots = inherited;
      // 承继槽位/原试用已激活 → 新卡发放即激活，自此刻起算（裁决批⑥衔接）
      if (slotAnyBound(nk) || wasActivated) activateKey(nk, now);
      appendLine(bansLog, { ev: 'trial-card-swapped', oldKeyId: trialKey.id, newKeyId: nk.id, username, inheritedSlots: { pc: slotCount(trialKey, 'pc'), mobile: slotCount(trialKey, 'mobile') }, at: now });
      save();
      return { key: nk, swapped: true };
    }
    if (planId === 'permanent') {
      const existingPerm = accountKeys(username).find((k) => k.plan === 'permanent' && (k.lifecycle === 'unactivated' || k.lifecycle === 'activated'));
      if (existingPerm) {
        // 已有免费永久钥时付费发放永久：不重复发钥，但真实付费须开通
        // 网页版（2026-12-13 站长实测：选开通网页实际未激活未开通）。
        // 标记后返回原钥，发放方 activateNow 随即激活；已付费永久仍拒重复。
        if (source === 'paid' && !hasPaidWebEntitlement(existingPerm)) {
          markPaidWebEntitlement(existingPerm, now, orderId);
          appendLine(bansLog, { ev: 'permanent-web-upgraded', username, keyId: existingPerm.id, orderId, at: now });
          save();
          return { key: existingPerm, stacked: false, upgradedWeb: true };
        }
        return { alreadyPermanent: true, key: null };
      }
      // 定版（站长 16:59）：购永久时名下按天密钥剩余时效作废（事由「升级永久」），以永久为准
      for (const k of accountKeys(username)) {
        if (k.plan !== 'permanent' && (k.lifecycle === 'unactivated' || k.lifecycle === 'activated')) {
          // 作废留档（§11.8 定版）：作废时点＋作废前剩余秒数一并留档备查；
          // 未激活未起算密钥按全额计（裁决批⑥衔接）
          const remainSec = k.expiresBaseMs
            ? Math.max(0, Math.floor((effectiveExpiry(k, now) - now) / 1000))
            : unstartedRemainingSec(k);
          k.lifecycle = 'revoked'; k.revokedReason = 'upgrade-permanent'; k.timing = 'exhausted'; k.voidedRemainingSec = remainSec;
          appendLine(bansLog, { ev: 'key-voided-upgrade-permanent', keyId: k.id, username, remainingSec: remainSec, at: now });
        }
      }
      return { key: issueKey(username, planId, source, now, meta), stacked: false, voidedDaily: true };
    }
    // 按天：在期同账号已有有效按天密钥 → 时长叠加顺延。已激活的顺延到期点
    // （到期点 += N×24h）；未激活未起算的（裁决批⑥）无到期点可延，改为
    // 累计未起算天数 extraDays，激活时一并起算，总时长不变。
    // 落点选择（2026-10-26 双钥并存缺陷修复）：先在已激活按天钥中取到期
    // 最晚者顺延；无在用按天钥时才落未激活钥累计 extraDays。未激活钥
    // effectiveExpiry＝Infinity，不先分档会把发放误落到未起算钥上（实证：
    // 站长付费记账发放 +24h 落成免费钥 extraDays、在用付费钥未延时）。
    const dailyPool = activeKeys(username, now).filter((k) => k.plan !== 'permanent' && k.plan !== 'trial');
    const activeDaily = dailyPool.filter((k) => k.lifecycle === 'activated').sort((a, b) => effectiveExpiry(b, now) - effectiveExpiry(a, now))[0]
      || dailyPool.filter((k) => k.lifecycle === 'unactivated').sort((a, b) => a.createdAt - b.createdAt)[0]
      || null;
    if (activeDaily) {
      if (activeDaily.expiresBaseMs) {
        activeDaily.expiresBaseMs += plan.days * 86400000;
        if (orderId) { activeDaily.lastGrantOrderId = orderId; const gs = activeDaily.grantStamps || (activeDaily.grantStamps = {}); gs[orderId] = now; } // FIX-B1-4：叠加归属戳，随本次 save 落盘供崩溃恢复查找；门一 F1：另存逐单戳记 grantStamps——单字段会被同钥后续发放覆盖，逐单戳记不会
        if (source === 'paid') markPaidWebEntitlement(activeDaily, now, orderId); // 来源不改标（§11.4），另记网页付费权益
        save();
        return { key: activeDaily, stacked: true, newExpiresMs: effectiveExpiry(activeDaily, now) };
      }
      activeDaily.extraDays = (activeDaily.extraDays || 0) + plan.days;
      if (source === 'paid') markPaidWebEntitlement(activeDaily, now, orderId);
      if (orderId) { activeDaily.lastGrantOrderId = orderId; const gs = activeDaily.grantStamps || (activeDaily.grantStamps = {}); gs[orderId] = now; } // FIX-B1-4：叠加归属戳，随本次 save 落盘供崩溃恢复查找；门一 F1：另存逐单戳记 grantStamps——单字段会被同钥后续发放覆盖，逐单戳记不会
      save();
      return { key: activeDaily, stacked: true, newExpiresMs: null, pendingActivation: true };
    }
    return { key: issueKey(username, planId, source, now, meta), stacked: false };
  }

  // ---------- 密钥转赠（16:53 裁决：可转赠、每把仅一次） ----------
  // 【领取机制撤换（站长 2026-10-25 17:23 定版，覆盖 17:03 双通道点接受）】
  //  不再有点接受/拒绝按钮。受赠人在登录页「查询密钥」凭账号＋密码核验
  //  （只核验不签发登录态）后，在状态查询页看到待领取密钥的完整串并复制；
  //  再在登录拦截页（G1/G2/G5）或已登录的「付费与激活」区把串粘贴到
  //  「请输入 QFRemote 激活密钥」输入框提交，校验通过即完成领取：归属
  //  转移＋回未激活＋槽位清空＋transferredOnce 在领取落盘瞬间才置位。
  //  校验写死：提交的串必须命中「正待领取、收赠方＝当前账号、未过期
  //  未撤销」的转赠单才算成功；串不符/非本人转赠单一律统一拒绝、不透露
  //  他人信息。原 confirmTransfer/rejectTransfer 仅作历史兼容保留，公开
  //  接口层已撤换为 claimByKeyString，不得再经新 UI/新端点调用。
  // 【待接受期口径（站长 2026-10-25 17:11 定版，17:23 映射保留）】
  //  1) 待领取期间密钥仍归原主人：initiate 不动密钥（绑定不解、槽位不动、
  //     生命周期/计时/网页权益照常），原主人照常使用；
  //  2) 领取瞬间才转移：claim 落盘那一刻才改归属＋回未激活＋槽位清空，
  //     且 transferredOnce 只在转移完成时置位；
  //  3) 原主人随时可撤销待领取转赠且不计次：撤销/超时/密钥过期三种
  //     终结都不消耗「每把仅一次」（「拒绝」动作随点接受一并取消，
  //     不领取即不领取）；
  //  4) 待领取挂满期限自动取消：期限为服务端可调参数 transferTtlMs
  //     （config.json，默认 72 小时＝3 天），终结记台账。
  // 【待领取期内密钥到期（站长 2026-10-25 17:14 定版，17:23 衔接）】付费
  //  按天钥在待领取期内到期 → 该转赠自动终结，事由单独记「密钥过期」
  //  （endReason='key-expired'，与 cancelled/timeout 分开统计）；受赠方待
  //  领取列表不再出现该条，其再提交该串领取时回「密钥已过期」。
  // 终结事由 endReason 枚举：cancelled（转出方撤销）｜rejected（受赠方拒绝）
  //  ｜timeout（挂满期限）｜key-expired（待接受期内密钥到期）。旧记录无此
  //  字段时按 status 映射展示（expired→timeout、rejected→rejected）。
  function transferTtlMs() {
    const v = Number(readConfig().transferTtlMs);
    return v > 0 ? v : 72 * 3600000;
  }
  function endTransfer(t, status, reason, now) {
    t.status = status; t.endReason = reason; t.decidedAt = now;
    appendLine(bansLog, { ev: 'transfer-ended', id: t.id, keyId: t.keyId, from: t.from, to: t.to, status, reason, at: now });
  }
  function expireTransfers(now) {
    let changed = false;
    for (const t of state.transfers) {
      if (t.status !== 'pending') continue;
      const k = state.keys[t.keyId];
      // 先判密钥到期（事由优先于超时：钥已死则单无意义，17:14 定版）
      if (k && ((k.lifecycle === 'expired' || k.lifecycle === 'revoked') || (k.expiresBaseMs && effectiveExpiry(k, now) <= now))) {
        if (k.lifecycle === 'unactivated' || k.lifecycle === 'activated') { k.lifecycle = 'expired'; k.timing = 'exhausted'; }
        endTransfer(t, 'key-expired', 'key-expired', now); changed = true; continue;
      }
      if (now - t.createdAt > transferTtlMs()) { endTransfer(t, 'expired', 'timeout', now); changed = true; }
    }
    if (changed) save();
  }
  // @deprecated 17:23 撤换：拒绝动作已取消，公开接口不再调用；保留仅为历史记录兼容
  function rejectTransfer(username, transferId, now) {
    expireTransfers(now);
    const t = state.transfers.find((x) => x.id === transferId);
    if (!t) return { ok: false, code: 'NOT_FOUND', msg: '转赠记录不存在或已处理。' };
    if (t.status === 'key-expired') return { ok: false, code: 'KEY_EXPIRED', msg: '密钥已过期。' };
    if (t.status !== 'pending') return { ok: false, code: 'NOT_FOUND', msg: '转赠记录不存在或已处理。' };
    if (t.to !== username) return { ok: false, code: 'NOT_RECIPIENT', msg: '只有受赠账号可以拒绝。' };
    endTransfer(t, 'rejected', 'rejected', now); save();
    return { ok: true, rejected: true };
  }
  function cancelTransfer(username, transferId, now) {
    expireTransfers(now);
    const t = state.transfers.find((x) => x.id === transferId);
    if (!t) return { ok: false, code: 'NOT_FOUND', msg: '转赠记录不存在或已处理。' };
    if (t.status === 'key-expired') return { ok: false, code: 'KEY_EXPIRED', msg: '密钥已过期，该转赠已自动结束。' };
    if (t.status !== 'pending') return { ok: false, code: 'NOT_FOUND', msg: '转赠记录不存在或已处理。' };
    if (t.from !== username) return { ok: false, code: 'NOT_SENDER', msg: '只有转出账号可以撤销。' };
    // 撤销不计次：不置 transferredOnce，同一把钥可再次发起转赠（17:11 定版）
    endTransfer(t, 'cancelled', 'cancelled', now); save();
    return { ok: true, cancelled: true };
  }
  function initiateTransfer(username, keyId, toUsername, now) {
    expireTransfers(now);
    const k = state.keys[keyId];
    if (!k || k.username !== username) return { ok: false, code: 'NOT_FOUND', msg: '密钥不存在或不属于该账号。' };
    // DS-R33（dsr01-fix-batch-20261029）：发起时先校验受赠账号——空/本人硬拒，
    // 避免产生坏单以及自转单领取后把已激活钥重置回未激活、烧转赠次数。
    const to = String(toUsername || '').trim().toLowerCase();
    if (!to) return { ok: false, code: 'VALIDATION', msg: '请输入受赠账号。' };
    if (to === username) return { ok: false, code: 'SELF_TRANSFER', msg: '不能转赠给自己。' };
    // 裁决批②（发起侧）：赠方账号处于封禁/冻结状态时不得发起转赠（硬拒）
    if (activeBansFor(username, now).length) return { ok: false, code: 'ACCOUNT_BANNED', msg: '账号当前处于封禁或冻结状态，无法发起转赠。' };
    // 定版（站长 17:04）：只有付费来源密钥可转赠；试用及其它免费发放来源一律硬拒
    if (k.source !== 'paid') return { ok: false, code: 'FREE_NOT_TRANSFERABLE', msg: '免费获得的密钥不能转赠，仅付费购买的密钥可转赠。' };
    if (k.transferredOnce) return { ok: false, code: 'TRANSFER_USED', msg: '该密钥已转赠过一次，不能再次转赠。' };
    if (k.lifecycle === 'expired' || k.lifecycle === 'revoked') return { ok: false, code: 'KEY_DEAD', msg: '该密钥已失效，不能转赠。' };
    if (state.transfers.some((t) => t.keyId === keyId && t.status === 'pending')) return { ok: false, code: 'TRANSFER_PENDING', msg: '该密钥已有一笔待确认的转赠。' };
    const t = { id: 'tr_' + crypto.randomBytes(6).toString('hex'), keyId, from: username, to, status: 'pending', createdAt: now, decidedAt: null };
    state.transfers.push(t); save();
    return { ok: true, transfer: t };
  }
  // @deprecated 17:23 撤换：点接受已取消，领取唯一路径为 claimByKeyString；保留仅为历史兼容
  function confirmTransfer(username, transferId, now) {
    expireTransfers(now);
    const t = state.transfers.find((x) => x.id === transferId);
    if (!t) return { ok: false, code: 'NOT_FOUND', msg: '转赠记录不存在或已处理。' };
    // 17:14 定版：待接受期内钥已到期终结的单，再尝试接受回「密钥已过期」
    if (t.status === 'key-expired') return { ok: false, code: 'KEY_EXPIRED', msg: '密钥已过期。' };
    if (t.status !== 'pending') return { ok: false, code: 'NOT_FOUND', msg: '转赠记录不存在或已处理。' };
    if (t.to !== username) return { ok: false, code: 'NOT_RECIPIENT', msg: '只有受赠账号可以确认。' };
    const k = state.keys[t.keyId];
    if (!k || k.username !== t.from) return { ok: false, code: 'NOT_FOUND', msg: '转赠记录不存在或已处理。' };
    if (k.transferredOnce) return { ok: false, code: 'TRANSFER_USED', msg: '该密钥已转赠过一次。' };
    if (k.lifecycle === 'expired' || k.lifecycle === 'revoked' || (k.expiresBaseMs && effectiveExpiry(k, now) <= now)) return { ok: false, code: 'KEY_EXPIRED', msg: '密钥已过期。' };
    // 接受瞬间才转移（17:11 定版）：此刻才改归属、回未激活、清空槽位、置已转赠标记
    k.username = username; k.transferredOnce = true; k.slots = { pc: [], mobile: [] }; // #26 统一：槽位清空＝pc/mobile 均空数组
    if (k.lifecycle === 'activated') k.lifecycle = 'unactivated';
    t.status = 'done'; t.endReason = 'accepted'; t.decidedAt = now;
    ensureAccount(username, now, {});
    const sAcct = ensureAccount(t.from, now, {}); sAcct.transferOutGate = { at: now, transferId: t.id, keyId: k.id, to: username };
    appendLine(bansLog, { ev: 'key-transferred', keyId: k.id, from: t.from, to: username, at: now });
    save();
    return { ok: true, keyId: k.id, maskedKey: maskKey(k.str) };
  }
  // ---------- 密钥串领取（17:23 定版，唯一领取路径） ----------
  function claimByKeyString(username, keyStr, now) {
    expireTransfers(now);
    const norm = String(keyStr || '').trim().toUpperCase();
    if (!norm) return { ok: false, code: 'VALIDATION', msg: '请输入 QFRemote 激活密钥。' };
    // 裁决批②（领取侧硬拒之一）：接收方账号处于封禁/冻结状态时不能领取，
    // 不进入任何后续校验（封禁先走申诉，口径不变）。
    if (activeBansFor(username, now).length) return { ok: false, code: 'ACCOUNT_BANNED', msg: '您的账号当前处于封禁或冻结状态，无法领取密钥。请先处理账号状态或提交申诉。' };
    let k = null;
    const hid = state.keyStrHashes[sha(norm)];
    if (hid && state.keys[hid]) k = state.keys[hid];
    if (!k) k = Object.values(state.keys).find((x) => x.str === norm) || null;
    // 串不存在：统一拒绝，不透露任何他人信息
    if (!k) return { ok: false, code: 'KEY_INVALID', msg: '密钥无效，请核对后重试。' };
    const mine = state.transfers.filter((t) => t.keyId === k.id);
    const pending = mine.find((t) => t.to === username && t.status === 'pending');
    const keyDeadExpired = k.lifecycle === 'expired' || (k.expiresBaseMs && effectiveExpiry(k, now) <= now);
    const keyDeadRevoked = k.lifecycle === 'revoked';
    // DS-R33：存量自转单（from===to）统一按无效密钥拒绝，不进入领取/状态提示
    // 分支（防已激活钥被领取重置）；与 initiateTransfer 的新单拦截同向。
    if (pending && pending.from === pending.to) {
      return { ok: false, code: 'KEY_INVALID', msg: '密钥无效，请核对后重试。' };
    }
    if (!pending) {
      // DS-R35（dsr01-fix-batch-20261029）：KEY_EXPIRED 仅限「存在发给本人的 key-expired
      // 转赠记录」或「密钥归属本人且 keyDeadExpired」；他人过期钥不暴露状态，
      // 落入下方统一 KEY_INVALID（原口径仅凭 keyDeadExpired 即可探测他人钥
      // 的存在性与到期时间）。原 17:14/17:23 定版的本人回执口径不变。
      const ownKeyExpired = k.username === username && keyDeadExpired;
      if (mine.some((t) => t.to === username && t.status === 'key-expired') || ownKeyExpired) {
        return { ok: false, code: 'KEY_EXPIRED', msg: expiredText(k, now), expiredAt: k.expiresBaseMs ? effectiveExpiry(k, now) : null };
      }
      if (mine.some((t) => t.to === username && t.status === 'expired')) {
        return { ok: false, code: 'TRANSFER_EXPIRED', msg: '该转赠已超过领取期限，请联系对方重新发起。' };
      }
      // —— 本人未激活密钥粘贴激活（#48，站长 2026-10-26 定版）——
      // 购钥一审发放后钥即归属买家本人（未激活）；买家在登录拦截页或
      // 领取入口粘贴本人钥时，与 /license/api/redeem 本人口径一致：
      // 直接激活起算，绝不能以「密钥无效」误拒本人。条件写死：归属
      // 本人＋未激活＋该钥无任何待领取转赠单（有单时仍走下方转赠领
      // 取校验，防口径串扰）；本人钥已生效的回 ALREADY_ACTIVE。
      if (k.username === username && k.lifecycle === 'unactivated'
        && !state.transfers.some((t) => t.keyId === k.id && t.status === 'pending')) {
        ensureAccount(username, now, {});
        activateKey(k, now); // 粘贴即激活：自此刻起算满 N×24 小时
        appendLine(bansLog, { ev: 'key-claim-own-activated', keyId: k.id, username, via: 'key-string-claim', at: now });
        save();
        return { ok: true, keyId: k.id, maskedKey: maskKey(k.str), planName: k.planName, own: true, msg: '激活成功，密钥已开始计时。' };
      }
      if (k.username === username && k.lifecycle === 'activated') {
        return { ok: false, code: 'ALREADY_ACTIVE', msg: '该密钥已在您的账号上生效，无需重复领取。' };
      }
      // —— 站长生成的不绑账号钥串认领（站长 2026-10-26 13:54 令）——
      // 生成钥无原主人（username=null）：首个粘贴兑换的账号即归属，粘贴
      // 即激活起算（与本人钥粘贴、转售赎回同一口径）；来源已在生成时
      // 定版，网页权益按 ledger source 判定（paid 开、free 不开，#⑥）。
      // 无原主人故不置 transferOutGate、不产生强制下线。已作废
      // （revoked）或形态不符的生成钥与其它死钥同口径统一拒绝，
      // 不透露生成信息。
      if (k.unbound && k.username == null) {
        if (k.lifecycle !== 'unactivated' || k.activatedAt != null
          || state.transfers.some((t) => t.keyId === k.id && t.status === 'pending')) {
          return { ok: false, code: 'KEY_INVALID', msg: '密钥无效，请核对后重试。' };
        }
        ensureAccount(username, now, {});
        k.username = username; k.unbound = false; k.claimedBy = username; k.claimedAt = now;
        activateKey(k, now); // 粘贴即激活：自此刻起算满 N×24 小时（裁决批⑥同口径）
        appendLine(bansLog, { ev: 'key-generated-claimed', keyId: k.id, username, plan: k.plan, source: k.source, generatedBy: k.generatedBy || null, at: now });
        save();
        return { ok: true, keyId: k.id, maskedKey: maskKey(k.str), planName: k.planName, generated: true, msg: '兑换成功，密钥已转入您的账号并开始计时。' };
      }
      // —— 未激活密钥转售赎回（裁决批⑦）——
      // 未激活（从未激活起算）付费密钥的转手不走转赠通道：持有字符串者
      // 粘贴提交即完成转手——归属转到粘贴者、此刻激活起算；不置
      // transferredOnce（不消耗转赠次数），原持有者一侧同时失效并按
      // 17:29 同口径置强制下线门（其无其他有效密钥时）。条件写死：
      // 从未激活＋付费来源＋未转赠过＋该钥无任何待领取转赠单（有单则
      // 只能由单上受赠人领取，防字符串外泄抢领他人待领取转赠）。
      const resaleOk = k.lifecycle === 'unactivated' && k.activatedAt == null && k.source === 'paid' && !k.transferredOnce
        && k.username !== username
        && !state.transfers.some((t) => t.keyId === k.id && t.status === 'pending');
      if (resaleOk) {
        const fromUser = k.username;
        // DS-R36（dsr01-fix-batch-20261029）：转售赎回同样要求原持有者无生效封禁/冻结；
        // 否则被封禁持有者的未激活钥可继续流转，与 pending 转赠的
        // SENDER_BANNED 口径不一致。命中回 SENDER_BANNED（门一 Q2 裁定）。
        if (activeBansFor(fromUser, now).length) return { ok: false, code: 'SENDER_BANNED', msg: '转出账号当前状态异常，该密钥暂时无法领取。' };
        ensureAccount(username, now, {});
        const sAcct = ensureAccount(fromUser, now, {});
        sAcct.transferOutGate = { at: now, transferId: null, keyId: k.id, to: username, via: 'resale' };
        k.username = username;
        activateKey(k, now); // 粘贴即激活：自此刻起算满 N×24 小时
        appendLine(bansLog, {
          ev: 'key-resale-redeemed', keyId: k.id, from: fromUser, to: username, via: 'key-string-resale', at: now,
          forceLogout: {
            target: fromUser, gateAfter: 'G1', noGrace: true,
            sessions: [
              { channel: 'web', action: 'close-ws-and-revoke-xid', via: 'meshcentral-close-event+ext-revoked-xid' },
              { channel: 'software-pc', action: 'force-logout', via: 'forceLogout-flag (device-report/login-check/heartbeat)' },
              { channel: 'software-mobile', action: 'force-logout', via: 'forceLogout-flag (device-report/login-check/heartbeat)' },
            ],
          },
        });
        save();
        return { ok: true, keyId: k.id, maskedKey: maskKey(k.str), planName: k.planName, from: fromUser, resale: true, forceLogout: { target: fromUser, gateAfter: 'G1' }, msg: '激活成功，密钥已转入您的账号并开始计时。' };
      }
      // 串不符/非本人转赠单/已撤销已完成：一律同一提示，不透露他人信息
      return { ok: false, code: 'KEY_INVALID', msg: '密钥无效，请核对后重试。' };
    }
    if (keyDeadExpired) {
      // expireTransfers 理应已终结此单；双保险：当场终结并回过期提示（带到期日期，裁决批①）
      if (k.lifecycle === 'unactivated' || k.lifecycle === 'activated') { k.lifecycle = 'expired'; k.timing = 'exhausted'; }
      endTransfer(pending, 'key-expired', 'key-expired', now); save();
      return { ok: false, code: 'KEY_EXPIRED', msg: expiredText(k, now), expiredAt: k.expiresBaseMs ? effectiveExpiry(k, now) : null };
    }
    if (keyDeadRevoked) return { ok: false, code: 'KEY_INVALID', msg: '密钥无效，请核对后重试。' };
    if (k.transferredOnce) return { ok: false, code: 'TRANSFER_USED', msg: '该密钥已转赠过一次，不能再次领取。' };
    if (k.username !== pending.from) return { ok: false, code: 'KEY_INVALID', msg: '密钥无效，请核对后重试。' };
    // 裁决批②（领取侧硬拒之二）：赠方账号处于封禁/冻结状态时，其名下
    // 待领取转赠一律领不了（单保留，赠方状态解除后可继续领取）。
    if (activeBansFor(pending.from, now).length) return { ok: false, code: 'SENDER_BANNED', msg: '转出账号当前状态异常，该密钥暂时无法领取。' };
    // 领取瞬间才转移（17:11/17:23）：此刻才改归属、回未激活、清空槽位、置已转赠标记
    const fromUser = pending.from;
    k.username = username; k.transferredOnce = true; k.slots = { pc: [], mobile: [] }; // #26 统一：槽位清空＝pc/mobile 均空数组
    if (k.lifecycle === 'activated') k.lifecycle = 'unactivated';
    pending.status = 'done'; pending.endReason = 'accepted'; pending.decidedAt = now; pending.claimMethod = 'key-string';
    ensureAccount(username, now, {});
    // 同一时点：原主人强制下线＋回 G1（站长 2026-10-25 17:29 定版）。在转出方
    // 账号置 transferOutGate 标记：evaluate 即刻按 G1＋forceLogout 判定、
    // reportDevice/心跳的 forceLogout 通道即刻对软件会话生效；网页会话的
    // 在线 WS 关闭与本站会话撤销由扩展服务在领取响应内同步执行（其结果
    // 回写本指令的执行记录，不另起台账事件）。
    const senderAcct = ensureAccount(fromUser, now, {});
    senderAcct.transferOutGate = { at: now, transferId: pending.id, keyId: k.id, to: username };
    // 台账只记一条完整事件：领取完成＋原主人会话强制登出清单（17:29 第 3 条）
    appendLine(bansLog, {
      ev: 'transfer-claim-completed', transferId: pending.id, keyId: k.id, from: fromUser, to: username, via: 'key-string-claim', at: now,
      forceLogout: {
        target: fromUser, gateAfter: 'G1', noGrace: true,
        sessions: [
          { channel: 'web', action: 'close-ws-and-revoke-xid', via: 'meshcentral-close-event+ext-revoked-xid' },
          { channel: 'software-pc', action: 'force-logout', via: 'forceLogout-flag (device-report/login-check/heartbeat)' },
          { channel: 'software-mobile', action: 'force-logout', via: 'forceLogout-flag (device-report/login-check/heartbeat)' },
        ],
      },
    });
    save();
    return { ok: true, keyId: k.id, maskedKey: maskKey(k.str), planName: k.planName, from: fromUser, forceLogout: { target: fromUser, gateAfter: 'G1' } };
  }
  // 待领取清单（完整串版）：仅供状态查询页在账号＋密码核验通过后调用——
  // 这是密钥原文红线的既定例外（仅回本人、本次响应、不落日志，口径同
  // §6 验密看全串）。控制台会话侧的 listTransfers 仍只回掩码，不得混用。
  function listClaimableTransfers(username, now) {
    expireTransfers(now);
    const ttl = transferTtlMs();
    return state.transfers.filter((t) => t.to === username && t.status === 'pending').map((t) => {
      const k = state.keys[t.keyId];
      if (!k) return null;
      return {
        id: t.id, keyId: t.keyId, from: t.from, planName: k.planName, keyStr: k.str, masked: maskKey(k.str),
        createdAt: t.createdAt, expiresAt: t.createdAt + ttl,
        keyExpiresMs: k.expiresBaseMs ? effectiveExpiry(k, now) : null,
        source: k.source, everBanned: !!k.everBanned,
      };
    }).filter(Boolean);
  }

  // 转赠列表视图（收到的待领取＋我发起的含终结状态；密钥过期终结的单不进
  // 受赠方待领取列表——buildStatusView/接口层按 status==='pending' 过滤即可，
  // 这里统一给出带状态与事由的清单供三端同口径展示；本视图只回掩码）
  function listTransfers(username, now) {
    expireTransfers(now);
    const ttl = transferTtlMs();
    const brief = (t) => {
      const k = state.keys[t.keyId];
      return {
        id: t.id, keyId: t.keyId, from: t.from, to: t.to, status: t.status,
        endReason: t.endReason || (t.status === 'expired' ? 'timeout' : (t.status === 'rejected' ? 'rejected' : (t.status === 'done' ? 'accepted' : null))),
        createdAt: t.createdAt, decidedAt: t.decidedAt || null,
        expiresAt: t.status === 'pending' ? t.createdAt + ttl : null,
        planName: k ? k.planName : '', masked: k ? maskKey(k.str) : '',
        keyExpiresMs: k && k.expiresBaseMs ? effectiveExpiry(k, now) : null,
      };
    };
    return {
      incoming: state.transfers.filter((t) => t.to === username && t.status === 'pending').map(brief),
      outgoing: state.transfers.filter((t) => t.from === username).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20).map(brief),
    };
  }

  // ---------- 封禁保留期（16:53 裁决：B9/永封封禁保留 1 年后清除） ----------
  const SEAL_RETENTION_MS = 365 * 86400000;
  function sealedExpired(now, hasPendingAppeal) {
    const out = [];
    for (const b of state.bans) {
      if (b.status !== 'active' || !b.permanent || b.targetType !== 'account') continue;
      if (!['B9', 'B6', 'B7', 'B10'].includes(b.code)) continue;
      if (now - b.startsAt < SEAL_RETENTION_MS) continue;
      if (b.purgedAt) continue;
      if (hasPendingAppeal && hasPendingAppeal(b.target)) continue;
      out.push(b);
    }
    return out;
  }
  function markPurged(ban, now) {
    ban.purgedAt = now; ban.status = 'purged';
    appendLine(bansLog, { ev: 'sealed-purged', banId: ban.id, target: ban.target, at: now });
    save();
  }

  // 「剩余时长」统一文案（2026-10-26 显示普查定版）：未激活限时钥必须显示
  // 未激活＋自激活起 N 小时，绝不许落「长期有效」；已激活限时钥返回 null，
  // 由端上按 keyExpiresMs 实时折算（保证倒计时新鲜）；已激活永久＝长期有效。
  function remainTextForKey(k, now) {
    if (!k) return null;
    const plan = PLANS[k.plan];
    if (k.lifecycle === 'unactivated') {
      return plan && plan.days ? ('未激活（自激活起 ' + plan.days * 24 + ' 小时有效）') : '未激活（激活后长期有效）';
    }
    if (k.lifecycle === 'activated') return k.expiresBaseMs ? null : '长期有效';
    if (k.lifecycle === 'expired') return '已过期';
    if (k.lifecycle === 'revoked') return '已收回';
    return null;
  }

  // ---------- 状态视图（§10） ----------
  function buildStatusView(username, now) {
    expireBans(now); lazyExpireKeys(username, now);
    const acct = state.accounts[username];
    const keys = accountKeys(username);
    const primary = primaryKeyOf(keys, now); // 裁决批⑤：永久优先＞剩余最长＞最新
    const bans = activeBansFor(username, now);
    const perm = bans.find((b) => b.permanent);
    const timed = bans[0];
    // DS-R41（dsr01-fix-batch-20261029）：activeBan 展示与 displayStatus 同口径
    // 永久优先；原实现恒取 bans[0]，永封与限时封并存时 status 显示永久、
    // activeBan 却显示限时条，口径分裂。
    const activeBanRec = perm || bans[0];
    let displayStatus = '正常', statusNote = '';
    if (perm) { displayStatus = '已封禁'; statusNote = '原因类别：' + perm.code + (perm.endsAt ? '' : '（永久）') + '。如对处理结果有异议，可提交申诉。'; }
    else if (timed) {
      const days = timed.endsAt ? Math.max(1, Math.round((timed.endsAt - startOfDayMs(dayKey(now))) / 86400000)) : 0;
      const isFreezeCode = ['B1', 'B8', 'B10'].includes(timed.code) && !timed.permanent;
      displayStatus = isFreezeCode ? '已冻结' : ('已封禁（' + days + '天）');
      statusNote = '到期时间：' + fmtShanghai(timed.endsAt) + '。如对处理结果有异议，可提交申诉。';
    } else {
      const ev = evaluate(username, now, { channel: 'software' });
      if (ev.code === 'G1') { displayStatus = '未激活'; statusNote = '在售普通档是 ¥2／1天、¥6／7天、¥9.9／30天。永久套餐已下架，不能新购。¥18 不是新的永久档。常规付费没有永久 Pro。2000 积分兑换 7 天 Pro，不换永久。已持有的旧永久密钥仍然有效。购买密钥激活后即可使用。'; }
      else if (ev.code === 'G2') { displayStatus = '试用已到期'; statusNote = '3 天免费试用已到期，购买密钥后即可继续使用。'; }
      else if (ev.code === 'G5') { displayStatus = '密钥已过期'; const exp = primary && primary.expiresBaseMs ? effectiveExpiry(primary, now) : null; statusNote = (exp ? '密钥已于 ' + fmtDateCn(exp) + ' 到期并收回，' : '密钥已到期并收回，') + '购买新密钥后即可继续使用。'; }
    }
    // DS-R01 P0 修复：网页开通只认已激活付费钥（未激活付费钥不再开通网页版，
    // 与 evaluate web 渠道同口径；原实现用 activeKeys 含未激活钥，与门控同漏）。
    const activated = activeKeys(username, now).filter((k) => k.lifecycle === 'activated');
    const validPaid = activated.some(hasPaidWebEntitlement);
    // 最新口径（M-L51/55 翻门）：试用不开通网页版，webEnabled 只认真实付费，
    // 与 evaluate web 分支同口径，避免状态行/客服答复与实际可登录不一致。
    // 主题/权益只读投影（2026-12-12 父线接手）：Pro 真源（双余额）尚未落本核心，
    // 只读账号上可能已有的 proUntil/proExpiresMs/proActive 字段，不写账、不改计费；
    // 无字段/已过期一律 proActive=false（过期降级标准图标）。普通 2+2、Pro 不限（null=UNLIMITED）。
    const entitlement = proState(username, now);
    // 存量试用无试用钥时，F-05 写入账号 trialSlots。状态视图同步读这一实际
    // 使用的存储，不能因没有主钥或有待激活的购买钥，把已用名额写成零。
    // 实际激活的钥、已结束的试用、授权判定和占槽/释放行为仍走原路径。
    // 已用名额报账号级聚合（多钥并集+trialSlots），不再只报主钥一家；
    // 存量超额如实显示 used>max，不截断（2026-12-14 多钥叠加修复）。
    const pcUsed = accountSlotHashes(username, 'pc', now).size, mobileUsed = accountSlotHashes(username, 'mobile', now).size;
    return {
      username, projectName: 'QFRemote',
      planName: primary ? primary.planName : 'QFRemote 试用套餐', // 16:56 命名口径：无密钥账号套餐名一律此名
      maskedKey: primary ? maskKey(primary.str) : '—',
      keyCreatedAt: primary ? primary.createdAt : null,
      displayStatus, statusNote,
      // #26 名额形状：新增 pcUsed/pcMax/mobileUsed/mobileMax；旧 pc/mobile
      // 数字字段（＝已用数量）保留，兼容三端按旧形状的渲染（见回报兼容结论）
      slots: { pc: pcUsed, mobile: mobileUsed, pcUsed, pcMax: entitlement.pcMax, mobileUsed, mobileMax: entitlement.mobileMax },
      everBanned: !!(primary && primary.everBanned),
      webEnabled: validPaid,
      // 网页版开通依据：'paid' 已激活付费钥、null 未开通（试用不算）。
      webBy: validPaid ? 'paid' : null,
      trialExpiresMs: acct && acct.trial ? acct.trial.expiresMs : null,
      keyExpiresMs: primary && primary.expiresBaseMs ? effectiveExpiry(primary, now) : null,
      activeBan: activeBanRec ? { code: activeBanRec.code, permanent: !!activeBanRec.permanent, endsAt: activeBanRec.endsAt, id: activeBanRec.id } : null,
      hasKey: !!primary, keyId: primary ? primary.id : null,
      // 显示普查补字段（2026-10-26）：主钥生命周期/套餐/来源/时长小时数与
      // 服务端统一剩余时长文案——端上不得再凭 keyExpiresMs 是否为空猜永久。
      keyLifecycle: primary ? primary.lifecycle : null,
      keyPlan: primary ? primary.plan : null,
      keySource: primary ? primary.source : null,
      keyDurationHours: primary && PLANS[primary.plan] && PLANS[primary.plan].days ? PLANS[primary.plan].days * 24 : null,
      remainText: remainTextForKey(primary, now),
      entitlement,
    };
  }

  // 2026-12-25 16:10 quota hot path: the authority publisher asks for the
  // same account many times in one tick (up to 1000 bindings). Recomputing
  // activeKeys/slot unions for every row is O(rows * keys). Return the same
  // authorized slot set once per account so the publisher can memoize it.
  // This is a read-only derived view; it performs no write and grants no
  // entitlement by itself.
  function fastDeviceHashSet(account, now=Date.now()) {
    const set = new Set();
    if (typeof account!=='string' || !state.accounts[account] || activeBansFor(account,now).length) return set;
    for (const h of accountSlotHashes(account,'pc',now)) set.add(h);
    for (const h of accountSlotHashes(account,'mobile',now)) set.add(h);
    for (const hash of [...set]) {
      if (activeDeviceBan(hash,now) || (state.deviceAccounts[hash] && state.deviceAccounts[hash].banned===true)) set.delete(hash);
    }
    return set;
  }
  function ownsFastDeviceHash(account, hash, now=Date.now()) {
    if (typeof account!=='string'||typeof hash!=='string'||!/^([0-9a-f]{64})$/.test(hash)) return false;
    return fastDeviceHashSet(account,now).has(hash);
  }
  function ownsFastPcHash(account, hash, now=Date.now()) {
    return ownsFastDeviceHash(account,hash,now) && accountSlotHashes(account,'pc',now).has(hash);
  }
  function proveApiDevice(account, deviceId, token, now) {
    const nowMs = Number.isFinite(now) ? now : Date.now();
    const tokenOk = typeof token === 'string' && token.length >= 8 && token.length <= 256 && !/[\u0000\r\n]/.test(token);
    if (!tokenOk) {
      return { lookup: true, bound: false, revoked: false, owner: null, deviceId: null, tokenHash: null };
    }
    const hash = sha(token);
    const wanted = typeof account === 'string' ? account.trim().toLowerCase() : '';
    const owns = (name) => accountSlotHashes(name, 'pc', nowMs).has(hash) || accountSlotHashes(name, 'mobile', nowMs).has(hash);
    let owner = null;
    if (wanted) {
      for (const name of Object.keys(state.accounts)) {
        if (String(name).toLowerCase() === wanted && owns(name)) { owner = name; break; }
      }
    }
    if (!owner) {
      for (const name of Object.keys(state.accounts)) {
        if (String(name).toLowerCase() === wanted) continue;
        if (owns(name)) { owner = name; break; }
      }
    }
    const rec = state.deviceAccounts[hash];
    const revoked = !!(activeDeviceBan(hash, nowMs) || (rec && rec.banned === true));
    return { lookup: true, bound: owner !== null, revoked, owner, deviceId: hash, tokenHash: hash };
  }

  function audit(ev) { state.audit.push(Object.assign({ at: Date.now() }, ev)); if (state.audit.length > 1000) state.audit = state.audit.slice(-1000); save(); }

  return {
    PLANS, readConfig, save, ensureAccount, accountKeys, activeKeys, effectiveExpiry,
    activeBansFor, activeDeviceBan, applyBan, liftBan, expireBans, syncAccountLinkage,
    issueKey, issueWelfareKey, lookupWelfareKey, generateUnboundKey, listGeneratedKeys, voidGeneratedKey, reclaimAccountKeys, lazyExpireKeys, expireDeadPausedKeys, evaluate, reportDevice, reserveDeviceSlot, bindKey, proveApiDevice, ownsFastDeviceHash, ownsFastPcHash, fastDeviceHashSet, registerCheck, registerSuccess, registrationLedgerIP, purgeRegistrationLedger,
    createOrder, simPayCallback, buildStatusView, audit, maskKey, state: () => state,
    grantPurchase, grantPro, grantProDays, lookupProGrant, grantPermanentPro, revokePermanentPro, grantNormalDays, revokeDaysGrant, paidStandardState, proPurchaseGate, proState, initiateTransfer, confirmTransfer, rejectTransfer, cancelTransfer, listTransfers, expireTransfers, transferTtlMs, claimByKeyString, listClaimableTransfers, forceLogoutState, decideDeviceReview, overrideDeviceReview, sealedExpired, markPurged,
    activateKey, activateIssuedKey, primaryKeyOf, expiredText, remainTextForKey,
    rebindEligibility, rebindEligibilityByHash, executeRebind, executeRebindByHash,
    shadowLog, mirrorStats: () => mirrorPublishStats,
    getBan: (id) => state.bans.find((b) => b.id === id) || null,
    adjustBanEnds: (id, endsAt, now) => { const b = state.bans.find((x) => x.id === id); if (b && b.status === 'active') { b.endsAt = endsAt; save(); } return b || null; },
    setContact: (username, email, now) => { ensureAccount(username, now, {}); state.accounts[username].contactEmail = email; save(); },
    getContact: (username) => (state.accounts[username] && state.accounts[username].contactEmail) || null,
    _file: stateFile,
  };
}

module.exports = { createLicenseCore, PLANS, PRO_POINTS_COST, PRO_POINTS_DAYS, maskKey, dayKey, startOfDayMs, fmtShanghai, sha };
