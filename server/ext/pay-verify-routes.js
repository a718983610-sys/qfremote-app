'use strict';
/*
 * QFRemote 密钥销售 AI 自动审核升级 V2（方案 B）· B 线
 * 台账＋队列 HTTP 处理函数 pay-verify-routes
 * ================================================================
 * 只在沙箱工作，绝不碰生产；本模块只导出处理函数，不改 server.js
 * （接线由协调人做）。处理函数签名与 server.js 现有路由一致：
 *   async (req, res, params, body, auth) => {}
 * 只用 ctx 的 sendJson / readJsonBody，不自己写 HTTP 细节。
 *
 * ctx = { orders, ledger, queue, log, sendJson, readJsonBody }
 * orders 按 A 线接口契约（getRaw / view / markPaymentVerified /
 * markPaymentUnverified / issueKeyIfVerified / findOrderByTx）。
 *
 * 鉴权：admin 路由由 server.js 调用点保证，处理函数内再验一次。
 * server.js 的 auth 对象是 { user, siteadmin }（isAdmin 在 server.js
 * 里是函数 auth.user==='718983610' && auth.siteadmin===4294967295，
 * 不是 auth 上的字段），故此处兼容两种形态：ctx.isAdmin(auth)（若
 * 协调人传入）、auth.isAdmin===true、或 user/siteadmin 直验。
 * 买家路由只认订单本人：非本人一律 404，不透露订单存在与否。
 *
 * 四个处理函数（另附 routes 表供接线方按 method+path 直挂）：
 *   POST /admin/api/orders/confirm-receipt  站长确认到账（主路径）
 *   POST /admin/api/orders/import-bill      官方账单 CSV 导入（辅路径）
 *   GET  /admin/api/orders/ledger           admin 侧台账列表
 *   GET  /license/api/orders/:id/pay-status 买家本人订单支付状态
 */
const ADMIN_USER = '718983610';
const SITEADMIN_FULL = 4294967295;

function isAdminAuth(ctx, auth) {
  if (!auth || typeof auth !== 'object') return false;
  try {
    if (ctx && typeof ctx.isAdmin === 'function' && ctx.isAdmin(auth)) return true;
  } catch (e) {}
  if (auth.isAdmin === true) return true;
  return auth.user === ADMIN_USER && auth.siteadmin === SITEADMIN_FULL;
}

// 老订单兼容（与 TASKBOOK 核心语义一致）：无 payState 字段的老订单
// 按 status/stage/keyId 派生；仅在 raw.payState 缺失时用。
function derivePayState(raw) {
  if (!raw) return null;
  if (raw.status === 'pending_pay') return 'PENDING_PAYMENT';
  if (raw.status === 'reviewing') {
    if (raw.stage === 2 || raw.keyId) return 'KEY_ISSUED';
    return raw.review1 ? 'PROOF_MATCHED' : 'PROOF_SUBMITTED';
  }
  if (raw.status === 'completed') return 'COMPLETED';
  if (raw.status === 'rejected' || raw.status === 'cancelled') {
    return raw.payState || (raw.submittedAt ? 'PROOF_SUBMITTED' : 'PENDING_PAYMENT');
  }
  return raw.payState || 'PENDING_PAYMENT';
}

function payVerifyRouteHandlers(ctx) {
  const sendJson = ctx.sendJson;
  const log = ctx.log || (() => {});
  const orders = ctx.orders;
  const ledger = ctx.ledger;
  const queue = ctx.queue;

  async function readBody(req, body) {
    if (body != null && typeof body === 'object') return body;
    if (ctx.readJsonBody) {
      try { return await ctx.readJsonBody(req); } catch (e) { return {}; }
    }
    return {};
  }
  function safeLog(e) { try { log(e); } catch (e2) {} }

  // POST /admin/api/orders/confirm-receipt（站长确认到账，主路径）
  // body { orderId, channel, amountCents, providerTxId, paidAt }。
  // 逐项与订单核对（渠道/金额/单号/时间三要素，任一对不上→409、
  // 不写台账）；通过→recordManualConfirm→retryUnverified→回
  // { ok, payState, keyId }。一单一次，不提供批量通过。
  async function confirmReceipt(req, res, params, body, auth) {
    if (!isAdminAuth(ctx, auth)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', msg: '仅站长可确认到账。' });
    const b = await readBody(req, body);
    const orderId = String((b && b.orderId) || '');
    const channel = String((b && b.channel) || '');
    const amountCents = b ? b.amountCents : undefined;
    const providerTxId = String((b && b.providerTxId) || '').trim();
    const paidAt = b ? b.paidAt : undefined;
    if (!orderId || (channel !== 'wechat' && channel !== 'alipay') ||
        !Number.isSafeInteger(amountCents) || !providerTxId || !Number.isFinite(paidAt)) {
      return sendJson(res, 400, { ok: false, code: 'VALIDATION', msg: 'orderId/channel/amountCents/providerTxId/paidAt 不正确。' });
    }
    const raw = orders.getRaw(orderId);
    if (!raw) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    if (raw.keyId) return sendJson(res, 409, { ok: false, code: 'ALREADY_ISSUED', msg: '该订单已发钥，无需重复确认到账。' });
    // 三要素逐项核对（任一对不上→409、不写台账）。
    const expectAmount = Number.isSafeInteger(raw.amountCents)
      ? raw.amountCents
      : (Number.isFinite(raw.amount) ? Math.round(raw.amount * 100) : null);
    const mismatches = [];
    if (raw.method !== channel) mismatches.push('channel');
    if (expectAmount == null || expectAmount !== amountCents) mismatches.push('amountCents');
    if (String(raw.orderNo || '') !== providerTxId) mismatches.push('providerTxId');
    if (Number.isFinite(raw.createdAt)) {
      // paidAt 须在订单创建之后、24h 合理窗口内（前后各放 5 分钟时钟偏差）。
      if (paidAt < raw.createdAt - 5 * 60 * 1000 || paidAt > raw.createdAt + 24 * 3600 * 1000) mismatches.push('paidAt');
      if (paidAt > Date.now() + 5 * 60 * 1000) mismatches.push('paidAt');
    }
    if (mismatches.length) {
      safeLog({ ev: 'pay-confirm-receipt-mismatch', orderId, mismatches, by: auth.user });
      return sendJson(res, 409, { ok: false, code: 'RECEIPT_MISMATCH', msg: '到账信息与订单对不上：' + mismatches.join(',') + '。未写入台账。', mismatches });
    }
    let payee = '';
    try {
      if (typeof orders.reviewHints === 'function') {
        const h = orders.reviewHints(raw);
        if (h && h.payeeHint) payee = String(h.payeeHint);
      }
    } catch (e) {}
    const nowMs = Date.now();
    const rec = ledger.recordManualConfirm({
      channel, payee, amountCents, providerTxId, paidAt,
      confirmedBy: auth.user, sourceRef: orderId, now: nowMs,
    });
    if (!rec.ok) return sendJson(res, 400, { ok: false, code: rec.code || 'VALIDATION', msg: rec.msg || '台账写入失败。' });
    let retry = { ok: true, retried: 0, issued: 0 };
    try { retry = queue.retryUnverified(nowMs) || retry; } catch (e) {}
    const fresh = orders.getRaw(orderId) || raw;
    safeLog({ ev: 'pay-confirm-receipt', orderId, by: auth.user, ledgerDuplicated: !!rec.duplicated, payState: fresh.payState || derivePayState(fresh), keyId: fresh.keyId || null });
    return sendJson(res, 200, {
      ok: true, orderId,
      payState: fresh.payState || derivePayState(fresh),
      keyId: fresh.keyId || null,
      ledgerDuplicated: !!rec.duplicated,
      retried: retry.retried, issued: retry.issued,
    });
  }

  // POST /admin/api/orders/import-bill（官方账单 CSV 导入，辅路径）
  // body { csvBase64, fileName }（csvText 亦接受，供测试直传）。
  // 调 ledger.importBillCsv → queue.retryUnverified → 回 counts。
  async function importBill(req, res, params, body, auth) {
    if (!isAdminAuth(ctx, auth)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', msg: '仅站长可导入账单。' });
    const b = await readBody(req, body);
    let csvText = null;
    if (b && typeof b.csvText === 'string') csvText = b.csvText;
    else if (b && typeof b.csvBase64 === 'string') {
      const raw64 = b.csvBase64.replace(/^data:[^,]*,/, '');
      try { csvText = Buffer.from(raw64, 'base64').toString('utf8'); } catch (e) { csvText = null; }
    }
    if (!csvText) return sendJson(res, 400, { ok: false, code: 'VALIDATION', msg: 'csvBase64 不正确。' });
    const nowMs = Date.now();
    const payees = {};
    for (const method of ['wechat','alipay']) {
      const hints = typeof orders.reviewHints === 'function' ? orders.reviewHints({method}) : null;
      payees[method] = hints && hints.payeeHint || '';
    }
    const out = ledger.importBillCsv(csvText, { payees, importedBy: auth.user, fileName: b.fileName || null, now: nowMs });
    if (!out.ok) return sendJson(res, 400, { ok: false, code: out.code || 'CSV_INVALID', msg: out.msg || '账单解析失败。', imported: 0, skipped: out.skipped || 0, errors: out.errors || [], fileSha256: out.fileSha256 });
    let retry = { ok: true, retried: 0, issued: 0 };
    try { retry = queue.retryUnverified(nowMs) || retry; } catch (e) {}
    safeLog({ ev: 'pay-import-bill', by: auth.user, fileName: b.fileName || null, imported: out.imported, skipped: out.skipped, retried: retry.retried, issued: retry.issued });
    return sendJson(res, 200, {
      ok: true, imported: out.imported, skipped: out.skipped,
      errors: out.errors, fileSha256: out.fileSha256,
      retried: retry.retried, issued: retry.issued,
    });
  }

  // GET /admin/api/orders/ledger（admin 侧列表，limit 默认 50）。
  async function listLedger(req, res, params, body, auth) {
    if (!isAdminAuth(ctx, auth)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', msg: '仅站长可查看台账。' });
    const p = params || {};
    const limit = Number(p.limit) || 50;
    const out = ledger.list(limit);
    return sendJson(res, 200, { ok: true, records: out.records, total: out.total });
  }

  // GET /license/api/orders/:id/pay-status（买家本人订单）
  // 返回 orders.view＋payState＋queue 任务态；非本人→404（不透露）。
  async function getPayStatus(req, res, params, body, auth) {
    const p = params || {};
    const id = String(p.id || p.orderId || '');
    if (!auth || !auth.user || !id) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    const raw = orders.getRaw(id);
    if (!raw || raw.username !== auth.user) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    let v = null;
    try { v = (typeof orders.view === 'function') ? orders.view(raw, Date.now()) : null; } catch (e) { v = null; }
    const task = (typeof queue.getTask === 'function') ? queue.getTask(id) : null;
    return sendJson(res, 200, {
      ok: true,
      order: v,
      payState: (v && v.payState) || raw.payState || derivePayState(raw),
      payStateText: (v && (v.payStateText || v.statusText)) || null,
      queue: task ? { queueId: task.queueId, state: task.state, attempts: task.attempts, createdAt: task.createdAt, deadlineAt: task.deadlineAt } : null,
    });
  }

  const handlers = { confirmReceipt, importBill, listLedger, getPayStatus };
  handlers.routes = [
    { method: 'POST', path: '/admin/api/orders/confirm-receipt', handler: confirmReceipt },
    { method: 'POST', path: '/admin/api/orders/import-bill', handler: importBill },
    { method: 'GET', path: '/admin/api/orders/ledger', handler: listLedger },
    { method: 'GET', path: '/license/api/orders/:id/pay-status', handler: getPayStatus },
  ];
  return handlers;
}

module.exports = { payVerifyRouteHandlers };
