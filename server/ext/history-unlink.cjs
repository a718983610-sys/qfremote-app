'use strict';
/**
 * G8 历史去关联 unlinkAccountHistory（批 4 入树：detach-retained 只认注入
 * 端口+明确 policy，口径未定版默认拒绝，未部署、不动 license 冻结字节）。
 *
 * 对应注销清单步 detach-retained（批 4 接线默认 unavailable）
 * 与 retain-orders / retain-audit 两标签：
 * 标签只有在本人关联真被解除后才有意义（审计 G8 原文）。
 *
 * 两种口径由调用方参数切换，范围决定留站长，本骨架不自行定版：
 *  - policy='retain-audit'（保守留痕）：标识换成同一主体墓碑
 *    `unlinked:<HMAC-SHA256(key, subject)>`，各仓可互相串联、注销事件可查，
 *    但查不到用户名/邮箱；对账字段（金额/套餐/渠道/订单号/台账引用）原样保留。
 *  - policy='full-detach'（彻底去关联）：标识置 null 或删除条目，各仓不可串联，
 *    注销日志条目删除、只留 operationId 回执计数；订单号/providerTxId 换哈希
 *    （防同号复兑的登记不丢，但须 orders-core/pay-ledger 改哈希查找，见 G8.md）。
 *
 * 安全语义：
 *  - subject+operationId+policy 三绑定：同 operationId 换主体/换口径直接拒绝；
 *    注销日志里有该账号条目时 subject/operationId 必须与之相符，否则拒绝。
 *  - 全部仓先加载校验、内存变换、读回验证通过才算完成；任一仓坏（解析/形状）
 *    fail-closed 且零写入。跨文件无原子性，靠 intent 回执 + 逐条幂等变换续跑。
 *  - 前置守门：许可权益未关闭（永久 Pro 生效 / proUntil 未到期）或仍有生效
 *    永久封禁时拒绝——那是 G3/G5 的活，去关联不得冒充关闭/解封。
 *  - 他人记录逐字保留（变换只认与本人标识全等的值；自由文本只替换本人
 *    用户名/邮箱子串）。
 *
 * 仓形状按候选分支实查字段模拟（见 G8.md §2），生产接线时逐仓换真实适配器，
 * 不得直接拿本文件扫生产目录。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const POLICIES = ['retain-audit', 'full-detach'];
// 标识字段名：值与本人用户名全等（大小写不敏感）时替换。
const ID_FIELDS = new Set([
  'username', 'user', 'target', 'account', 'inviter', 'invitee', 'owner',
  'beneficiary', 'from', 'to', 'actor', 'by', 'handledBy', 'confirmedBy',
  'createdBy', 'recUsername', 'issuedBy', 'revokedBy', 'liftedBy',
]);
const EMAIL_FIELDS = new Set(['email', 'contactEmail', 'contact']);

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function hmac(key, s) { return crypto.createHmac('sha256', key).update(String(s), 'utf8').digest('hex'); }
function sha(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'); }

function atomicWrite(file, body) {
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  const fd = fs.openSync(tmp, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// 仓定义：file + 形状校验。absent 视为该仓无数据（跳过），存在但坏 = fail-closed。
const STORES = [
  { id: 'orders', file: 'orders-pay.json', kind: 'json',
    shape: v => isObj(v) && isObj(v.orders) && isObj(v.orderNos) },
  { id: 'payLedger', file: 'pay-ledger.json', kind: 'json',
    shape: v => isObj(v) && Array.isArray(v.records) },
  { id: 'payVerifyQueue', file: 'pay-verify-queue.json', kind: 'json',
    shape: v => isObj(v) && isObj(v.tasks) },
  { id: 'license', file: 'license-state.json', kind: 'json',
    shape: v => isObj(v) && isObj(v.accounts) && isObj(v.keys) },
  { id: 'bansLog', file: 'bans.jsonl', kind: 'jsonl' },
  { id: 'instantReview', file: 'instant-review.jsonl', kind: 'jsonl' },
  { id: 'appeals', file: 'appeals.json', kind: 'json',
    shape: v => isObj(v) && Array.isArray(v.appeals) },
  { id: 'points', file: 'points.json', kind: 'json',
    shape: v => isObj(v) && isObj(v.users) },
  { id: 'growth', file: 'growth-ledger.json', kind: 'json',
    shape: v => isObj(v) && isObj(v.codes) && isObj(v.relations) },
  { id: 'events', file: 'events.json', kind: 'json',
    shape: v => isObj(v) && Array.isArray(v.items) },
  { id: 'journal', file: 'account-selfservice.json', kind: 'json',
    shape: v => isObj(v) && isObj(v.deletions) },
];

function createHistoryUnlink({ dataDir, hashKey, now } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  // 墓碑必须是带密钥的 HMAC：用户名空间小，裸 sha256(username) 可字典反查。
  // 密钥由站长侧落位（0600 注入、不进仓库），本骨架只接受注入。
  if (!hashKey || String(hashKey).length < 16) throw new Error('hashKey required (>=16 chars, injected, never committed)');
  const clock = typeof now === 'function' ? now : Date.now;
  const receiptFile = path.join(dataDir, 'history-unlink-receipts.json');

  function loadStore(def) {
    const file = path.join(dataDir, def.file);
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e.code === 'ENOENT') return { def, absent: true };
      return { def, error: 'READ_' + (e.code || 'IO') };
    }
    if (def.kind === 'jsonl') {
      const rows = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try { const r = JSON.parse(line); if (!isObj(r)) return { def, error: 'SHAPE' }; rows.push(r); }
        catch (_) { return { def, error: 'PARSE' }; }
      }
      return { def, value: rows };
    }
    let v;
    try { v = JSON.parse(raw); } catch (_) { return { def, error: 'PARSE' }; }
    if (!def.shape(v)) return { def, error: 'SHAPE' };
    return { def, value: v };
  }

  function loadReceipts() {
    let raw;
    try { raw = fs.readFileSync(receiptFile, 'utf8'); }
    catch (e) { return e.code === 'ENOENT' ? { receipts: {} } : null; }
    try {
      const v = JSON.parse(raw);
      return isObj(v) && isObj(v.receipts) ? v : null;
    } catch (_) { return null; }
  }
  function saveReceipts(v) { atomicWrite(receiptFile, JSON.stringify(v, null, 1)); }

  /**
   * unlinkAccountHistory({ subject, operationId, username, email?, policy,
   *                        binding? })
   * username/email 是该注册代次在各历史仓里的现行标识（各仓只有 username，
   * 无 subject 字段——见 G8.md §2），由围栏步（G2）确认后传入；本函数用
   * 注销日志条目核对 subject+operationId 绑定。日志无条目时须 binding=
   * 'preverified'（围栏适配器已核对），否则 fail-closed。
   */
  function unlinkAccountHistory(input) {
    const inp = input || {};
    const subject = typeof inp.subject === 'string' ? inp.subject.trim() : '';
    const operationId = typeof inp.operationId === 'string' ? inp.operationId.trim() : '';
    const username = typeof inp.username === 'string' ? inp.username.trim().toLowerCase() : '';
    const email = typeof inp.email === 'string' ? inp.email.trim().toLowerCase() : '';
    const policy = inp.policy;
    if (!subject || subject.length > 256) return { ok: false, code: 'VALIDATION', detail: 'subject' };
    if (!operationId || operationId.length > 256) return { ok: false, code: 'VALIDATION', detail: 'operationId' };
    if (!username) return { ok: false, code: 'VALIDATION', detail: 'username' };
    if (!POLICIES.includes(policy)) return { ok: false, code: 'VALIDATION', detail: 'policy' };
    const retain = policy === 'retain-audit';
    const tomb = 'unlinked:' + hmac(hashKey, 'subject:' + subject).slice(0, 32);
    const subjectHash = hmac(hashKey, 'subject:' + subject).slice(0, 32);
    const userHashKey = 'u:' + hmac(hashKey, 'username:' + username).slice(0, 32);
    const ident = retain ? tomb : null; // 标识字段替换值

    // ---- 回执绑定（幂等 + 防串号）----
    const receiptsBox = loadReceipts();
    if (!receiptsBox) return { ok: false, code: 'RECEIPT_STORE_UNAVAILABLE', noEffect: true };
    const prior = receiptsBox.receipts[operationId];
    if (prior) {
      if (prior.subjectHash !== subjectHash || prior.policy !== policy) {
        return { ok: false, code: 'OPERATION_BINDING_CONFLICT', noEffect: true };
      }
      if (prior.state === 'done') {
        return { ok: true, duplicated: true, policy, counts: prior.counts, at: prior.at };
      }
      // state=started：上次崩在中途，逐条变换幂等，续跑即可。
    }

    // ---- 全部仓加载校验（任一坏仓零写入）----
    const loaded = STORES.map(loadStore);
    const bad = loaded.find(s => s.error);
    if (bad) return { ok: false, code: 'STORE_UNAVAILABLE', store: bad.def.id, detail: bad.error, noEffect: true };
    const byId = {};
    for (const s of loaded) byId[s.def.id] = s.absent ? null : s.value;

    // ---- subject+operationId 与注销日志绑定核对 ----
    const journal = byId.journal;
    const jrec = journal && Object.hasOwn(journal.deletions, username)
      ? journal.deletions[username] : null;
    if (jrec) {
      if (jrec.subject !== subject || jrec.operationId !== operationId) {
        return { ok: false, code: 'SUBJECT_BINDING_MISMATCH', noEffect: true };
      }
    } else if (!prior && inp.binding !== 'preverified') {
      return { ok: false, code: 'JOURNAL_BINDING_REQUIRED', noEffect: true };
    }

    // ---- 前置守门：权益/封禁未关闭不许去关联冒充 ----
    const lic = byId.license;
    if (lic) {
      const acct = lic.accounts[username];
      if (acct) {
        const permActive = acct.permanentPro && acct.permanentPro.status === 'active';
        const proActive = typeof acct.proUntil === 'number' && acct.proUntil > clock();
        if (permActive || proActive) return { ok: false, code: 'ENTITLEMENT_NOT_CLOSED', noEffect: true };
      }
      const activePermBan = Array.isArray(lic.bans) && lic.bans.some(b =>
        isObj(b) && b.permanent && !b.liftedAt &&
        typeof b.target === 'string' && b.target.toLowerCase() === username);
      if (activePermBan) return { ok: false, code: 'BAN_NOT_CLEARED', noEffect: true };
    }

    // ---- 对账基线（变换后读回核对）----
    const baseline = {
      orderCount: byId.orders ? Object.keys(byId.orders.orders).length : 0,
      orderAmountCents: byId.orders
        ? Object.values(byId.orders.orders).reduce((s, o) => s + (o.amountCents || 0), 0) : 0,
      orderNoCount: byId.orders ? Object.keys(byId.orders.orderNos).length : 0,
      ledgerCount: byId.payLedger ? byId.payLedger.records.length : 0,
      ledgerAmountCents: byId.payLedger
        ? byId.payLedger.records.reduce((s, r) => s + (r.amountCents || 0), 0) : 0,
    };

    const counts = {};
    const bump = (store, n = 1) => { counts[store] = (counts[store] || 0) + n; };
    const eqUser = v => typeof v === 'string' && v.toLowerCase() === username;
    const eqEmail = v => !!email && typeof v === 'string' && v.toLowerCase() === email;
    // 自由文本：只替换本人用户名/邮箱子串（大小写不敏感），他人文本不动。
    function scrubText(s) {
      let out = s;
      for (const needle of [username, email]) {
        if (!needle) continue;
        const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        out = out.replace(re, retain ? '[unlinked]' : '[removed]');
      }
      return out;
    }
    // 通用递归：标识/邮箱字段全等替换；其余字符串只做子串 scrub。
    // 返回是否改动。map 键的改名由各仓专用逻辑处理，不在这里猜。
    function scrubValue(v) {
      let changed = false;
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          if (eqUser(v[i])) { v[i] = ident; changed = true; }
          else if (isObj(v[i]) || Array.isArray(v[i])) changed = scrubValue(v[i]) || changed;
          else if (typeof v[i] === 'string') { const s = scrubText(v[i]); if (s !== v[i]) { v[i] = s; changed = true; } }
        }
        return changed;
      }
      if (!isObj(v)) return false;
      for (const [k, val] of Object.entries(v)) {
        if (ID_FIELDS.has(k) && eqUser(val)) { v[k] = ident; changed = true; }
        else if (EMAIL_FIELDS.has(k) && (eqEmail(val) || eqUser(val))) {
          v[k] = retain ? 'unlinked-mail:' + hmac(hashKey, 'email:' + String(val).toLowerCase()).slice(0, 32) : null;
          changed = true;
        } else if (isObj(val) || Array.isArray(val)) changed = scrubValue(val) || changed;
        else if (typeof val === 'string' && k !== 'id') {
          const s = scrubText(val); if (s !== val) { v[k] = s; changed = true; }
        }
      }
      return changed;
    }
    // map 键改名：retain 换墓碑键，full 删条目（keepFull=true 时 full 换 null 键不适用，改由调用方处置）。
    function rekey(map, fromKey, toKey) {
      if (!isObj(map) || !Object.hasOwn(map, fromKey)) return false;
      if (toKey === null) { delete map[fromKey]; return true; }
      if (Object.hasOwn(map, toKey)) return false; // 已变换过（续跑）或冲突：不覆盖
      map[toKey] = map[fromKey]; delete map[fromKey]; return true;
    }

    const dirty = new Set();
    const mark = id => dirty.add(id);

    // ---- 订单 orders-pay.json ----
    if (byId.orders) {
      const st = byId.orders;
      for (const o of Object.values(st.orders)) {
        if (!eqUser(o.username)) continue;
        o.username = ident;
        if (!retain) {
          // 彻底口径：订单号/providerTxId 换哈希，截图引用断开（文件删除另行清单）。
          if (o.orderNo) o.orderNo = 'sha256:' + sha(o.orderNo);
          if (o.providerTxId) o.providerTxId = 'sha256:' + sha(o.providerTxId);
          if (o.shotFile) { o.shotFile = null; o.shotExpired = true; }
          if (o.review1) scrubValue(o.review1);
          if (o.review2) scrubValue(o.review2);
          if (o.dispute) scrubValue(o.dispute);
        } else {
          if (o.review1) scrubValue(o.review1);
          if (o.review2) scrubValue(o.review2);
          if (o.dispute) scrubValue(o.dispute);
        }
        bump('orders'); mark('orders');
      }
      // 订单号登记：一号一钥防复兑，登记本身永不删除。
      for (const [no, reg] of Object.entries(st.orderNos)) {
        if (!isObj(reg) || !eqUser(reg.username)) continue;
        reg.username = ident;
        if (!retain) { st.orderNos['sha256:' + sha(no)] = reg; delete st.orderNos[no]; }
        bump('orderNos'); mark('orders');
      }
      // fakeDaily 判假计数：执法面。retain 换 username-HMAC 键（同名重注册
      // 仍可查当日冻结，须 orders-core 改哈希查找）；full 删除（冻结随注销失效）。
      if (isObj(st.fakeDaily) && rekey(st.fakeDaily, username, retain ? userHashKey : null)) {
        bump('fakeDaily'); mark('orders');
      }
    }

    // ---- 收款台账 pay-ledger.json（无 username，靠 orderId 串联）----
    if (byId.payLedger && !retain) {
      const myOrderIds = new Set(byId.orders
        ? Object.values(byId.orders.orders).filter(o => o.username === null).map(o => o.id) : []);
      for (const r of byId.payLedger.records) {
        if (!myOrderIds.has(r.orderId)) continue;
        if (r.providerTxId) r.providerTxId = 'sha256:' + sha(r.providerTxId);
        bump('payLedger'); mark('payLedger');
      }
      // imports[] 是账单文件级记录（fileName/fileSha256/importedBy），无本人标识，不动。
    }
    // pay-verify-queue 任务只有 orderId/proofRef：retain 不动；
    // full 断 proofRef（截图引用），任务状态/金额保留对账。
    if (byId.payVerifyQueue && !retain && byId.orders) {
      const myOrderIds = new Set(Object.values(byId.orders.orders)
        .filter(o => o.username === null).map(o => o.id));
      for (const t of Object.values(byId.payVerifyQueue.tasks)) {
        if (myOrderIds.has(t.orderId) && t.proofRef) { t.proofRef = null; bump('payVerifyQueue'); mark('payVerifyQueue'); }
      }
    }

    // ---- 许可历史 license state（冻结模块，生产须经 G3 独立变更接入）----
    if (lic) {
      if (rekey(lic.accounts, username, retain ? tomb : null)) {
        const acct = retain ? lic.accounts[tomb] : null;
        if (acct) { acct.username = tomb; if (acct.contactEmail) acct.contactEmail =
          'unlinked-mail:' + hmac(hashKey, 'email:' + String(acct.contactEmail).toLowerCase()).slice(0, 32); }
        bump('licenseAccounts'); mark('license');
      }
      for (const k of Object.values(lic.keys)) {
        if (eqUser(k.username)) { k.username = ident; bump('licenseKeys'); mark('license'); }
      }
      if (isObj(lic.grantsByOrder)) {
        for (const g of Object.values(lic.grantsByOrder)) {
          if (isObj(g) && eqUser(g.username)) { g.username = ident; bump('grantsByOrder'); mark('license'); }
        }
      }
      for (const arrName of ['bans', 'deviceReviews', 'transfers', 'shadowEvents', 'audit']) {
        if (!Array.isArray(lic[arrName])) continue;
        for (const row of lic[arrName]) {
          if (isObj(row) && scrubValue(row)) { bump('license_' + arrName); mark('license'); }
        }
      }
      // deviceAccounts/regLedger/bindAbuse 属注册台账与执法面（G4/G5），不在 G8 动。
    }

    // ---- 追加日志 bans.jsonl / instant-review.jsonl ----
    for (const id of ['bansLog', 'instantReview']) {
      if (!byId[id]) continue;
      for (const row of byId[id]) {
        if (scrubValue(row)) { bump(id); mark(id); }
      }
    }

    // ---- 申诉 appeals.json ----
    if (byId.appeals) {
      for (const a of byId.appeals.appeals) {
        if (!eqUser(a.username)) continue;
        a.username = ident;
        if (a.email) a.email = retain
          ? 'unlinked-mail:' + hmac(hashKey, 'email:' + String(a.email).toLowerCase()).slice(0, 32) : null;
        if (!retain) { a.desc = null; a.oldDeviceCode = null; a.newDeviceCodeHash = null; }
        else if (typeof a.desc === 'string') a.desc = scrubText(a.desc);
        bump('appeals'); mark('appeals');
      }
    }

    // ---- 积分 points.json（余额清零归 G3 前置，这里只断标识）----
    if (byId.points) {
      if (rekey(byId.points.users, username, retain ? tomb : null)) { bump('pointsUsers'); mark('points'); }
      if (isObj(byId.points.devices) && Object.hasOwn(byId.points.devices, username)) {
        delete byId.points.devices[username]; bump('pointsDevices'); mark('points');
      }
      // deviceDays 是共享设备桶（设备哈希键、跨账号），不动他人计数。
    }

    // ---- 邀请 growth-ledger.json ----
    if (byId.growth) {
      const g = byId.growth;
      for (const rel of Object.values(g.relations)) {
        let hit = false;
        if (eqUser(rel.inviter)) { rel.inviter = ident; hit = true; }
        if (eqUser(rel.invitee)) { rel.invitee = ident; hit = true; }
        if (hit) { bump('growthRelations'); mark('growth'); }
      }
      for (const c of Object.values(g.codes)) {
        let hit = false;
        // 注销后邀请码必须停用：否则新用户绑旧码，奖励落到墓碑/空标识上。
        if (eqUser(c.owner)) { c.owner = ident; c.disabled = true; hit = true; }
        if (eqUser(c.beneficiary)) { c.beneficiary = ident; c.disabled = true; hit = true; }
        if (hit) { bump('growthCodes'); mark('growth'); }
      }
      for (const mapName of ['codeByOwner', 'relationByInvitee', 'effectiveCount',
        'claims', 'badges', 'penalties']) {
        if (isObj(g[mapName]) && rekey(g[mapName], username, retain ? tomb : null)) {
          bump('growth_' + mapName); mark('growth');
        }
      }
      if (isObj(g.cases)) {
        for (const c of Object.values(g.cases)) {
          if (isObj(c) && eqUser(c.username)) {
            c.username = ident; if (!retain) c.body = null; else if (isObj(c.body)) scrubValue(c.body);
            bump('growthCases'); mark('growth');
          }
        }
      }
      if (Array.isArray(g.pendingRewards)) {
        for (const p of g.pendingRewards) {
          if (isObj(p) && eqUser(p.username)) { p.username = ident; bump('growthPendingRewards'); mark('growth'); }
        }
      }
      if (Array.isArray(g.audit)) {
        for (const row of g.audit) if (isObj(row) && scrubValue(row)) { bump('growthAudit'); mark('growth'); }
      }
    }

    // ---- 审核事件 events.json（refId 可能是 final-review:<username>）----
    if (byId.events) {
      for (const ev of byId.events.items) {
        let hit = false;
        if (typeof ev.refId === 'string' && ev.refId.toLowerCase().endsWith(':' + username)) {
          ev.refId = ev.refId.slice(0, ev.refId.length - username.length) + (retain ? tomb : 'removed');
          hit = true;
        }
        if (isObj(ev.summary) && scrubValue(ev.summary)) hit = true;
        if (hit) { bump('events'); mark('events'); }
      }
    }

    // ---- 注销日志本身 account-selfservice.json ----
    if (journal && jrec) {
      if (retain) {
        // 留痕+标识哈希：条目换墓碑键，subject 换哈希，注销事件仍可按
        // operationId/墓碑查；checksum 绑定原 username 键，生产接线须由
        // journal 模块重算（本骨架夹具无 checksum 校验，删字段明示）。
        const rec = journal.deletions[username];
        rec.subject = subjectHash;
        delete rec.checksum;
        journal.deletions[tomb] = rec;
        delete journal.deletions[username];
      } else {
        delete journal.deletions[username];
      }
      bump('journal'); mark('journal');
    }

    // ---- intent 回执先落（崩溃续跑依据），再写各仓 ----
    const at = clock();
    receiptsBox.receipts[operationId] = {
      subjectHash, policy, state: 'started', at, counts: {},
    };
    try { saveReceipts(receiptsBox); }
    catch (e) { return { ok: false, code: 'RECEIPT_IO', noEffect: true }; }

    try {
      for (const s of loaded) {
        if (s.absent || !dirty.has(s.def.id)) continue;
        const file = path.join(dataDir, s.def.file);
        const body = s.def.kind === 'jsonl'
          ? s.value.map(r => JSON.stringify(r)).join('\n') + (s.value.length ? '\n' : '')
          : JSON.stringify(s.value, null, 1);
        atomicWrite(file, body);
      }
    } catch (e) {
      // 部分仓已写：回执保持 started，同 operationId 重跑续完（变换幂等）。
      return { ok: false, code: 'STORE_IO', detail: String(e && e.message || e), resumable: true };
    }

    // ---- 读回验证：标识已断、对账字段保留、他人不动由调用方夹具另验 ----
    const verify = verifyUnlinked({ username, email, baseline });
    if (!verify.ok) return { ok: false, code: 'VERIFY_FAILED', detail: verify.detail, resumable: true };

    receiptsBox.receipts[operationId] = {
      subjectHash, policy, state: 'done', at, counts,
      ...(retain ? { tombstone: tomb } : {}),
    };
    try { saveReceipts(receiptsBox); }
    catch (e) { return { ok: false, code: 'RECEIPT_IO', resumable: true }; }

    return { ok: true, duplicated: false, policy, counts, at, ...(retain ? { tombstone: tomb } : {}) };
  }

  // 读回：全部仓序列化后不得再出现本人用户名/邮箱（子串、大小写不敏感）；
  // 订单/台账对账基线不变。回执文件不在扫描内（只含哈希与计数）。
  function verifyUnlinked({ username, email, baseline }) {
    for (const def of STORES) {
      const s = loadStore(def);
      if (s.error) return { ok: false, detail: def.id + ':' + s.error };
      if (s.absent) continue;
      const text = JSON.stringify(s.value).toLowerCase();
      if (text.includes(username)) return { ok: false, detail: def.id + ':username-remains' };
      if (email && text.includes(email)) return { ok: false, detail: def.id + ':email-remains' };
    }
    if (baseline) {
      const orders = loadStore(STORES[0]);
      const ledger = loadStore(STORES[1]);
      const oc = orders.absent ? 0 : Object.keys(orders.value.orders).length;
      const oa = orders.absent ? 0
        : Object.values(orders.value.orders).reduce((s, o) => s + (o.amountCents || 0), 0);
      const onc = orders.absent ? 0 : Object.keys(orders.value.orderNos).length;
      const lc = ledger.absent ? 0 : ledger.value.records.length;
      const la = ledger.absent ? 0
        : ledger.value.records.reduce((s, r) => s + (r.amountCents || 0), 0);
      if (oc !== baseline.orderCount || oa !== baseline.orderAmountCents ||
          onc !== baseline.orderNoCount || lc !== baseline.ledgerCount ||
          la !== baseline.ledgerAmountCents) {
        return { ok: false, detail: 'reconciliation-baseline-changed' };
      }
    }
    return { ok: true };
  }

  return { unlinkAccountHistory, verifyUnlinked, POLICIES };
}

module.exports = { createHistoryUnlink, POLICIES };
