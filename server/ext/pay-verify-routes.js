'use strict';
// 到账核验路由（V2 方案 B）：
//  - 买家本人查单支付状态（/license/api/orders/:id/pay-status）
//  - 站长确认到账（/admin/api/orders/confirm-receipt）：手工记台账→立即重试匹配
//  - 官方账单 CSV 导入（/admin/api/orders/import-bill）：批量入台账
//  - 台账列表（/admin/api/orders/ledger）
// 鉴权双保险：路由层已守门，处理函数内再验一次（管理员 / 订单本人）。

function payVerifyRouteHandlers({ orders, ledger, queue, log = () => {}, sendJson, readJsonBody, isAdmin, clock = Date.now }) {
  if (!orders || !ledger || typeof sendJson !== 'function') throw new TypeError('pay-verify-routes requires orders, ledger and sendJson');

  // 买家本人查单支付状态：只认订单本人，非本人/不存在一律 404。
  function getPayStatus(req, res, params, _body, auth) {
    const now = clock();
    const user = auth && String(auth.user || '').toLowerCase();
    if (!user) return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED' });
    const o = orders.getRaw(String(params && params.id || ''));
    if (!o || o.username !== user) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    return sendJson(res, 200, {
      ok: true, orderId: o.id, status: o.status, stage: o.stage || null,
      submittedAt: o.submittedAt || null, orderNoTail: o.orderNo ? String(o.orderNo).slice(-4) : null,
      payVerified: o.payVerified ? { at: o.payVerified.at, amount: o.payVerified.amount, method: o.payVerified.method } : null,
      msg: o.payVerified ? '到账已核验' : '到账核验中',
    });
  }

  // 站长确认到账：记台账（订单号＋金额＋方式）→ 立即重试匹配队列。
  function confirmReceipt(req, res, _params, body, auth) {
    if (!isAdmin || !isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', msg: '仅站长可确认到账。' });
    const now = clock();
    const o = orders.getRaw(String((body && body.orderId) || ''));
    if (!o) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    const added = ledger.add({
      method: o.method, orderNo: String(body && body.orderNo ? body.orderNo : o.orderNo || '').trim(),
      amount: o.amount, source: 'manual',
      remark: String(body && body.remark || '').slice(0, 200),
    }, String(auth.user), now);
    if (!added.ok) return sendJson(res, 400, added);
    try { queue.retryUnverified(now); } catch (e) {}
    log({ ev: 'pay-confirm-receipt', orderId: o.id, ledgerId: added.entry.id, by: auth.user });
    return sendJson(res, 200, { ok: true, entryId: added.entry.id, exists: !!added.exists });
  }

  // 极简 CSV 解析：header 行内找「金额」「商户单号/订单号/交易单号」列，
  // 逐行白名单字段校验后入台账；收支行只收「收/收入」或无收支列。
  function parseCsvRows(text) {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return [];
    const cells = (l) => l.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
    const header = cells(lines[0]).map((h) => h.toLowerCase());
    const amountIdx = header.findIndex((h) => h.includes('金额'));
    const noIdx = header.findIndex((h) => h.includes('商户单号') || h.includes('订单号') || h.includes('交易单号'));
    const ioIdx = header.findIndex((h) => h.includes('收支') || h.includes('收付') || h.includes('类型'));
    if (amountIdx < 0 || noIdx < 0) return [];
    const rows = [];
    for (let i = 1; i < lines.length && rows.length < 500; i++) {
      const cs = cells(lines[i]);
      if (cs.length <= Math.max(amountIdx, noIdx)) continue;
      if (ioIdx >= 0 && cs[ioIdx] && !/收/.test(cs[ioIdx])) continue;
      const amount = Number(String(cs[amountIdx]).replace(/[¥￥,元\s]/g, ''));
      const orderNo = String(cs[noIdx]).replace(/\s/g, '');
      if (!Number.isFinite(amount) || amount <= 0 || !orderNo || orderNo.length > 128) continue;
      rows.push({ amount, orderNo });
    }
    return rows;
  }

  function importBill(req, res, _params, body, auth) {
    if (!isAdmin || !isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', msg: '仅站长可导入账单。' });
    const now = clock();
    const text = String((body && (body.csvText || body.csvBase64)) || '');
    const rows = parseCsvRows(text);
    let imported = 0; let skipped = 0;
    for (const row of rows) {
      // CSV 无支付方式列：按金额与订单号入台账（method 取 'wechat'/'alipay'
      // 无法从账单文本推断时拒收该行——不确定不伪造）。
      const method = String((body && body.method) || '').trim().toLowerCase();
      if (method !== 'wechat' && method !== 'alipay') { skipped++; continue; }
      const r = ledger.add({ method, orderNo: row.orderNo, amount: row.amount, source: 'csv' }, String(auth.user), now);
      (r.ok && !r.exists) ? imported++ : skipped++;
    }
    try { queue.retryUnverified(now); } catch (e) {}
    log({ ev: 'pay-import-bill', by: auth.user, imported, skipped });
    return sendJson(res, 200, { ok: true, imported, skipped });
  }

  function listLedger(req, res, _params, _body, auth) {
    if (!isAdmin || !isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', msg: '仅站长可查台账。' });
    const { entries, nextSeq } = ledger.list(0, 200);
    return sendJson(res, 200, { ok: true, entries, nextSeq });
  }

  return Object.freeze({ getPayStatus, confirmReceipt, importBill, listLedger });
}

module.exports = { payVerifyRouteHandlers };
