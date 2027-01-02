'use strict';
/*
 * 注销生产接线候选（2026-12-29 夜班 round7 线5，正式 0/8，未部署）
 * =====================================================================
 * 在 stranger 线 default-off 候选（deletion-arm.cjs / login-cancel.cjs）
 * 之上补生产接线缺口，全部 fail-closed：
 *
 * 1. default-off：env 缺失/垃圾值一律 off；dry 只列到期、零处置步调用；
 *    =1 只是「申请武装」，还须一份新鲜、绑定 dry 清单哈希的批准记录，
 *    单靠改 env 不能开删。
 * 2. authVerified 来源：login-check 现无此字段，且绝不接受客户端自报
 *    布尔值。真正验过凭据的 loginshim 用内网密钥签发短时、单次、
 *    绑账号的断言（aud=login-cancel）；ext 验签+防重放后才触发
 *    登录自动取消。无断言 = 只回 deletionGate 标记，不取消。
 * 3. 权威时间：武装扫掠与登录取消都先过时钟信任检查（NTP 已同步、
 *    探针新鲜、偏移在阈内、墙钟未相对单调钟倒退/跳变）。不信任时
 *    两边都停：不提前删、也不任意恢复，结果带 clockTrust 可查。
 * 4. armed 前置检查：一次列全所有 blocker（批准/时钟/步骤齐全与
 *    available/步骤语义名实/18 项治理逐项裁定/权威缺口逐项豁免/
 *    社交单独武装/存储与审计可用/单实例锁/批量上限），不逐个挤牙膏。
 * 5. sweep + 结算：逐单执行前复核到期与未被取消（与登录取消竞态）、
 *    幂等键、任一步失败整单保持 pending 可重试、时钟中途失信立即停、
 *    结算记录可查（status/steps/approvalId/clockTrust）。
 *
 * 纯逻辑 + 依赖注入，零第三方依赖；不碰真账号、不读生产 env 之外状态。
 */
const crypto = require('crypto');

/* ---------------- 19 项治理表（与 DELETION_CHECKLIST 对齐；device-fingerprint 为第 19 项） ----------------
 * current: 整合树 accountDeletionSteps() 实况（名实核对）
 * target : 武装前必须达到的语义；semantics 不符 = blocker，不许改名糊弄
 * verify : 生产验证法（测试账号全链，逐项留证；本线未跑，均为待验）
 */
const GOVERNANCE_18 = [
  { id: 'fence-account', kind: 'purge', label: '锁定本次注册身份',
    current: 'G2 已定 ext 权威：ext-account-authority 持久围栏端口已接线，QFEXT_EXT_AUTHORITY=1 才注入；登录/发钥/写入路径查围栏另案，未注入明确拒绝',
    target: '锁定本次注册身份并停止新会话、发钥和数据写入',
    semantics: 'fence-account', verify: '申请后新会话/发钥/写入被拒，旧代次不误伤' },
  { id: 'revoke-sessions', kind: 'purge', label: '撤销全部会话',
    current: 'invalidateAllSessions(u,{deletion:true}) 持久化撤销 + evaluateSessionRevocation 回执判定',
    target: '撤销 xid/本站会话/在线连接并回读确认零残留会话',
    semantics: 'revoke-with-receipt', verify: '测试账号双端在线→到期→两端均被踢且重连拒绝' },
  { id: 'revoke-api-keys', kind: 'purge', label: '吊销全部 API 密钥',
    current: 'account-delete-steps 调 apiKeyDesk.revokeAccount(u)+list 回读零活钥，模块缺失 available=false 整单拒绝',
    target: '全部 API 密钥吊销且说明书随之失效，旧钥调用被拒',
    semantics: 'revoke-api-keys', verify: '生成 API 钥→到期→旧钥调用 401/403' },
  { id: 'revoke-automation', kind: 'purge', label: '撤销自动化授权与票据',
    current: '全落点已接：lea revokeGrant+revokeAllKeys（连带取消 job/在途）+按账号作废票据+回读零活钥零授权；端口不全 available=false',
    target: '自动化密钥、授权、重连票据和待执行任务全部撤销并回读为空',
    semantics: 'revoke-automation', verify: '持票据/自动化钥→到期→重连与调用均被拒' },
  { id: 'unbind-devices', kind: 'purge', label: '解绑全部设备槽位',
    current: 'G3 单事务夹具端口已接线（licenseClose）；生产未注入——冻结模块内 closeLicenseAccount 独立变更另批+存量 subject 迁移未定，保持拒绝不以 reclaim 冒充',
    target: '设备槽位（电脑/移动端）逐台解绑并回读为空',
    semantics: 'unbind-devices', verify: '绑 2 台测试设备→到期→设备列表为空、旧设备连不上' },
  { id: 'void-entitlements', kind: 'purge', label: '作废密钥/Pro 权益、积分清零',
    current: '同 unbind 共用 G3 单事务（积分清零/未决兑换取消留匿名痕在事务内）；生产未注入保持拒绝',
    target: '名下密钥回收、Pro 权益作废、积分清零各有回执',
    semantics: 'void-entitlements', verify: '带 Pro+积分测试账号→到期→权益/积分查询为零' },
  { id: 'delete-profile', kind: 'purge', label: '删除统一档案',
    current: 'profileCore.purgeAccount 真删（批 1 入树），不再 adminReset 重置冒充',
    target: '昵称/头像/自定义主题图标真删或匿名化到不可关联，回读为空',
    semantics: 'delete-profile', verify: '设昵称头像主题→到期→档案接口查无此人' },
  { id: 'delete-theme', kind: 'purge', label: '删除主题与生成任务',
    current: 'theme-purge 已接线，QFEXT_THEME_DELETE=1+dataDir 才 available（G6 开关随 armed，默认关），运行须 subject+operationId；theme 写路径核墓碑围栏',
    target: '主题、图标和生成任务（含 _image）真删并回读零残留',
    semantics: 'delete-theme', verify: '建主题+生成任务→到期→主题接口查无此人' },
  { id: 'delete-feedback', kind: 'purge', label: '删除账号归属反馈',
    current: '双落点串行：account-feedback 账号日志严格重读清理 + feedbackRelay 中继落盘清理回 relayedCopies；邮箱副本口径待 G7',
    target: '账号归属反馈删除；中继副本按留存口径登记（删/匿名/留痕三选一裁定）',
    semantics: 'delete-feedback', verify: '提交反馈→到期→列表为空、编号查不到' },
  { id: 'delete-unattributed-feedback', kind: 'purge', label: '清除无归属反馈本人记录',
    current: 'G7 已定：只删 contact 与已核验身份全等的我方副本、其余保留计数、已投递邮箱副本匿名保留披露；端口未注入（forum 文件路径/已核验邮箱源）明确拒绝',
    target: '其他反馈系统本人记录核对清除，不猜归属',
    semantics: 'delete-unattributed-feedback', verify: '无归属反馈→到期→本人记录查不到、他人不受影响' },
  { id: 'delete-owned-files', kind: 'purge', label: '删除控制台文件索引',
    current: 'fileStage.purgeAccount(u) 索引+blob 实体一并删，pin 住/unlink 失败保留索引整单失败重试',
    target: '文件索引与实体一并处置或明确登记只删索引的裁定',
    semantics: 'delete-owned-files', verify: '上传文件→到期→索引与实体均查不到' },
  { id: 'clear-registration', kind: 'purge', label: '清除注册台账',
    current: 'G4 已定 ext 签发：buildLedgerWiring 组 issuer+verifier 注入 lic 构造，精确行集+代次；密钥文件站长落位+ext 权威开关齐才 available',
    target: '本次注册台账清除且同名重注册为新代次、旧数据不串',
    semantics: 'clear-registration', verify: '到期→台账查无此代次、重注册隔离' },
  { id: 'clear-freeze-bans', kind: 'purge', label: '清除冻结封禁残留',
    current: 'G5 口径已定（subject+operationId 清、共享保留、审计哈希墓碑）；freeze-purge 夹具端口已接线，生产分仓（loginshim/license）+lic 单写者未解未注入默认 unavailable',
    target: '本人冻结、封禁和判定缓存残留清除，共享设备/IP 记录不误删',
    semantics: 'clear-freeze-bans', verify: '带冻结残留账号到期→残留查不到、他人不受影响' },
  { id: 'detach-retained', kind: 'purge', label: '解除留存物本人关联',
    current: 'G8 口径已定 retain-audit（留金额/时间/标识哈希、账号解绑）；history-unlink 夹具端口+policy 已接线，生产分仓适配+单写者协调另案默认 unavailable',
    target: '许可历史、订单和审计中的本人关联解除，金额与他人记录不变',
    semantics: 'detach-retained', verify: '有订单账号到期→留存物在、本人关联已解绑' },
  { id: 'delete-social', kind: 'purge', label: '删除好友关系与论坛资料',
    current: '批 3 整链入树：注销版 gate 接收（批准+围栏证明+忙锁）+ friends/forum/chat/support 真删；QFEXT_SOCIAL_DELETE 未开或双钥未配时 available=false；夜班本地 JSON 清理双保留未接线、去留待定夺',
    target: '好友双向关系删除、论坛本人内容与参与索引删除（他人回复保留）、聊天/客服本人记录删除，经回环服务接口而非直改文件',
    semantics: 'delete-social', verify: '互加好友+发帖→到期→对方好友列表无此人、本人帖子正文已删、他人回复保留' },
  { id: 'device-fingerprint', kind: 'purge', label: '删除设备指纹关联',
    current: 'A 真删已定并列第 19 项：五端口（license 设备归属/台账设备行/积分设备/LEA 绑定/控制台节点）齐才 available，生产五端口未注入默认 unavailable',
    target: '本人指纹关联真删，共享/改绑设备上他人关联保留',
    semantics: 'device-fingerprint', verify: '共享设备账号到期→本人关联删、他人关联保留' },
  { id: 'delete-account', kind: 'purge', label: '删除账号本体',
    current: 'G2 已定 ext 侧删除：ext 权威 deleteAccount（先围栏、哈希墓碑、同名新代次）端口已接线；MC 本体账号行与登录路径切流另案，未注入 BAN_REFUSED 绝不 ban 冒充',
    target: '账号本体真删（不封禁），同名可重注册为新代次',
    semantics: 'delete-account', verify: '到期→账号查询不存在、旧密登录拒绝、同名可重注册' },
  { id: 'retain-orders', kind: 'retain', label: '订单/支付依法留存',
    current: '清单标 RETAINED 即过，未做与账号解绑标识（detach-retained 步承担解绑）',
    target: '订单留存但账号标识解绑/哈希化，财务可对账、不可反查到人',
    semantics: 'retain-anonymized', verify: '有订单账号到期→订单在、账号标识已解绑' },
  { id: 'retain-audit', kind: 'retain', label: '审计日志留痕',
    current: '清单标 RETAINED 即过，未做标识哈希化（detach-retained 步承担解绑）',
    target: '审计留痕、账号标识哈希化，注销事件本身可查',
    semantics: 'retain-anonymized', verify: '到期→审计可查注销事件、标识为哈希' },
];
/* device-fingerprint 已按确认口径列治理表第 19 项（purge 步），
 * 不再是表外权威缺口；五端口未注入时以 step-unavailable 拦截。 */
const AUTHORITY_GAPS = [];

/* ---------------- 模式解析：default-off ---------------- */
function parseMode(env) {
  const v = String((env && env.QFEXT_ACCOUNT_DELETE_EXECUTE) || '').trim();
  if (v === 'dry') return 'dry';
  if (v === '1') return 'armed-request';
  return 'off'; // 缺失/0/垃圾值一律 off，部署即安全
}
function socialArmed(env) {
  return String((env && env.QFEXT_SOCIAL_DELETE) || '').trim() === '1';
}

/* ---------------- 权威时间 ----------------
 * probe 由接线层注入：生产跑 timedatectl/chronyc 后用下面解析器，
 * 或等价 NTP 探针；probe = {synchronized, offsetMs, probedAt}。
 * 墙钟跳变检测：与单调钟增量比对，偏差超阈 = 不信任。
 */
function parseTimedatectl(text) {
  const m = {};
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf('='); if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!('NTPSynchronized' in m)) return null;
  return { synchronized: m.NTPSynchronized === 'yes', offsetMs: null, source: 'timedatectl' };
}
function parseChronycTracking(text) {
  const t = String(text || '');
  const off = t.match(/System time\s*:\s*([\d.]+) seconds (fast|slow)/);
  const leap = t.match(/Leap status\s*:\s*(.+)/);
  if (!off) return null;
  return {
    synchronized: !!leap && /Normal/i.test(leap[1]),
    offsetMs: Math.round(parseFloat(off[1]) * 1000) * (off[2] === 'fast' ? 1 : -1),
    source: 'chronyc',
  };
}
function createAuthorityClock(opts = {}) {
  const nowFn = opts.now || (() => Date.now());
  const monoFn = opts.monotonic || (() => Number(process.hrtime.bigint() / 1000000n));
  const probeFn = opts.probe || (() => null); // () => {synchronized, offsetMs, probedAt} | null
  const maxDriftMs = opts.maxDriftMs ?? 2000;
  const maxProbeAgeMs = opts.maxProbeAgeMs ?? 10 * 60 * 1000;
  const maxJumpMs = opts.maxJumpMs ?? 5000;
  let anchor = null; // {wall, mono}
  function check() {
    const wall = nowFn(), mono = monoFn();
    const reasons = [];
    if (anchor) {
      const expected = anchor.wall + (mono - anchor.mono);
      if (Math.abs(wall - expected) > maxJumpMs) reasons.push('wall-clock-jump:' + (wall - expected) + 'ms');
    }
    anchor = { wall, mono };
    const p = probeFn();
    if (!p) reasons.push('ntp-probe-missing');
    else {
      if (p.synchronized !== true) reasons.push('ntp-not-synchronized');
      if (typeof p.probedAt !== 'number' || wall - p.probedAt > maxProbeAgeMs || p.probedAt - wall > maxDriftMs)
        reasons.push('ntp-probe-stale');
      if (typeof p.offsetMs === 'number' && Math.abs(p.offsetMs) > maxDriftMs)
        reasons.push('ntp-offset-too-large:' + p.offsetMs + 'ms');
      if (p.offsetMs == null && p.source === 'timedatectl' && opts.requireOffset === true)
        reasons.push('ntp-offset-unknown');
    }
    return { trusted: reasons.length === 0, now: wall, reasons,
             source: p ? (p.source || 'probe') : null,
             offsetMs: p && typeof p.offsetMs === 'number' ? p.offsetMs : null };
  }
  return { check, now: nowFn };
}

/* ---------------- authVerified 来源：loginshim 签发断言 ----------------
 * 只有真正验过凭据的一方能签发；ext 只验签。断言短时(≤120s)、
 * 单次(jti 防重放)、绑账号、aud 固定。客户端自报 authVerified
 * 布尔值、cookie/refresh/probe/api-key/admin 一律不算。
 */
const INTERACTIVE_METHODS = new Set(['password', 'passkey']);
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function signAuthAssertion(secret, claims) {
  if (!secret) throw new Error('auth assertion secret missing');
  const payload = {
    sub: String(claims.username || '').trim().toLowerCase(),
    subject: claims.subject || null,
    method: claims.method,
    actor: claims.actor || String(claims.username || '').trim().toLowerCase(),
    interactive: claims.interactive === true,
    aud: 'login-cancel', jti: claims.jti || crypto.randomUUID(),
    iat: claims.iat, exp: claims.exp,
  };
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(body).digest();
  return body + '.' + b64u(sig);
}
function verifyAuthAssertion(secret, token, { username, now, replayStore, subject } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  if (!secret) return fail('no-secret-configured');
  if (typeof token !== 'string' || !token.includes('.')) return fail('no-assertion');
  const [body, sig] = token.split('.');
  const expect = crypto.createHmac('sha256', secret).update(body).digest();
  let given; try { given = Buffer.from(sig, 'base64url'); } catch { return fail('bad-signature'); }
  if (given.length !== expect.length || !crypto.timingSafeEqual(given, expect)) return fail('bad-signature');
  let c; try { c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return fail('bad-payload'); }
  if (c.aud !== 'login-cancel') return fail('wrong-audience');
  if (c.sub !== String(username || '').trim().toLowerCase() || !c.sub) return fail('subject-mismatch');
  if (typeof c.iat !== 'number' || typeof c.exp !== 'number' || c.exp - c.iat > 120000 || c.exp <= c.iat)
    return fail('bad-validity-window');
  if (now < c.iat - 30000) return fail('not-yet-valid');
  if (now >= c.exp) return fail('expired');
  if (c.actor !== 'self' && c.actor !== c.sub) return fail('not-self');
  if (subject !== undefined && c.subject !== subject) return fail('subject-generation-mismatch');
  if (c.interactive !== true || !INTERACTIVE_METHODS.has(c.method)) return fail('not-interactive-login');
  if (!c.jti) return fail('no-jti');
  if (replayStore) {
    if (replayStore.has(c.jti)) return fail('replayed');
    if (typeof replayStore.set === 'function') replayStore.set(c.jti, c.exp);
    else replayStore.add(c.jti); // 接线层负责过期清理；进程内 Map/Set 均可
  }
  return { ok: true, claims: c };
}


/* 批 2 B2-7：夜班断言 -> 候选消费声明映射。jti 必须持久化原子单次
 * 消费（进程内 Map 不够）；subject 权威未定（G2）时拒绝，不降级。 */
function createFileReplayStore(file) {
  const fs = require('node:fs');
  const path = require('node:path');
  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch (e) {
      if (e.code === 'ENOENT') return {};
      throw e;
    }
  }
  return {
    has(jti) { return Object.hasOwn(load(), jti); },
    set(jti, exp) {
      const data = load();
      const now = Date.now();
      for (const k of Object.keys(data)) if (!(data[k] > now)) delete data[k];
      if (Object.hasOwn(data, jti)) throw new Error('jti-replayed');
      data[jti] = exp;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
  };
}
function createConsumeLogin({ secret, replayStore, now } = {}) {
  const nowFn = typeof now === 'function' ? now : () => Date.now();
  return async function consumeLogin(ticket, expected) {
    if (!secret || !replayStore || !expected ||
        typeof expected.subject !== 'string' || !expected.subject) {
      throw new Error('login verifier unavailable');
    }
    const v = verifyAuthAssertion(secret, ticket, {
      username: expected.username, now: nowFn(), replayStore, subject: expected.subject,
    });
    if (!v.ok) throw new Error('login not confirmed: ' + v.reason);
    const c = v.claims;
    return { ok: true, identityConfirmed: true, kind: 'interactive', delegated: false,
      username: c.sub, actor: c.sub, subject: c.subject, eventId: c.jti,
      verifiedAt: c.iat, expiresAt: c.exp };
  };
}

/* 登录自动取消接线：login-check 路由在回 gate 标记前调用。
 * 无有效断言/时钟不信任/到期界 → 不取消、只报原因，结果可查。 */
async function handleAuthenticatedLogin({ svc, clock, secret, replayStore, username, assertion, ip, audit }) {
  const u = String(username || '').trim().toLowerCase();
  const log = audit || (() => {});
  const base = { username: u, cancelled: false };
  const chk = clock.check();
  if (!chk.trusted) { log({ ev: 'login-cancel-held', username: u, why: 'clock-untrusted', reasons: chk.reasons });
    return { ...base, reason: 'clock-untrusted', clockTrust: chk }; }
  // 预检不消费 jti（replayStore 不传）；单次消费由 core 的 consumeLogin 完成，
  // 避免同一票据被预检与消费双重占用。
  const v = verifyAuthAssertion(secret, assertion, { username: u, now: chk.now });
  if (!v.ok) { log({ ev: 'login-cancel-skip', username: u, why: v.reason });
    return { ...base, reason: v.reason, clockTrust: chk }; }
  const st = svc.deletionStatus(u);
  if (st.ok === false) return { ...base, reason: 'status-unavailable', clockTrust: chk };
  if (!st.pending) return { ...base, reason: 'not-pending', clockTrust: chk };
  if (chk.now >= st.executeAfter) { // 到期界不任意恢复
    log({ ev: 'login-cancel-skip', username: u, why: 'cooling-expired' });
    return { ...base, reason: 'cooling-expired', executeAfter: st.executeAfter, clockTrust: chk };
  }
  const r = await svc.cancelDeletion({ username: u, ip: ip || '', loginReceipt: assertion }, {});
  const after = svc.deletionStatus(u);
  log({ ev: 'login-cancel', username: u, ok: !!r.ok, code: r.code || null, method: v.claims.method });
  return { username: u, cancelled: !!r.ok, code: r.code || null,
           status: after.status || null, pending: !!after.pending, clockTrust: chk,
           msg: r.ok ? '检测到本人登录，注销申请已自动取消，账号恢复正常使用。' : (r.msg || '') };
}

/* ---------------- dry 清单 + 批准绑定 ---------------- */
function hashUsername(u) { return crypto.createHash('sha256').update(String(u)).digest('hex').slice(0, 16); }
function buildDryList(due, now) {
  const items = [...due].sort((a, b) => a.username.localeCompare(b.username)).map((d) => ({
    usernameHash: hashUsername(d.username), executeAfter: d.executeAfter,
    overdueMs: Math.max(0, now - d.executeAfter),
  }));
  const listHash = crypto.createHash('sha256')
    .update(items.map((i) => i.usernameHash + '@' + i.executeAfter).join('\n')).digest('hex');
  return { generatedAt: now, count: items.length, items, listHash };
}
/* approval = {id, approver, approvedAt, expiresAt, scope:'account-delete-sweep',
 *             dryListHash, maxBatch, waivedGaps:[{id,reason,approver,expiresAt}],
 *             governance:{<19项id>:'purge'|'retain'|'anonymize'|'waived', ...}} */
function checkApproval(approval, { now, dryList }) {
  const blockers = [];
  if (!approval) return ['approval-missing'];
  if (!approval.id || !approval.approver) blockers.push('approval-unnamed');
  if (approval.scope !== 'account-delete-sweep') blockers.push('approval-scope-mismatch');
  if (typeof approval.approvedAt !== 'number' || typeof approval.expiresAt !== 'number' ||
      now < approval.approvedAt || now >= approval.expiresAt) blockers.push('approval-not-in-validity');
  if (approval.expiresAt - approval.approvedAt > 24 * 3600000) blockers.push('approval-window-too-long');
  if (!dryList || approval.dryListHash !== dryList.listHash) blockers.push('approval-drylist-mismatch');
  if (!Number.isInteger(approval.maxBatch) || approval.maxBatch < 1) blockers.push('approval-maxbatch-missing');
  else if (dryList && dryList.count > approval.maxBatch) blockers.push('due-exceeds-maxbatch');
  return blockers;
}

/* ---------------- armed 前置检查：一次列全 blocker ---------------- */
function armedPrechecks({ env, steps = {}, approval, clockCheck, dryList, storageAvailable, auditAvailable, lockHeld }) {
  const blockers = [];
  if (parseMode(env) !== 'armed-request') blockers.push('not-armed-request');
  if (!clockCheck || !clockCheck.trusted)
    blockers.push('clock-untrusted:' + ((clockCheck && clockCheck.reasons) || ['unknown']).join(','));
  const now = clockCheck ? clockCheck.now : Date.now();
  blockers.push(...checkApproval(approval, { now, dryList }));
  if (storageAvailable !== true) blockers.push('storage-unavailable');
  if (auditAvailable !== true) blockers.push('audit-unavailable');
  if (lockHeld !== true) blockers.push('sweep-lock-not-held');
  if (!socialArmed(env)) blockers.push('social-not-armed');
  const gov = (approval && approval.governance) || {};
  for (const item of GOVERNANCE_18) {
    if (!gov[item.id]) { blockers.push('governance-undecided:' + item.id); continue; }
    if (item.kind === 'purge') {
      const fn = steps[item.id];
      if (typeof fn !== 'function') { blockers.push('step-missing:' + item.id); continue; }
      if (typeof fn.available === 'function' && fn.available() !== true)
        blockers.push('step-unavailable:' + item.id);
      // 名实核对：步骤须自报语义且与治理表 target 一致，ban/reset 冒充删除直接拦
      if (!fn.semantics) blockers.push('step-semantics-undeclared:' + item.id);
      else if (fn.semantics !== item.semantics)
        blockers.push('step-semantics-mismatch:' + item.id + '=' + fn.semantics + '!=' + item.semantics);
      if (fn.idempotent !== true) blockers.push('step-not-idempotent:' + item.id);
    }
  }
  const waived = new Map(((approval && approval.waivedGaps) || []).map((w) => [w.id, w]));
  for (const gap of AUTHORITY_GAPS) {
    const w = waived.get(gap.id);
    if (!w) blockers.push('authority-gap-open:' + gap.id);
    else if (!w.reason || !w.approver || typeof w.expiresAt !== 'number' || now >= w.expiresAt)
      blockers.push('authority-gap-waiver-invalid:' + gap.id);
  }
  return { ok: blockers.length === 0, blockers };
}

/* ---------------- sweep + 到期结算 ----------------
 * svc 须提供 listDue()/deletionStatus()/executeOne(username,{steps,idempotencyKey})
 * 或退化用 executeDue({steps})（stranger 核心已有，后者无逐单复核，
 * 接线时应补 executeOne；本候选优先 executeOne 并在报告登记）。
 */
async function runSweep({ env, svc, steps, approval, clock, storageAvailable, auditAvailable, lockHeld, audit }) {
  const log = audit || (() => {});
  const mode = parseMode(env);
  const chk = clock.check();
  if (mode === 'off') { log({ ev: 'account-delete-sweep-held', code: 'NOT_ARMED' });
    return { mode, run: false, code: 'NOT_ARMED', clockTrust: chk }; }
  const due = svc.listDue();
  const dryList = buildDryList(due, chk.now);
  if (mode === 'dry') { // 只列到期，零处置步调用
    log({ ev: 'account-delete-sweep-dry', count: dryList.count, listHash: dryList.listHash });
    return { mode, run: false, code: 'DRY_RUN', dryList, clockTrust: chk };
  }
  const pre = armedPrechecks({ env, steps, approval, clockCheck: chk, dryList,
    storageAvailable, auditAvailable, lockHeld });
  if (!pre.ok) { log({ ev: 'account-delete-sweep-held', code: 'PRECHECK_FAILED', blockers: pre.blockers });
    return { mode, run: false, code: 'PRECHECK_FAILED', blockers: pre.blockers, dryList, clockTrust: chk }; }
  const results = [];
  for (const d of due.slice(0, approval.maxBatch)) {
    const recheck = clock.check(); // 中途时钟失信立即停，已结算的留痕
    if (!recheck.trusted) { log({ ev: 'account-delete-sweep-stop', why: 'clock-untrusted' });
      results.push({ usernameHash: hashUsername(d.username), ok: false, code: 'CLOCK_UNTRUSTED_STOP' }); break; }
    const st = svc.deletionStatus(d.username); // 与登录取消竞态：执行前复核
    // 到期判定认 core 单调纪元钟（listDue 已过滤）；墙钟只作可信门（B2-8）。
    if (!st.pending) {
      results.push({ usernameHash: hashUsername(d.username), ok: false, code: 'NO_LONGER_DUE', status: st.status || null });
      continue;
    }
    const idempotencyKey = hashUsername(d.username) + '@' + st.executeAfter;
    let out;
    if (typeof svc.executeOne === 'function')
      out = await svc.executeOne(d.username, { steps, idempotencyKey });
    else {
      const all = await svc.executeDue({ steps });
      out = all.find((r) => r.username === d.username) || { ok: false, code: 'NOT_EXECUTED' };
    }
    const after = svc.deletionStatus(d.username);
    results.push({ usernameHash: hashUsername(d.username), ok: !!out.ok,
      code: out.code || (out.ok ? 'EXECUTED' : 'INCOMPLETE'),
      status: after.status || null, steps: out.steps || null,
      idempotencyKey, approvalId: approval.id });
  }
  log({ ev: 'account-delete-sweep', approvalId: approval.id,
        results: results.map((r) => r.usernameHash + ':' + r.code).join(',') });
  return { mode, run: true, code: 'ARMED_SETTLED', dryList, results, clockTrust: chk };
}

/* 结果可查：给 deletion-status 接口的投影，不露内部字段 */
function statusProjection(svc, username, clockCheck) {
  const st = svc.deletionStatus(username);
  if (st.ok === false) return { ok: false, code: st.code, clockTrust: clockCheck || null };
  return { ok: true, pending: !!st.pending, status: st.status || (st.pending ? 'pending' : 'none'),
           requestedAt: st.requestedAt || null, executeAfter: st.executeAfter || null,
           authorityAt: st.authorityAt || null,
           authoritySource: st.authoritySource || 'server-clock',
           clockBootId: st.clockBootId || null, clockTrust: clockCheck || null };
}

module.exports = {
  GOVERNANCE_18, GOVERNANCE_19: GOVERNANCE_18, AUTHORITY_GAPS, parseMode, socialArmed,
  parseTimedatectl, parseChronycTracking, createAuthorityClock,
  signAuthAssertion, verifyAuthAssertion, createConsumeLogin, createFileReplayStore,
  handleAuthenticatedLogin,
  buildDryList, checkApproval, armedPrechecks, runSweep, statusProjection, hashUsername,
};
