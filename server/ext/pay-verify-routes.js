'use strict';
// 到账核验路由（V2 方案 B）：
//  - 买家本人查单支付状态（/license/api/orders/:id/pay-status）
//  - 站长确认到账（/admin/api/orders/confirm-receipt）：手工记台账→立即重试匹配
//  - 官方账单 CSV 导入（/admin/api/orders/import-bill）：批量入台账
//  - 台账列表（/admin/api/orders/ledger）
// 鉴权双保险：路由层已守门，处理函数内再验一次（管理员 / 订单本人）。

const { exactReceipt } = require('./pay-ledger');

function payVerifyRouteHandlers({ orders, ledger, queue, log = () => {}, sendJson, readJsonBody, isAdmin, clock = Date.now }) {
  if (!orders || !ledger || typeof sendJson !== 'function') throw new TypeError('pay-verify-routes requires orders, ledger and sendJson');

  function unavailable(res, extra) {
    return sendJson(res, 503, { ok: false, code: 'PAY_VERIFY_UNAVAILABLE',
      msg: '暂时无法核对到账，请稍后查询。', ...extra });
  }
  function retry(now) {
    try { return queue.retryUnverified(now) !== false; }
    catch (e) { log({ ev: 'pay-verify-retry-failed', code: e.code || 'IO' }); return false; }
  }

  // 买家本人查单支付状态：只认订单本人，非本人/不存在一律 404。
  function getPayStatus(req, res, params, _body, auth) {
    const user = auth && String(auth.user || '').toLowerCase();
    if (!user) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED' });
    if (orders.healthy && !orders.healthy()) return unavailable(res);
    const o = orders.getRaw(String(params && params.id || ''));
    if (!o || o.deletedByUser || o.username !== user) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    // 已核验必须有同单、同金额、同方式的持久化核销记录，不能信任旧订单缓存。
    if (!ledger.reload()) return unavailable(res);
    const entry = exactReceipt(ledger, o);
    const verified = entry && entry.matchedOrderId === o.id
      ? { at: entry.matchedAt, amount: entry.amount, method: entry.method } : null;
    const checking = o.status === 'reviewing' && queue && (!queue.pending || queue.pending(o.id));
    const msg = verified ? '到账已核验' : checking ? '到账核验中' :
      o.status === 'pending_pay' ? '待提交付款凭证' : '暂无已核验的到账记录';
    return sendJson(res, 200, {
      ok: true, orderId: o.id, status: o.status, stage: o.stage || null,
      submittedAt: o.submittedAt || null, orderNoTail: o.orderNo ? String(o.orderNo).slice(-4) : null,
      payVerified: verified, msg,
    });
  }

  // 站长确认到账：记台账（订单号＋金额＋方式）→ 立即重试匹配队列。
  function confirmReceipt(req, res, _params, body, auth) {
    if (!isAdmin || !isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', msg: '仅站长可确认到账。' });
    const now = clock();
    if (orders.healthy && !orders.healthy()) return unavailable(res);
    const o = orders.getRaw(String((body && body.orderId) || ''));
    if (!o) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    if (!o.orderNo || (body.orderNo != null && String(body.orderNo).trim() !== o.orderNo)) {
      return sendJson(res, 409, { ok: false, code: 'PAY_ORDER_MISMATCH', msg: '请核对订单已提交的完整付款单号。' });
    }
    const added = ledger.add({
      method: o.method, orderNo: o.orderNo,
      amount: o.amount, source: 'manual',
      remark: String(body && body.remark || '').slice(0, 200),
    }, String(auth.user), now);
    if (!added.ok) return sendJson(res, added.code === 'PAY_LEDGER_UNAVAILABLE' ? 503 :
      added.code === 'PAY_AMOUNT_CONFLICT' ? 409 : 400, added);
    if (added.entry.matchedOrderId && added.entry.matchedOrderId !== o.id) {
      return sendJson(res, 409, { ok: false, code: 'PAY_ALREADY_MATCHED', msg: '该笔到账已核销其他订单，请人工核对。' });
    }
    if (!retry(now) || !ledger.reload()) return unavailable(res, { recorded: true, entryId: added.entry.id,
      msg: '已记入台账，订单核验结果暂未确认，请稍后查询。' });
    const matched = exactReceipt(ledger, o);
    const verified = !!matched && matched.matchedOrderId === o.id;
    log({ ev: 'pay-confirm-receipt', orderId: o.id, ledgerId: added.entry.id, by: auth.user });
    return sendJson(res, 200, { ok: true, entryId: added.entry.id, exists: !!added.exists,
      recorded: true, verified, msg: verified ? '到账已核验' : '已记入台账，订单核验尚未完成。' });
  }

  // 极简 CSV 解析：header 行内找「金额」「商户单号/订单号/交易单号」列，
  // 逐行白名单字段校验后入台账；收支行只收「收/收入」或无收支列。
  function parseCsvRows(text) {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return null;
    const cells = (l) => l.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
    const header = cells(lines[0]).map((h) => h.toLowerCase());
    const amountIdx = header.findIndex((h) => h.includes('金额'));
    const noIdx = header.findIndex((h) => h.includes('商户单号') || h.includes('订单号') || h.includes('交易单号'));
    const direction = header.findIndex((h) => h.includes('收支') || h.includes('收付') || h.includes('收/支'));
    const ioIdx = direction >= 0 ? direction : header.findIndex((h) => h.includes('类型'));
    const statusIdx = header.findIndex((h) => ['交易状态', '收款状态', '支付状态', '当前状态'].includes(h));
    if (amountIdx < 0 || noIdx < 0) return null;
    const rows = [];
    for (let i = 1; i < lines.length && rows.length < 500; i++) {
      const cs = cells(lines[i]);
      // 仅支持无歧义的简单行；方向不明、退款、错列都不能进可信台账。
      if (cs.length !== header.length) continue;
      if (ioIdx >= 0 && !/^(收|收入)$/.test(cs[ioIdx])) continue;
      if (statusIdx >= 0 && !/^(交易成功|收款成功|支付成功|已收款|已到账|已转入|成功)$/.test(cs[statusIdx])) continue;
      const amount = Number(String(cs[amountIdx]).replace(/[¥￥,元\s]/g, ''));
      const orderNo = cs[noIdx];
      if (/\s/.test(orderNo)) continue;
      if (!Number.isFinite(amount) || amount <= 0 || !orderNo || orderNo.length > 128) continue;
      rows.push({ amount, orderNo });
    }
    return { rows, skipped: lines.length - 1 - rows.length };
  }

  function importBill(req, res, _params, body, auth) {
    if (!isAdmin || !isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', msg: '仅站长可导入账单。' });
    const now = clock();
    const text = String((body && (body.csvText || body.csvBase64)) || '');
    const parsed = parseCsvRows(text);
    if (!parsed) return sendJson(res, 400, { ok: false, code: 'BILL_INVALID', msg: '未识别到账单金额和单号列，请核对后再导入。' });
    let imported = 0; let skipped = parsed.skipped; let conflicts = 0;
    const { rows } = parsed;
    for (const row of rows) {
      // CSV 无支付方式列：按金额与订单号入台账（method 取 'wechat'/'alipay'
      // 无法从账单文本推断时拒收该行——不确定不伪造）。
      const method = String((body && body.method) || '').trim().toLowerCase();
      if (method !== 'wechat' && method !== 'alipay') { skipped++; continue; }
      const r = ledger.add({ method, orderNo: row.orderNo, amount: row.amount, source: 'csv' }, String(auth.user), now);
      if (r.code === 'PAY_LEDGER_UNAVAILABLE') return unavailable(res, { imported, skipped, conflicts,
        msg: '台账暂不可用，导入已中止，请按已入账笔数核对。' });
      if (r.code === 'PAY_AMOUNT_CONFLICT') conflicts++;
      (r.ok && !r.exists) ? imported++ : skipped++;
    }
    if (!retry(now)) return unavailable(res, { imported, skipped, conflicts, msg: '已处理账单，订单核验结果暂未确认。' });
    log({ ev: 'pay-import-bill', by: auth.user, imported, skipped });
    return sendJson(res, 200, { ok: true, imported, skipped, conflicts });
  }

  function listLedger(req, res, _params, _body, auth) {
    if (!isAdmin || !isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', msg: '仅站长可查台账。' });
    if (!ledger.reload()) return unavailable(res);
    const { entries, nextSeq } = ledger.list(0, 200);
    return sendJson(res, 200, { ok: true, entries, nextSeq });
  }

  return Object.freeze({ getPayStatus, confirmReceipt, importBill, listLedger });
}

module.exports = { payVerifyRouteHandlers };
