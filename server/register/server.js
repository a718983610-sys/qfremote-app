'use strict';
/*
 * QFRemote 自助注册服务（开放注册，2026-10-24 10:41 改版）
 * ================================================================
 * 背景与定位：
 *  - QFRemote 只认账号+密码登录；账号只能经「后台」产生，两条路并存：
 *    A 管理员后台随机生成发放（见 ../account-kit/）；
 *    B 本服务：注册入口自助注册（本文件）。注册码于 10:41 撤销——开放注册，
 *    填账号+密码+确认密码即可。
 *  - MeshCentral 自带公开注册保持关闭（newAccounts=false 不动）；本服务校验
 *    通过后，用一个只有「管理用户」位（siteadmin & 2）的专用服务账号，
 *    经官方控制通道发 adduser 命令建号——与 MeshCtrl AddUser 发的命令完全一致
 *    （meshctrl.js 的 adduser 分支），是正规建号手段，不直写数据库。
 *  - 新注册账号：siteadmin 不传（=0，无站点权）、不入任何设备组（设备与权限
 *    由站长后续按分发规矩分配）。改名一次：用户的一次由站长通道执行、台账
 *    当闸门，用完后站长可后台越权再改（见 ../account-kit/mcdb.js 的 rename）；
 *    用户改自己密码是底子自带功能，不限次。对用户的关卡只有本服务的防刷。
 *
 * 账号规则（用户 10:41 亲定）：最少 8 位、只许字母和数字、字母和数字都要有
 * （实现上限 32 位防滥用；系统按小写存）。重名提示「该账号已被注册」（2026-10-25 站长改定，全站统一用字）。
 * 密码规则（暂定口径，用户未单独定）：最少 8 位（实现上限 64 位）。
 *
 * 失败与封禁口径（写死，README 有给人看的版本）：
 *  - 设备 = 来源 IP + 设备 cookie（qfr_did，页面种下）双因子组合键。
 *  - 算一次失败：账号名格式、保留名或重名。密码格式不符、系统故障不计设备违规；
 *    所有请求仍受 IP 限速，已有封禁不放行，成功不清空当日计数。
 *  - 同一设备当日累计失败「超过 5 次」（即第 6 次失败）触发封禁，封到次日
 *    0 点（Asia/Shanghai）自动解除；解除在下一次请求时惰性判定并落日志。
 *  - 另有单 IP 限速：只拦恶意批量。10 秒内超过 8 次 POST 视为突发，429。
 *    10 分钟内超过 40 次 POST 也 429。手改表单的普通重试不按这个门槛封。
 *    与按自然日的失败封禁叠加，两套计数不互相替代。
 *  - 日志只记时间、设备短哈希、IP、尝试的账号名、结果与计数——绝不记密码明文。
 *
 * 配置（QFREG_CONFIG，默认 /opt/qfremote-register/config.json）：
 *  { port, bind, tlsKey, tlsCert, svcUser, svcPass,
 *    mcUrl, stateFile, logFile, accountsFile }
 *  （旧配置里的 codeSha256 字段已废止，服务不再读取。）
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const {edgeRegistrationIP,registrationExclusions}=require('../registration-ip.cjs');

/* ===== 许可注册门（阶段 C-2）：经内网接口问扩展服务（唯一写者），本服务不直写许可状态 ===== */
const LIC_SECRET_FILE = process.env.QFLIC_SECRET_FILE || '/opt/qfremote-license/internal.secret';
function licInternal(pathname, payload) {
  return new Promise((resolve) => {
    let secret = '';
    try { secret = fs.readFileSync(LIC_SECRET_FILE, 'utf8').trim(); } catch (e) { return resolve(null); }
    if (!secret) return resolve(null);
    const body = JSON.stringify(payload || {});
    const r = http.request({ hostname: '127.0.0.1', port: 8448, path: pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-QF-Internal-Secret': secret }, timeout: 5000 }, (resp) => {
      if (resp.statusCode < 200 || resp.statusCode >= 300) { resp.resume(); return resolve(null); }
      resp.on('error', () => resolve(null));
      resp.on('aborted', () => resolve(null));
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => { if (resp.statusCode !== 200) return resolve(null); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { resolve(null); } });
    });
    r.on('timeout', () => { r.destroy(); resolve(null); });
    r.on('error', () => resolve(null));
    r.write(body); r.end();
  });
}
const L6_MSG = '该设备或网络已注册过账号。根据注册规则，同一设备、同一网络只能注册一个账号，本次注册未完成。如有疑问，请联系智能客服。';

const CONFIG_PATH = process.env.QFREG_CONFIG || '/opt/qfremote-register/config.json';
let _WebSocket = null;
function loadWebSocket() {
  if (_WebSocket) return _WebSocket;
  try { _WebSocket = require('/opt/meshcentral/node_modules/ws'); }
  catch (e) { _WebSocket = require('ws'); }
  return _WebSocket;
}

// ---------- 上海时间（封禁按自然日，次日 0 点解除） ----------
function shanghaiDayKey(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}
function nextShanghaiMidnightMs(now) {
  return Date.parse(shanghaiDayKey(now) + 'T00:00:00+08:00') + 86400000;
}

// ---------- 失败/封禁状态机（纯逻辑，可单测） ----------
// record: { day, fails, bannedUntil }
function rollDay(rec, now) {
  const today = shanghaiDayKey(now);
  if (rec.day !== today) { rec.day = today; rec.fails = 0; rec.bannedUntil = null; }
}
function checkBan(rec, now) {
  // 先判过期再滚日：封禁到期时刻永远在次日 0 点，与滚日同时发生，
  // 先滚日会把 bannedUntil 清掉、过期标记（要落日志）就丢了。
  let expired = false;
  if (rec.bannedUntil && now >= rec.bannedUntil) { expired = true; rec.bannedUntil = null; rec.fails = 0; }
  rollDay(rec, now);
  if (rec.bannedUntil && now < rec.bannedUntil) return { banned: true, until: rec.bannedUntil };
  return { banned: false, expired };
}
function applyFailure(rec, now) {
  rollDay(rec, now);
  rec.fails += 1;
  if (rec.fails > 5 && !rec.bannedUntil) {
    rec.bannedUntil = nextShanghaiMidnightMs(now);
    return { fails: rec.fails, justBanned: true, until: rec.bannedUntil };
  }
  return { fails: rec.fails, justBanned: false };
}

// 注册频率只拦恶意批量。普通改表单重试留在 10 分钟 40 次以内。
// 10 秒内第 9 次起算突发。prior 不含本次；返回的 recent 含本次，调用方写回。
const REGISTER_WINDOW_MS = 600000;
const REGISTER_WINDOW_MAX = 40;
const REGISTER_BURST_MS = 10000;
const REGISTER_BURST_MAX = 8;
function registerRateDecision(now, prior) {
  const recent = (Array.isArray(prior) ? prior : []).filter((t) => Number.isFinite(t) && now - t < REGISTER_WINDOW_MS && now - t >= 0);
  recent.push(now);
  const burst = recent.filter((t) => now - t < REGISTER_BURST_MS).length;
  const blocked = burst > REGISTER_BURST_MAX || recent.length > REGISTER_WINDOW_MAX;
  return { blocked, recent, reason: blocked ? (burst > REGISTER_BURST_MAX ? 'burst' : 'window') : '' };
}

// ---------- 校验规矩 ----------
const RESERVED = new Set(['qf-regsvc', 'admin', 'administrator', 'root', 'system', 'support', 'qfremote', 'wayne', 'a718983610@gmail.com', '718983610']);
function validateUsernameInput(raw) {
  const name = String(raw || '').toLowerCase().trim();
  if (name.length < 8) return { ok: false, name, msg: '账号须为字母与数字的组合，至少 8 位，请检查后重试。' };
  if (name.length > 32) return { ok: false, name, msg: '账号最多 32 位，请检查后重试。' };
  if (!/^[a-z0-9]+$/.test(name)) return { ok: false, name, msg: '账号须为字母与数字的组合，至少 8 位，请检查后重试。' };
  if (!/[a-z]/.test(name)) return { ok: false, name, msg: '账号须为字母与数字的组合，至少 8 位，请检查后重试。' };
  if (!/[0-9]/.test(name)) return { ok: false, name, msg: '账号须为字母与数字的组合，至少 8 位，请检查后重试。' };
  if (RESERVED.has(name)) return { ok: false, name, reserved: true, msg: '该账号名不可用，请更换一个。' };
  return { ok: true, name };
}
function validatePasswordInput(pw, pw2, username) {
  pw = String(pw || ''); pw2 = String(pw2 || '');
  if (pw !== pw2) return { ok: false, msg: '两次输入的密码不一致，请检查后重试。' };
  // 暂定口径（用户 10:41 未单独定密码规则）：最少 8 位，上限 64 位防滥用。
  if (pw.length < 8) return { ok: false, msg: '密码至少 8 位，请检查后重试。' };
  if (pw.length > 64) return { ok: false, msg: '密码最多 64 位，请检查后重试。' };
  return { ok: true };
}

// ---------- F-12 试用开通 pending（provisioning） ----------
// 账号已建、register-success 未确认（许可服务不可达/回执异常）时落一条
// pending 记录（按 username 幂等 upsert，不重置 createdAt），供内网重试
// 入口幂等重放 register-success——许可侧 registerSuccess 本身幂等
// （已有 trialKeyId 不重发、regLedger 同值覆写），重试成功即删记录。
function upsertProvisioningPending(state, rec, now) {
  if (!state.provisioningPending) state.provisioningPending = {};
  const prev = state.provisioningPending[rec.username];
  const entry = {
    username: rec.username,
    deviceHash: rec.deviceHash || (prev && prev.deviceHash) || '',
    ip: rec.ip || (prev && prev.ip) || '',
    via: rec.via || (prev && prev.via) || 'self-reg',
    status: 'pending',
    attempts: (prev ? prev.attempts || 0 : 0) + 1,
    createdAt: prev ? prev.createdAt : now,
    lastAttemptAt: now,
  };
  state.provisioningPending[rec.username] = entry;
  return entry;
}
function clearProvisioningPending(state, username) {
  if (state.provisioningPending && state.provisioningPending[username]) {
    delete state.provisioningPending[username];
    return true;
  }
  return false;
}
// sendFn(payload) -> Promise<receipt|null>；username 给定只重试该条，
// 否则重试全部 pending。返回逐条结果；失败保留记录并累计 attempts。
async function retryProvisioningPending(state, sendFn, now, username) {
  if (!state.provisioningPending) state.provisioningPending = {};
  const names = username ? [username] : Object.keys(state.provisioningPending);
  const results = [];
  for (const name of names) {
    const entry = state.provisioningPending[name];
    if (!entry) { results.push({ username: name, ok: false, code: 'NOT_PENDING' }); continue; }
    const receipt = await sendFn({ username: entry.username, deviceHash: entry.deviceHash || '', ip: entry.ip || '' });
    if (receipt && receipt.ok === true) {
      delete state.provisioningPending[name];
      results.push({ username: name, ok: true, status: 'confirmed' });
    } else {
      entry.attempts = (entry.attempts || 0) + 1;
      entry.lastAttemptAt = now;
      results.push({ username: name, ok: false, code: 'STILL_UNCONFIRMED', attempts: entry.attempts });
    }
  }
  return results;
}

// ---------- 主服务 ----------
function main() {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const PAGE = fs.readFileSync(path.join(__dirname, 'register.html'), 'utf8');
  const bind = cfg.bind || '127.0.0.1';
  if (bind !== '127.0.0.1' && bind !== '::1') throw Error('REGISTER_REQUIRES_LOCAL_EDGE');
  const excludedIPs=registrationExclusions(process.env.QFR_REGISTRATION_EXCLUDED_IPS);
  const stateFile = cfg.stateFile, logFile = cfg.logFile, accountsFile = cfg.accountsFile;

  const registrationState = require('./registration-state.cjs').createRegistrationState(stateFile, { priorReceipts: accountsFile });
  let state = { devices: {}, ipWindows: {} };
  try { state = registrationState.read(); } catch { /* Mutating requests report unavailable below. */ }
  if (!state.devices) state.devices = {};
  if (!state.ipWindows) state.ipWindows = {};
  if (!state.provisioningPending) state.provisioningPending = {};
  function saveState() {
    registrationState.save(state);
  }
  createAccount.registrationState = () => { state = registrationState.read(); };
  createAccount.registrationState.validate = () => registrationState.read();
  createAccount.registrationState.checkReceipts = () => registrationState.checkReceipts();
  function log(obj) {
    const line = JSON.stringify(Object.assign({ at: new Date().toISOString() }, obj)) + '\n';
    try { fs.appendFileSync(logFile, line); } catch (e) { /* 日志写不了不拦正事 */ }
  }
  const deviceKeyOf = (ip, did) => crypto.createHash('sha256').update(ip + '\n' + (did || '')).digest('hex');
  const shortHash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);

  // 经官方控制通道建号（与 MeshCtrl AddUser 同一条命令）
  // realname 为可选第三参（站长创建账号时带显示名）：非空才进 adduser 命令，
  // 落 MC user.realname；自助注册调用点不传，行为逐字不变。
  function createAccount(username, password, realname) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (r) => { if (!done) { done = true; try { ws.close(); } catch (e) {} resolve(r); } };
      const auth = Buffer.from(cfg.svcUser).toString('base64') + ',' + Buffer.from(cfg.svcPass).toString('base64');
      const WebSocket = loadWebSocket();
      const ws = new WebSocket(cfg.mcUrl || 'wss://127.0.0.1:8443/control.ashx', { rejectUnauthorized: false, headers: { 'x-meshauth': auth } });
      const timer = setTimeout(() => finish({ ok: false, result: 'timeout' }), 10000);
      ws.on('open', () => {
        const cmd = { action: 'adduser', username, pass: password, responseid: 'qfreg' };
        if (realname) cmd.realname = realname;
        ws.send(JSON.stringify(cmd));
      });
      ws.on('message', (data) => {
        let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
        if (m && m.action === 'adduser' && m.responseid === 'qfreg') {
          clearTimeout(timer);
          finish({ ok: m.result === 'ok', result: String(m.result || 'unknown') });
        }
      });
      ws.on('error', () => { clearTimeout(timer); finish({ ok: false, result: 'conn-error' }); });
    });
  }

  // The production creator always carries its durable registration claim store.
  // Unit-level creators can provide their own isolated implementation.
  createAccount.reservations = require('./registration-reservations.cjs')
    .createRegistrationReservations(stateFile + '.pending-registration.json');

  function clientIp(req) {
    // 只认本机回环来的 X-Forwarded-For（将来若挂反代在本机），其余一律用连接地址
    const remote = req.socket.remoteAddress || '';
    if ((remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1') && req.headers['x-forwarded-for']) {
      return String(req.headers['x-forwarded-for']).split(',')[0].trim();
    }
    return remote.replace(/^::ffff:/, '');
  }
  function parseCookies(req) {
    const out = {};
    String(req.headers.cookie || '').split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
    });
    return out;
  }
  function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  }

  async function handleRegister(req, res) {
    try { createAccount.registrationState?.(); }
    catch { return sendJson(res, 503, { ok: false, code: 'REGISTRATION_STATE_UNAVAILABLE',
      msg: '注册数据暂时无法核对，本次未创建账号，请稍后重试。' }); }
    const now = Date.now();
    const ip = typeof edgeRegistrationIP === 'function' ? edgeRegistrationIP(req, excludedIPs) : clientIp(req);
    if (!ip) {
      req.resume();
      return sendJson(res,503,{ok:false,code:'REGISTER_ORIGIN_UNVERIFIED',msg:'暂时无法核验注册请求来源，请稍后重试。'});
    }
    const cookies = parseCookies(req);
    const did = cookies.qfr_did || '';
    const dkey = deviceKeyOf(ip, did);
    const devTag = shortHash(dkey);

    // 限速（单 IP 10 分钟 15 次 POST）
    const rate = registerRateDecision(now, state.ipWindows[ip]);
    state.ipWindows[ip] = rate.recent;
    if (rate.blocked) { saveState(); log({ ev: 'ratelimited', dev: devTag, ip, reason: rate.reason }); return sendJson(res, 429, { ok: false, msg: '操作过于频繁，请稍后再试。' }); }

    // 设备记录与封禁判定
    let rec = state.devices[dkey];
    if (!rec) { rec = state.devices[dkey] = { ip, did: shortHash(did || 'nocookie'), day: shanghaiDayKey(now), fails: 0, bannedUntil: null }; }
    rec.ip = ip;
    const ban = checkBan(rec, now);
    if (ban.expired) log({ ev: 'ban-expired', dev: devTag, ip });
    if (ban.banned) {
      saveState();
      log({ ev: 'blocked-while-banned', dev: devTag, ip });
      return sendJson(res, 403, { ok: false, banned: true, msg: '本设备今日注册失败次数过多，已暂停注册，次日 0 点恢复。如有疑问，请联系官方客服。' });
    }
    try { saveState(); }
    catch { return sendJson(res, 503, { ok: false, code: 'REGISTRATION_STATE_UNAVAILABLE',
      msg: '注册数据尚未保存，本次未创建账号，请稍后重试。' }); }

    // 读 body（限 8KB）
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8192) req.destroy(); });
    await new Promise(r => { req.on('end', r); req.on('close', r); });
    let data = {};
    try { data = JSON.parse(body || '{}'); } catch (e) { /* 当作空提交，走码错分支 */ }

    const fail = (reason, msg, opts) => {
      const r = applyFailure(rec, now);
      saveState();
      log({ ev: 'fail', dev: devTag, ip, user: String(data.username || '').slice(0, 40), reason, fails: r.fails, banned: r.justBanned });
      if (r.justBanned) {
        log({ ev: 'banned', dev: devTag, ip, until: new Date(r.until).toISOString() });
        return sendJson(res, 403, { ok: false, banned: true, msg: '注册失败次数过多，本设备今日已暂停注册，次日 0 点恢复。' });
      }
      const left = 6 - r.fails;
      // opts.exact：文案逐字返回（如重名提示用用户原话），不拼剩余次数后缀
      return sendJson(res, 200, { ok: false, msg: (opts && opts.exact) ? msg : msg + (r.fails >= 3 ? '（今日再失败 ' + left + ' 次，本设备将暂停注册至次日。）' : '') });
    };

    // 成功台账门（一设备一 IP 一账号）：命中直接按 L6 拒绝，不计失败、不产封禁记录，
    // 与上方失败计数防刷并行不互扰。许可服务不可用时不能绕过注册台账。
    const licDeviceHash = crypto.createHash('sha256').update('did:' + (did || '')).digest('hex');
    const regChk = await licInternal('/internal/license/register-check', { deviceHash: did ? licDeviceHash : '', ip });
    if (!regChk || regChk.ok !== true || typeof regChk.allow !== 'boolean') {
      return sendJson(res, 503, { ok: false, code: 'REGISTER_LEDGER_UNAVAILABLE',
        msg: '暂时无法核对注册台账，本次未创建账号，请稍后重试。' });
    }
    if (regChk.allow === false && regChk.reason === 'origin-unverified') {
      return sendJson(res, 503, { ok: false, code: 'REGISTER_ORIGIN_UNAVAILABLE',
        msg: '注册服务的网络配置尚未确认，本次未创建账号，请稍后重试。' });
    }
    if (regChk && regChk.ok && regChk.allow === false) {
      if (regChk.reason==='origin-unverified') return sendJson(res,503,{ok:false,code:'REGISTER_ORIGIN_UNVERIFIED',msg:'暂时无法核验注册请求来源，请稍后重试。'});
      log({ ev: 'reg-ledger-reject', dev: devTag, ip, reason: regChk.reason || '' });
      return sendJson(res, 200, { ok: false, msg: L6_MSG });
    }

    const vu = validateUsernameInput(data.username);
    if (!vu.ok) return fail(vu.reserved ? 'username-reserved' : 'username-format', vu.msg);
    const vp = validatePasswordInput(data.password, data.password2, vu.name);
    if (!vp.ok) { saveState(); return sendJson(res, 200, { ok: false, code: 'PASSWORD_INVALID', msg: vp.msg }); }

    /* Invitation transport validation.
     * An invitation is an optional opaque input, never an account identity.
     * Validate it before creating the account or reserving resources.
     */
    if (data.inviteCode != null && (typeof data.inviteCode !== 'string' || data.inviteCode.length > 128)) {
      return sendJson(res, 400, { ok: false, code: 'INVITE_CODE_INVALID', msg: '邀请码格式不正确，本次未创建账号。' });
    }

    /* Durable registration resource claim.
     * The username, device and IP are registration-policy resources.
     * A claim prevents duplicate creation; it never proves account ownership.
     */
    const reservations = createAccount.reservations;
    const claim = reservations?.claim({ username: vu.name, ip, deviceHash: did ? licDeviceHash : '',
      inviteCode: typeof data.inviteCode === 'string' ? data.inviteCode.trim().toUpperCase() : '' });
    if (claim && claim.ok !== true) return sendJson(res, claim.code === 'REGISTRATION_PENDING' ? 409 : 503,
      { ok: false, pending: true, code: claim.code, msg: '已有注册操作待核对，本次未再次创建账号，请稍后重试或联系站长。' });
    if (claim) {
      const current = await licInternal('/internal/license/register-check', { deviceHash: did ? licDeviceHash : '', ip });
      if (current?.ok !== true || current.allow !== true) {
        if (reservations.release(claim.id).ok !== true) return sendJson(res, 503,
          { ok: false, pending: true, code: 'REGISTRATION_PENDING', msg: '注册预留待核对，本次未创建账号。' });
        return sendJson(res, current?.ok === true && current.allow === false ? 200 : 503,
          { ok: false, code: 'REGISTRATION_GATE_CHANGED', msg: '注册条件已变化，本次未创建账号，请核对后再试。' });
      }
    }

    /* Remote account creation.
     * MeshCentral remains the account creator.
     * Its result must be handled before any completion receipt is written.
     */
    const created = await createAccount(vu.name, String(data.password));
    if (!created.ok) {
      if (claim) {
        if (!['User already exists', 'Invalid password', 'Invalid username', 'maxUsersExceed'].includes(created.result)) return sendJson(res, 503, {
          ok: false, pending: true, code: 'REGISTRATION_CREATE_UNCONFIRMED',
          msg: '建号结果尚未确认，请联系站长核对，请勿重复创建。' });
        if (reservations.release(claim.id).ok !== true) return sendJson(res, 503,
          { ok: false, pending: true, code: 'REGISTRATION_PENDING', msg: '注册预留待核对，请联系站长。' });
      }
      if (created.result === 'User already exists') return fail('username-taken', '该账号已被注册', { exact: true });
      if (created.result === 'Invalid password') { saveState(); return sendJson(res, 200, { ok: false, code: 'PASSWORD_INVALID', msg: '密码不符合要求，请修改后重试。' }); }
      if (created.result === 'Invalid username') return fail('username-format', '账号须为字母与数字的组合，至少 8 位，请检查后重试。');
      log({ ev: 'create-error', dev: devTag, ip, user: vu.name, result: created.result });
      saveState(); return sendJson(res, 503, { ok: false, msg: '服务器暂时出现问题，本次注册未成功，请稍后再试。' });
    }
    /* Persist the confirmed remote creation claim.
     * Record a known remote success before the following service call.
     * A missing receipt requires reconciliation rather than another create.
     */
    if (claim && reservations.created(claim.id).ok !== true) return sendJson(res, 503, {
      ok: false, accountCreated: true, pending: true, code: 'REGISTRATION_CREATE_RECEIPT_PENDING',
      msg: '账号已创建，建号回执尚未保存，请联系站长核对。' });

    /* License completion payload.
     * The extension service owns the license and trial ledger.
     * Pass the confirmed username and the original request resources.
     */
    const licensePayload = { username: vu.name, deviceHash: did ? licDeviceHash : '', ip };
    const inviteCode = typeof data.inviteCode === 'string' ? data.inviteCode.trim().toUpperCase() : '';
    if (inviteCode) licensePayload.inviteCode = inviteCode;
    const licenseReceipt = await licInternal('/internal/license/register-success', licensePayload);

    /* Primary license receipt policy.
     * A created MeshCentral account does not confirm license registration.
     * Keep unknown outcomes visible so callers do not repeat creation.
     */
    if (licenseReceipt?.ok !== true && licenseReceipt?.registrationComplete !== true) return sendJson(res, 503, {
      ok: false, accountCreated: true, pending: true, code: 'REGISTRATION_LICENSE_PENDING',
      msg: '账号已创建，许可登记尚未确认，请联系站长核对，请勿重复创建账号。' });

    /* Invitation receipt metadata.
     * Registration and invitation completion have separate receipts.
     * Retain the supplied code and the authoritative registration timestamp.
     */
    const receiptRow = { username: vu.name, at: new Date().toISOString(), via: 'self-reg' };
    if (inviteCode && licenseReceipt?.ok !== true && licenseReceipt?.registrationComplete !== true) return sendJson(res, 503, {
      ok: false, accountCreated: true, pending: true, code: 'REGISTRATION_LICENSE_PENDING', msg: '账号已创建，许可登记待核对，请勿重复注册。' });
    const invitation = inviteCode ? {
      code: inviteCode,
      registeredAt: Number.isSafeInteger(licenseReceipt.registeredAt) ? licenseReceipt.registeredAt : null,
      pending: licenseReceipt.invite?.ok !== true && licenseReceipt.pending !== false,
      resultCode: licenseReceipt.invite?.ok === true ? null : (licenseReceipt.invite?.code || 'INVITATION_PENDING'),
    } : null;
    if (invitation) receiptRow.invitation = invitation;

    const trialActivated = licenseReceipt?.ok === true;
    if (trialActivated) clearProvisioningPending(state, vu.name);
    else upsertProvisioningPending(state, { username: vu.name, deviceHash: did ? licDeviceHash : '', ip, via: 'self-reg' }, now);
    /* Validate the existing success receipt file.
     * A malformed history must be preserved for reconciliation.
     * Validate it before appending a new completion record.
     */
    try { createAccount.registrationState?.checkReceipts?.(); }
    catch { return sendJson(res, 503, { ok: false, accountCreated: true, pending: true,
      code: 'REGISTRATION_RECEIPT_PENDING', msg: '账号已创建，原登记文件暂不可用，请联系站长核对。' }); }

    /* Persist the local completion receipt.
     * Record append and state persistence have separate error outcomes.
     * Preserve both outcomes for the completion policy below.
     */
    let receiptError = null, stateError = null;
    try { fs.appendFileSync(accountsFile, JSON.stringify(receiptRow) + '\n'); } catch (error) { receiptError = error; }
    try { saveState(); } catch (error) { stateError = error; }

    /* Local persistence receipt policy.
     * Only confirmed local writes can complete registration.
     * Failures here happen after account creation and must say so.
     */
    if (receiptError || stateError) return sendJson(res, 503, { ok: false, accountCreated: true, pending: true,
      code: 'REGISTRATION_RECEIPT_PENDING', msg: '账号已创建，登记回执尚未保存，请联系站长核对。' });

    /* Release the completed registration claim.
     * Release resources only after the completion writes finish.
     * An uncertain release remains pending for reconciliation.
     */
    if (claim && reservations.release(claim.id).ok !== true) return sendJson(res, 503, {
      ok: false, accountCreated: true, pending: true, code: 'REGISTRATION_RECEIPT_PENDING',
      msg: '账号已创建，注册完成回执尚未确认，请联系站长核对。' });

    /* Invitation result response.
     * A completed account may still have an unresolved invitation.
     * Return that outcome without promising a reward or recreating an account.
     */
    if (invitation && licenseReceipt.invite?.ok !== true) return sendJson(res, invitation.pending ? 503 : 409, {
      ok: false, accountCreated: true, registrationComplete: true, pending: invitation.pending,
      invite: { ok: false, code: invitation.resultCode }, code: invitation.resultCode,
      msg: '账号已创建并完成许可登记，邀请结果尚未完成。请保留账号，联系站长核对邀请记录，请勿重复注册。',
    });

    /* Complete the registration response.
     * All installed completion policies have accepted their receipts.
     * The existing software login and device-binding instructions follow.
     */
    log({ ev: trialActivated ? 'success' : 'trial-unconfirmed', dev: devTag, ip, user: vu.name, failsToday: rec.fails });
    if (!trialActivated) return sendJson(res, 200, { ok: false, code: 'TRIAL_UNCONFIRMED', accountCreated: true, provisioning: 'pending', msg: '账号已创建，试用权益尚未确认。请勿重复注册，请联系官方客服核对。' });
    return sendJson(res, 200, { ok: true, msg: '注册成功。请打开 QFRemote 软件，使用新注册的账号和密码登录，登录后即可绑定本机设备并自助生成 API 密钥。' });
  }

  // ===== 站长创建账号（内网口，站长 2026-10-26 15:18 令）=====
  // 与自助注册共用 validateUsernameInput / validatePasswordInput / createAccount /
  // register-success 回写同一条开户链；风控段物理隔离：不经 ipWindows 限速、
  // 不建设备记录、不计失败、不查 register-check；成功回写传空 deviceHash/ip，
  // 许可 regLedger 不落账（站长开户不占「一设备一 IP 一号」名额）。
  // 鉴权与 ext isInternal 同口径：回环来源＋x-qf-internal-secret 与密钥文件一致，
  // 且鉴权在读请求体之前。密码只在请求体内存与 MC 哈希落盘间流转，日志绝不记。
  // 内网口共用鉴权（回环＋密钥文件）与读体（ext readJsonBody 同形态：
  // Buffer 分块收集、超限 drain 后回单次 BAD_BODY，门二 D3/D4/D5）。
  function internalAuthOk(req) {
    const remote = (req.socket && req.socket.remoteAddress) || '';
    const loop = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    let secret = '';
    try { secret = fs.readFileSync(LIC_SECRET_FILE, 'utf8').trim(); } catch (e) {}
    return !!(loop && secret && req.headers['x-qf-internal-secret'] === secret);
  }
  async function readInternalJson(req) {
    const chunks = [];
    let total = 0, over = false;
    req.on('data', c => { total += c.length; if (total > 8192) { over = true; return; } chunks.push(c); });
    await new Promise(r => { req.on('end', r); req.on('close', r); });
    if (over) return null;
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { return null; }
  }
  async function handleAdminCreate(req, res) {
    if (typeof internalAuthOk === 'function' ? !internalAuthOk(req) : false) {
      try { req.resume(); } catch (e) {} // 排空请求体再回执，防慢客户端挂住连接（门二 D5）
      return sendJson(res, 403, { ok: false, code: 'INTERNAL_AUTH', msg: '创建服务暂时不可用，本次创建未完成，请稍后再试。' });
    }
    try { createAccount.registrationState?.validate?.(); }
    catch { return sendJson(res, 503, { ok: false, code: 'REGISTRATION_STATE_UNAVAILABLE', msg: '注册数据暂时无法核对，本次未创建账号，请修复后重试。' }); }
    const data = typeof readInternalJson === 'function' ? await readInternalJson(req)
      : await (async () => { const chunks = []; let total = 0, over = false;
          req.on('data', c => { total += c.length; if (total > 8192) { over = true; return; } chunks.push(c); });
          await new Promise(r => { req.on('end', r); req.on('close', r); });
          if (over) return null;
          try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { return null; } })();
    if (!data) return sendJson(res, 400, { ok: false, code: 'BAD_BODY', msg: '请求内容不正确，本次创建未完成。' });
    const operator = String(data.operator || '').slice(0, 80);
    // 显示名预检：可空；非空按 Unicode 码点计 1–32，拒 C0/C1 控制字符、
    // 零宽与双向控制符（防后台列表显示名视觉欺骗；HTML 转义由渲染侧 esc 负责）。
    let realname = '';
    if (data.displayName != null && String(data.displayName).trim() !== '') {
      const dn = String(data.displayName).trim();
      if ([...dn].length > 32 || /[\x00-\x1F\x7F-\x9F\u200B-\u200D\uFEFF\u2060\u202A-\u202E\u2066-\u2069]/.test(dn)) {
        return sendJson(res, 200, { ok: false, code: 'DISPLAYNAME_INVALID', msg: '显示名太长或包含不可用字符，请改一下。' });
      }
      realname = dn;
    }
    const vu = validateUsernameInput(data.username);
    if (!vu.ok) return sendJson(res, 200, { ok: false, code: vu.reserved ? 'USERNAME_RESERVED' : 'USERNAME_FORMAT', msg: vu.msg });
    const vp = validatePasswordInput(data.password, data.password, vu.name);
    if (!vp.ok) return sendJson(res, 200, { ok: false, code: 'PASSWORD_WEAK', msg: vp.msg });
    const created = await createAccount(vu.name, String(data.password), realname || undefined);
    if (!created.ok) {
      if (created.result === 'User already exists') return sendJson(res, 200, { ok: false, code: 'USERNAME_TAKEN', msg: '该账号已被注册' });
      if (created.result === 'Invalid password') return sendJson(res, 200, { ok: false, code: 'PASSWORD_WEAK', msg: '密码至少 8 位，请检查后重试。' });
      if (created.result === 'Invalid username') return sendJson(res, 200, { ok: false, code: 'USERNAME_FORMAT', msg: '账号须为字母与数字的组合，至少 8 位，请检查后重试。' });
      if (created.result === 'maxUsersExceed') return sendJson(res, 200, { ok: false, code: 'USER_LIMIT', msg: '账号数量已达服务器上限，本次创建未成功。' });
      log({ ev: 'admin-create-error', user: vu.name, by: operator, result: created.result });
      return sendJson(res, 200, { ok: false, code: 'CREATE_FAILED', msg: '服务器暂时出现问题，本次创建未成功，请稍后再试。' });
    }

    /* Administrator license completion.
     * Administrative creation shares the trial registration service.
     * Empty device and IP fields do not consume self-registration resources.
     */
    const licRes = await licInternal('/internal/license/register-success', { username: vu.name, deviceHash: '', ip: '' });
    const licOk = licRes?.ok === true;
    if (licOk) clearProvisioningPending(state, vu.name);
    else upsertProvisioningPending(state, { username: vu.name, deviceHash: '', ip: '', via: 'admin-create' }, Date.now());
    let stateError = null;
    try { saveState(); } catch (error) { stateError = error; }

    /* Administrator primary receipt policy.
     * The administrative caller needs a confirmed license outcome.
     * A partial account must remain visible to its operator.
     */
    if (!licOk) return sendJson(res, 503, { ok: false, accountCreated: true, pending: true,
      code: 'REGISTRATION_LICENSE_PENDING', msg: '账号已创建，许可登记尚未确认，请核对后续登记，请勿重复创建。' });

    /* Administrator existing receipt validation.
     * Administrative creation uses the same persisted receipt history.
     * Preserve malformed history before any additional append.
     */
    try { createAccount.registrationState?.checkReceipts?.(); }
    catch { return sendJson(res, 503, { ok: false, accountCreated: true, pending: true,
      code: 'REGISTRATION_RECEIPT_PENDING', msg: '账号已创建，原登记文件暂不可用，请联系站长核对。' }); }

    /* Administrator receipt persistence.
     * Store the confirmed username and the responsible operator.
     * The following policy determines whether the append was confirmed.
     */
    let receiptError = null;
    try { fs.appendFileSync(accountsFile, JSON.stringify({ username: vu.name, at: new Date().toISOString(), via: 'admin-create', by: operator }) + '\n'); }
    catch (error) { receiptError = error; }

    /* Administrator local receipt policy.
     * A failed receipt append cannot confirm complete account creation.
     * Report the already-created account for operator reconciliation.
     */
    if (receiptError || stateError) return sendJson(res, 503, { ok: false, accountCreated: true, pending: true,
      code: 'REGISTRATION_RECEIPT_PENDING', msg: '账号已创建，登记回执尚未保存，请核对。' });

    /* Administrator completion response.
     * The response carries both the username and license receipt.
     * It is consumed by the extension service administrative route.
     */
    log({ ev: 'admin-create', user: vu.name, by: operator, licOk });
    return sendJson(res, 200, { ok: true, username: vu.name, licOk, provisioning: licOk ? 'confirmed' : 'pending' });
  }

  // ===== F-12 provisioning pending 幂等重试（内网口）=====
  // POST /internal/provisioning/retry {username?}：给定 username 只重试该条，
  // 省略重试全部 pending；逐条重放 register-success（许可侧幂等），成功删
  // 记录、失败保留并累计 attempts。鉴权与 admin-create 同口径。
  async function handleProvisioningRetry(req, res) {
    if (!internalAuthOk(req)) {
      try { req.resume(); } catch (e) {}
      return sendJson(res, 403, { ok: false, code: 'INTERNAL_AUTH', msg: '重试服务暂时不可用，请稍后再试。' });
    }
    const data = await readInternalJson(req);
    if (!data) return sendJson(res, 400, { ok: false, code: 'BAD_BODY', msg: '请求内容不正确。' });
    const username = data.username ? String(data.username).trim().toLowerCase() : null;
    const results = await retryProvisioningPending(state,
      (payload) => licInternal('/internal/license/register-success', payload), Date.now(), username);
    saveState();
    log({ ev: 'provisioning-retry', user: username || '*', results: results.map(r => ({ user: r.username, ok: r.ok })) });
    return sendJson(res, 200, { ok: true, results, pending: Object.keys(state.provisioningPending).length });
  }

  let registrationQueue = Promise.resolve();
  const runRegistration = (req, res) => {
    const task = registrationQueue.then(() => handleRegister(req, res));
    registrationQueue = task.catch(() => {});
    return task;
  };
  const server = https.createServer({ key: fs.readFileSync(cfg.tlsKey), cert: fs.readFileSync(cfg.tlsCert) }, (req, res) => {
    const u = new URL(req.url, 'https://localhost');
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/register')) {
      const cookies = parseCookies(req);
      const headers = {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      };
      if (!cookies.qfr_did) {
        const did = crypto.randomBytes(16).toString('hex');
        headers['Set-Cookie'] = 'qfr_did=' + did + '; Path=/; Max-Age=34560000; SameSite=Lax; Secure; HttpOnly';
      }
      res.writeHead(200, headers);
      res.end(PAGE);
      return;
    }
    if (req.method === 'GET' && u.pathname === '/health') return sendJson(res, 200, { ok: true });
    if (req.method === 'POST' && u.pathname === '/api/register') { runRegistration(req, res).catch(() => { try { sendJson(res, 500, { ok: false, msg: '服务器暂时出现问题，请稍后再试。' }); } catch (e) {} }); return; }
    if (req.method === 'POST' && u.pathname === '/internal/admin-create') { handleAdminCreate(req, res).catch(() => { try { sendJson(res, 500, { ok: false, msg: '服务器暂时出现问题，请稍后再试。' }); } catch (e) {} }); return; }
    if (req.method === 'POST' && u.pathname === '/internal/provisioning/retry') { handleProvisioningRetry(req, res).catch(() => { try { sendJson(res, 500, { ok: false, msg: '服务器暂时出现问题，请稍后再试。' }); } catch (e) {} }); return; }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });
  server.listen(cfg.port || 8444, bind, () => {
    console.log('qfremote-register listening on ' + bind + ':' + (cfg.port || 8444));
  });
}

if (require.main === module) main();
module.exports = { shanghaiDayKey, nextShanghaiMidnightMs, rollDay, checkBan, applyFailure, registerRateDecision, REGISTER_WINDOW_MS, REGISTER_WINDOW_MAX, REGISTER_BURST_MS, REGISTER_BURST_MAX, validateUsernameInput, validatePasswordInput, upsertProvisioningPending, clearProvisioningPending, retryProvisioningPending };
