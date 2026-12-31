'use strict';
/**
 * QFRemote 反馈中继注入候选 round5 修正版（隔离件，未部署、未开公开表单）
 * round5 修正：reconcile 对声明 providerIdOptional 的 transport（如 8451，
 * 成功只回 {ok,id,state} 不回 providerId）豁免 accepted-without-provider-id
 * 假 discrepancy；其余 transport 仍严格要求 providerId。台账 relay-accepted
 * 增记 transport/relayState/duplicate 供对账判定（不记正文/地址/密钥）。
 * ============================================================
 * 目标链路（同号贯穿，失败显式）：
 *   submit 回编号 -> 落盘(feedback.jsonl) -> 中继引用同号(reference=id)
 *   -> 台账事件(feedback-ledger.jsonl) -> 同号查询(仅本人) -> 自动对账
 *
 * 注入点（本模块不直连任何生产服务、不读任何密钥值）：
 *   transport : { name, send(message) -> {ok, reference, providerId?, code?} }
 *               生产二选一注入：createHttpRelayTransport（论坛进程 -> 本机
 *               qfr-feedback-relay 127.0.0.1:8451）或 createResendTransport
 *               （中继进程内直连 Resend，密钥由 apiKeyProvider 注入函数提供，
 *               本模块不保存、不打印密钥）。
 *               测试注入 createFakeTransport，绝不发真邮件。
 *   probe     : 可选 { name, check({reference, providerId}) ->
 *               {found, reference, status?} }。默认不用（见对账口径）。
 *   resolveOwner(req) -> ownerId|null：HTTP 层由接线方从会话注入，
 *               绝不信任请求体里的 ownerId。
 *
 * 对账口径（二选一，本候选定版）：
 *   默认 A 服务端记录对账：以落盘 + 台账为准，核「已受理必有 providerId
 *   且 reference 同号、失败/待发逐条列出」。它证明「中继/Resend 已受理」，
 *   不证明「已进收件箱」，报告与状态文案不得越级宣称送达。
 *   可选 B 注入式 probe：接线方注入外部核查（如 Resend 投递状态查询/
 *   webhook 落库后查、或邮箱搜索），probeEnabled=true 时 reconcile 才调用；
 *   probe 查不到只记 discrepancy，不改状态、不假报。无需 Gmail 应用密码。
 *
 * 开关（全部默认关，fail-closed）：
 *   publicFormEnabled=false：submit 直接回 FEEDBACK_FORM_CLOSED，
 *                            不落盘、不中继。
 *   relayEnabled=false     ：可落盘回编号，relayStatus='relay-disabled'
 *                            明示未转发，之后 retryRelay 可补发同号。
 *   probeEnabled=false     ：reconcile 只做服务端记录对账。
 *
 * 同号查询仅本人可见：
 *   登录用户以 ownerId 认领；匿名提交回一次性 claimToken（落盘只存
 *   sha256 哈希），查询须带 ownerId 或 claimToken。非本人/无凭据/
 *   编号不存在一律回 NOT_FOUND，不区分，避免枚举探测。
 *   管理员查询走 lookupForAdmin({isAdmin:true}) 显式通道。
 *
 * 幂等：同一 ownerId + clientRequestId 重复提交回同一编号，
 * 不重复落盘、不重复中继。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_CONTENT = 2000;
const MAX_CONTACT = 200;
const MAX_META = 80;

function clean(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function timingSafeEq(a, b) {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function createFeedbackRelay(opts) {
  opts = opts || {};
  const dataDir = opts.dataDir;
  if (!dataDir) throw new Error('dataDir required');
  const transport = opts.transport || null;
  const probe = opts.probe || null;
  const cfg = Object.assign({
    publicFormEnabled: false,
    relayEnabled: false,
    probeEnabled: false,
    relayTimeoutMs: 10000,
    rateWindowMs: 10 * 60 * 1000,
    rateMaxPerWindow: 5,
  }, opts.config || {});
  const now = opts.now || (() => new Date());
  const idGen = opts.idGen || (() => crypto.randomUUID());

  fs.mkdirSync(dataDir, { recursive: true });
  const storeFile = path.join(dataDir, 'feedback.jsonl');
  const ledgerFile = path.join(dataDir, 'feedback-ledger.jsonl');

  function readJsonl(file) {
    try {
      return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
        .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
        .filter(Boolean);
    } catch (e) { return []; }
  }
  const loadItems = () => readJsonl(storeFile);
  const loadLedger = () => readJsonl(ledgerFile);
  function appendLedger(ev) {
    fs.appendFileSync(ledgerFile, JSON.stringify(Object.assign({ at: now().toISOString() }, ev)) + '\n');
  }
  function findItem(id) { return loadItems().find(it => it.id === id) || null; }

  // 状态由台账推导，落盘原件永不改写（append-only，可审计）。
  function statusOf(id) {
    const evs = loadLedger().filter(e => e.reference === id);
    let relayStatus = 'pending';
    let providerId = null;
    let attempts = 0;
    let reconciled = false;
    let acceptedTransport = null;
    let relayState = null;
    for (const e of evs) {
      if (e.type === 'relay-attempt') attempts++;
      else if (e.type === 'relay-accepted') { relayStatus = 'relayed-same-id'; providerId = e.providerId || null; acceptedTransport = e.transport || null; relayState = e.relayState || null; }
      else if (e.type === 'relay-failed') relayStatus = 'relay-failed';
      else if (e.type === 'relay-disabled') relayStatus = 'relay-disabled';
      else if (e.type === 'relay-id-mismatch') relayStatus = 'relay-id-mismatch';
      else if (e.type === 'reconciled') reconciled = true;
    }
    return { relayStatus, providerId, attempts, reconciled, acceptedTransport, relayState, events: evs };
  }

  const hits = new Map();
  function rateLimited(key) {
    if (!key || cfg.rateMaxPerWindow <= 0) return false;
    const t = now().getTime();
    const arr = (hits.get(key) || []).filter(x => t - x < cfg.rateWindowMs);
    if (arr.length >= cfg.rateMaxPerWindow) { hits.set(key, arr); return true; }
    arr.push(t); hits.set(key, arr);
    return false;
  }

  async function relayOnce(item) {
    if (!cfg.relayEnabled || !transport || typeof transport.send !== 'function') {
      appendLedger({ type: 'relay-disabled', reference: item.id,
                     reason: !cfg.relayEnabled ? 'switch-off' : 'transport-not-configured' });
      return 'relay-disabled';
    }
    const attemptId = idGen();
    appendLedger({ type: 'relay-attempt', reference: item.id, attemptId,
                   transport: transport.name || 'unnamed' });
    const message = {
      reference: item.id,           // 中继引用与编号同号，永不另造
      feedbackId: item.id,
      content: item.content,
      contact: item.contact,
      platform: item.platform, source: item.source, appVersion: item.appVersion,
      submittedAt: item.at,
    };
    let timer = null;
    try {
      const r = await Promise.race([
        Promise.resolve().then(() => transport.send(message)),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('relay-timeout')), cfg.relayTimeoutMs); }),
      ]);
      if (r && r.ok && r.reference === item.id) {
        appendLedger({ type: 'relay-accepted', reference: item.id, attemptId,
                       providerId: r.providerId || null, transport: transport.name || 'unnamed',
                       relayState: clean(r.relayState, 40) || null, duplicate: !!r.duplicate });
        return 'relayed-same-id';
      }
      if (r && r.ok) {
        appendLedger({ type: 'relay-id-mismatch', reference: item.id, attemptId,
                       returnedReference: String(r.reference || '') });
        return 'relay-id-mismatch';
      }
      appendLedger({ type: 'relay-failed', reference: item.id, attemptId,
                     code: clean(r && r.code, 60) || 'transport-rejected' });
      return 'relay-failed';
    } catch (e) {
      // 只记错误类别，不记可能含凭据/正文的原始 message。
      appendLedger({ type: 'relay-failed', reference: item.id, attemptId,
                     code: e && e.message === 'relay-timeout' ? 'relay-timeout' : 'transport-error' });
      return 'relay-failed';
    } finally { if (timer) clearTimeout(timer); }
  }

  /**
   * submit(input, ctx) ctx={ownerId（会话注入）, rateKey}
   * 成功（已落盘）回 {ok:true,id,feedbackId,reference,relayStatus,claimToken?}
   * relay 失败仍 ok:true（反馈已收到），但 relayStatus 明示、文案不宣称送达。
   * 落盘失败回 ok:false 且不发编号，避免幽灵编号。
   */
  async function submit(input, ctx) {
    ctx = ctx || {};
    if (!cfg.publicFormEnabled) {
      return { ok: false, code: 'FEEDBACK_FORM_CLOSED', msg: '反馈通道暂未开放。' };
    }
    const content = clean(input && input.content, MAX_CONTENT);
    if (!content) return { ok: false, code: 'VALIDATION', msg: '请先填写反馈内容后再提交。' };
    const ownerId = ctx.ownerId ? String(ctx.ownerId) : null;
    const clientRequestId = clean(input && input.clientRequestId, MAX_META) || null;

    if (ownerId && clientRequestId) {
      const dup = loadItems().find(it => it.ownerId === ownerId && it.clientRequestId === clientRequestId);
      if (dup) {
        const st = statusOf(dup.id);
        return { ok: true, id: dup.id, feedbackId: dup.id, reference: dup.id,
                 relayStatus: st.relayStatus, duplicate: true,
                 msg: '反馈已收到，编号 ' + dup.id };
      }
    }
    if (rateLimited(ctx.rateKey || ownerId)) {
      return { ok: false, code: 'RATE_LIMITED', msg: '提交过于频繁，请稍后再试。' };
    }

    const id = idGen();
    const claimToken = ownerId ? null : crypto.randomBytes(24).toString('base64url');
    const item = {
      id, reference: id,
      ownerId,
      claimTokenHash: claimToken ? sha256(claimToken) : null,
      clientRequestId,
      content,
      contact: clean(input && input.contact, MAX_CONTACT),
      platform: clean(input && input.platform, MAX_META),
      source: clean(input && input.source, MAX_META),
      appVersion: clean(input && input.appVersion, MAX_META),
      at: now().toISOString(),
    };
    try {
      fs.appendFileSync(storeFile, JSON.stringify(item) + '\n');
    } catch (e) {
      return { ok: false, code: 'STORE_FAILED', msg: '服务器暂时出现问题，请稍后再试。' };
    }
    appendLedger({ type: 'submitted', reference: id, ownerId: ownerId || null });
    const relayStatus = await relayOnce(item);
    const msg = relayStatus === 'relayed-same-id'
      ? '反馈已收到，编号 ' + id
      : '反馈已收到，编号 ' + id + '（转发状态：' + relayStatus + '，已记录待处理）';
    const out = { ok: true, id, feedbackId: id, reference: id, relayStatus, msg };
    if (claimToken) out.claimToken = claimToken;
    return out;
  }

  function publicView(item) {
    const st = statusOf(item.id);
    return {
      ok: true, id: item.id, feedbackId: item.id, reference: item.id,
      content: item.content, contact: item.contact,
      platform: item.platform, source: item.source, appVersion: item.appVersion,
      submittedAt: item.at,
      relayStatus: st.relayStatus, relayState: st.relayState, attempts: st.attempts, reconciled: st.reconciled,
      timeline: st.events.map(e => ({ type: e.type, at: e.at })),
    };
  }

  /** 同号查询：仅本人（ownerId 匹配或 claimToken 匹配），其余一律 NOT_FOUND。 */
  function lookup(id, auth) {
    auth = auth || {};
    const item = findItem(String(id || ''));
    if (!item) return { ok: false, code: 'NOT_FOUND', msg: '未找到该编号的反馈。' };
    const byOwner = !!(item.ownerId && auth.ownerId && String(auth.ownerId) === item.ownerId);
    const byClaim = !!(item.claimTokenHash && auth.claimToken &&
                       timingSafeEq(sha256(auth.claimToken), item.claimTokenHash));
    if (!byOwner && !byClaim) return { ok: false, code: 'NOT_FOUND', msg: '未找到该编号的反馈。' };
    return publicView(item);
  }

  function lookupForAdmin(id, auth) {
    if (!auth || auth.isAdmin !== true) return { ok: false, code: 'NOT_FOUND', msg: '未找到该编号的反馈。' };
    const item = findItem(String(id || ''));
    if (!item) return { ok: false, code: 'NOT_FOUND', msg: '未找到该编号的反馈。' };
    const v = publicView(item);
    v.ownerId = item.ownerId;
    v.providerId = statusOf(item.id).providerId;
    return v;
  }

  /** 补发：仅 relay-failed / relay-disabled / pending 可补，编号不变。
   *  relay-id-mismatch 可能已发出，须管理员 force，避免重复邮件。 */
  async function retryRelay(id, auth) {
    auth = auth || {};
    const item = findItem(String(id || ''));
    if (!item) return { ok: false, code: 'NOT_FOUND' };
    const isOwner = !!(item.ownerId && auth.ownerId && String(auth.ownerId) === item.ownerId);
    if (!isOwner && auth.isAdmin !== true) return { ok: false, code: 'NOT_FOUND' };
    const st = statusOf(item.id);
    if (st.relayStatus === 'relayed-same-id') {
      return { ok: true, id: item.id, reference: item.id, relayStatus: st.relayStatus, already: true };
    }
    if (st.relayStatus === 'relay-id-mismatch' && !(auth.isAdmin === true && auth.force === true)) {
      return { ok: false, code: 'RELAY_ID_MISMATCH', id: item.id, reference: item.id,
               relayStatus: st.relayStatus, msg: '中继返回编号不一致，须管理员核查后强制补发。' };
    }
    const relayStatus = await relayOnce(item);
    return { ok: true, id: item.id, reference: item.id, relayStatus };
  }

  /**
   * 自动对账。默认 A 服务端记录对账；probeEnabled 且注入 probe 时叠加 B。
   * 返回逐条结果与 discrepancies；不改编号、不把「已受理」说成「已送达」。
   */
  async function reconcile() {
    const items = loadItems();
    const rows = [];
    const discrepancies = [];
    for (const item of items) {
      const st = statusOf(item.id);
      const row = { reference: item.id, relayStatus: st.relayStatus,
                    providerId: st.providerId, attempts: st.attempts,
                    transport: st.acceptedTransport, relayState: st.relayState,
                    reconciled: st.reconciled, probe: 'not-run' };
      const providerIdOptional = !!(
        (transport && transport.providerIdOptional === true &&
         st.acceptedTransport === (transport.name || 'unnamed')) ||
        (Array.isArray(cfg.providerIdOptionalTransports) &&
         cfg.providerIdOptionalTransports.includes(st.acceptedTransport)));
      row.providerIdOptional = providerIdOptional;
      if (st.relayStatus === 'relayed-same-id' && !st.providerId && !providerIdOptional) {
        discrepancies.push({ reference: item.id, kind: 'accepted-without-provider-id' });
      }
      if (st.relayStatus === 'relay-id-mismatch') {
        discrepancies.push({ reference: item.id, kind: 'relay-id-mismatch' });
      }
      if (cfg.probeEnabled && probe && typeof probe.check === 'function' &&
          st.relayStatus === 'relayed-same-id') {
        try {
          const p = await probe.check({ reference: item.id, providerId: st.providerId });
          if (p && p.found && p.reference === item.id) {
            row.probe = 'found-same-id';
            if (!st.reconciled) {
              appendLedger({ type: 'reconciled', reference: item.id,
                             probe: probe.name || 'unnamed', probeStatus: clean(p.status, 60) || null });
              row.reconciled = true;
            }
          } else if (p && p.found) {
            row.probe = 'found-id-mismatch';
            discrepancies.push({ reference: item.id, kind: 'probe-id-mismatch' });
          } else {
            row.probe = 'not-found';
            discrepancies.push({ reference: item.id, kind: 'probe-not-found' });
          }
        } catch (e) {
          row.probe = 'probe-error';
          discrepancies.push({ reference: item.id, kind: 'probe-error' });
        }
      }
      rows.push(row);
    }
    const count = s => rows.filter(r => r.relayStatus === s).length;
    return {
      ok: discrepancies.length === 0,
      mode: cfg.probeEnabled && probe ? 'server-ledger+injected-probe' : 'server-ledger',
      total: rows.length,
      relayedSameId: count('relayed-same-id'),
      relayFailed: count('relay-failed'),
      relayDisabled: count('relay-disabled'),
      relayIdMismatch: count('relay-id-mismatch'),
      pending: count('pending'),
      reconciled: rows.filter(r => r.reconciled).length,
      discrepancies, rows,
    };
  }

  /**
   * 注销 purge（round13 接线候选）：删除本站落盘中该 owner 的全部反馈
   * 原件与其台账事件（正文/联系方式/ownerId 一并消失），只留一条
   * owner 哈希墓碑事件供审计计数。已中继到邮箱的副本不在本站、
   * 删不掉：如实回报 relayedCopies 张数，不冒充全删（留存口径待裁定）。
   * 任一落盘行损坏即整单拒绝不改写（防重写时静默丢弃损坏行）；
   * 原子重写 tmp+rename；幂等：无该 owner 记录时 purged=0 仍 ok。
   * owner 匹配大小写不敏感（注销用户名已小写化，auth.user 形态不一）。
   */
  function purgeAccount(ownerId) {
    const owner = String(ownerId || '').trim().toLowerCase();
    if (!owner) return { ok: false, code: 'VALIDATION', purged: 0 };
    const readStrict = (file) => {
      let raw;
      try { raw = fs.readFileSync(file, 'utf8'); }
      catch (e) { if (e && e.code === 'ENOENT') return []; throw e; }
      const out = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        let v; try { v = JSON.parse(line); } catch (e) { return null; }
        if (!v || typeof v !== 'object') return null;
        out.push(v);
      }
      return out;
    };
    let items, ledger;
    try { items = readStrict(storeFile); ledger = readStrict(ledgerFile); }
    catch (e) { return { ok: false, code: 'STORE_IO', purged: 0 }; }
    if (items === null || ledger === null) return { ok: false, code: 'STORE_CORRUPT', purged: 0 };
    const mine = items.filter(it => it.ownerId && String(it.ownerId).trim().toLowerCase() === owner);
    if (!mine.length) return { ok: true, purged: 0, relayedCopies: 0 };
    const myIds = new Set(mine.map(it => it.id));
    const relayedCopies = ledger.filter(e => myIds.has(e.reference) && e.type === 'relay-accepted').length;
    const writeAtomic = (file, rows) => {
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), { mode: 0o600 });
      fs.renameSync(tmp, file);
    };
    try {
      writeAtomic(storeFile, items.filter(it => !myIds.has(it.id)));
      const keptLedger = ledger.filter(e => !myIds.has(e.reference));
      keptLedger.push({ type: 'purged', at: now().toISOString(),
        ownerHash: sha256(owner).slice(0, 16), purged: mine.length, relayedCopies });
      writeAtomic(ledgerFile, keptLedger);
    } catch (e) { return { ok: false, code: 'STORE_IO', purged: 0 }; }
    // 回读复核：该 owner 零残留才报 ok
    const after = readStrict(storeFile);
    if (after === null || after.some(it => it.ownerId && String(it.ownerId).trim().toLowerCase() === owner))
      return { ok: false, code: 'PURGE_VERIFY_FAILED', purged: mine.length };
    return { ok: true, purged: mine.length, relayedCopies };
  }

  return { submit, lookup, lookupForAdmin, retryRelay, reconcile, purgeAccount,
           config: Object.freeze(Object.assign({}, cfg)) };
}

/* ---------------- transport 适配器（注入实现） ---------------- */

/** 测试用假 transport：只记内存，绝不发真邮件。behavior 可编程失败/错号/挂起。 */
function createFakeTransport(behavior) {
  const sent = [];
  return {
    name: 'fake',
    sent,
    async send(message) {
      sent.push(JSON.parse(JSON.stringify(message)));
      if (typeof behavior === 'function') return behavior(message, sent.length);
      return { ok: true, reference: message.reference, providerId: 'fake-' + sent.length };
    },
  };
}

/**
 * 生产适配器 A：论坛进程 -> 本机 qfr-feedback-relay（127.0.0.1:8451）。
 * endpoint/fetchImpl/authProvider 全部注入；payload 契约 {reference,...}
 * 须在接线前与中继服务现行接口逐字段核对（见 REPORT 缺口），本候选不直连。
 */
function createHttpRelayTransport(opts) {
  opts = opts || {};
  const endpoint = opts.endpoint;
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  return {
    name: 'http-relay',
    async send(message) {
      if (!endpoint || !fetchImpl) return { ok: false, code: 'RELAY_NOT_CONFIGURED' };
      const headers = { 'Content-Type': 'application/json' };
      if (typeof opts.authProvider === 'function') {
        const auth = await opts.authProvider();
        if (auth) headers.Authorization = auth;
      }
      const res = await fetchImpl(endpoint, {
        method: 'POST', headers,
        body: JSON.stringify(message),
      });
      let body = null;
      try { body = await res.json(); } catch (e) {}
      if (!res.ok || !body || body.ok !== true) {
        return { ok: false, code: 'relay-http-' + (res.status || 'error') };
      }
      return { ok: true, reference: body.reference, providerId: body.providerId || body.id || null };
    },
  };
}

/**
 * 生产适配器 B：中继进程内直连 Resend。
 * from/to/apiKeyProvider/fetchImpl 全部注入；密钥每次发送时由 provider
 * 提供，不落盘、不进日志、不进响应。收件地址只来自接线配置，
 * 四端/官网响应与文案永不露出站长真实邮箱。
 */
function createResendTransport(opts) {
  opts = opts || {};
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  return {
    name: 'resend',
    async send(message) {
      if (!opts.from || !opts.to || typeof opts.apiKeyProvider !== 'function' || !fetchImpl) {
        return { ok: false, code: 'RELAY_NOT_CONFIGURED' };
      }
      const apiKey = await opts.apiKeyProvider();
      if (!apiKey) return { ok: false, code: 'RELAY_NOT_CONFIGURED' };
      const subject = '[QFRemote 反馈 ' + message.reference + '] ' +
        String(message.content || '').replace(/\s+/g, ' ').slice(0, 40);
      const text = [
        'QFRemote 收到一条反馈：', '',
        String(message.content || ''), '',
        '——',
        '联系方式：' + (message.contact || '（未留）'),
        '来源：' + (message.platform || '-') + ' / ' + (message.source || '-'),
        '版本：' + (message.appVersion || '-'),
        '提交时间：' + (message.submittedAt || '-'),
        '反馈编号：' + message.reference,
      ].join('\n');
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
        body: JSON.stringify({
          from: opts.from, to: [opts.to], subject, text,
          headers: { 'X-QFRemote-Feedback-Id': message.reference },
        }),
      });
      let body = null;
      try { body = await res.json(); } catch (e) {}
      if (!res.ok || !body || !body.id) {
        return { ok: false, code: 'resend-http-' + (res.status || 'error') };
      }
      // Resend 不回 reference；同号由本适配器以请求 reference 为准，
      // providerId 记 Resend 返回 id，供台账对账。
      return { ok: true, reference: message.reference, providerId: body.id };
    },
  };
}

/* ---------------- HTTP 适配（接线方注入 resolveOwner） ---------------- */

function createHttpHandlers(relay, opts) {
  opts = opts || {};
  const resolveOwner = opts.resolveOwner || (async () => null);
  function sendJson(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }
  async function handlePost(req, res) {
    let body = '';
    let tooBig = false;
    req.on('data', c => { body += c; if (body.length > 16384) { tooBig = true; req.destroy(); } });
    req.on('end', async () => {
      if (tooBig) return sendJson(res, 413, { ok: false, code: 'TOO_LARGE', msg: '反馈内容过长，请删减后再提交。' });
      let j;
      try { j = JSON.parse(body || '{}'); } catch (e) {
        return sendJson(res, 400, { ok: false, code: 'VALIDATION', msg: '提交格式不正确，请检查后重试。' });
      }
      const ownerId = await resolveOwner(req); // 只认会话，忽略 body.ownerId
      const ip = String((req.socket && req.socket.remoteAddress) || '');
      const r = await relay.submit(j, { ownerId, rateKey: ownerId || ip });
      // 转发失败明示 502：编号已落盘不变，响应三字段同号供表单保留查询；
      // 不冒充已受理（ok:false + RELAY_FAILED），补发仍同号。
      if (r.ok && r.relayStatus === 'relay-failed') {
        return sendJson(res, 502, Object.assign({}, r, { ok: false, code: 'RELAY_FAILED' }));
      }
      const code = r.ok ? 200
        : r.code === 'FEEDBACK_FORM_CLOSED' ? 403
        : r.code === 'RATE_LIMITED' ? 429
        : r.code === 'VALIDATION' ? 400 : 500;
      return sendJson(res, code, r);
    });
  }
  async function handleGet(req, res) {
    const u = new URL(req.url || '/', 'http://localhost');
    const id = u.searchParams.get('id') || '';
    const ownerId = await resolveOwner(req);
    const claimToken = req.headers && req.headers['x-feedback-claim'];
    const r = relay.lookup(id, { ownerId, claimToken });
    return sendJson(res, r.ok ? 200 : 404, r);
  }
  return { handlePost, handleGet };
}

module.exports = {
  createFeedbackRelay,
  createFakeTransport,
  createHttpRelayTransport,
  createResendTransport,
  createHttpHandlers,
};
