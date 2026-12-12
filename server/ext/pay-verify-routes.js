'use strict';
// 到账核验路由处理器（V2 方案 B，2026-12-13 补入仓）：与 server.js 挂载点一一对应。
// 鉴权双保险：调用处已在站长管理区（isAdmin 守门），处理函数内再验一次；
// 买家本人只可查自己的订单（他人订单一律 404，不暴露存在性）。
function payVerifyRouteHandlers({ orders, ledger, queue, log, sendJson, readJsonBody, isAdmin }) {
  const lg = log || (() => {});
  const normUser = (a) => String((a && a.user) || '').toLowerCase();

  function getPayStatus(req, res, params, _, auth) {
    const id = String((params && params.id) || '');
    const o = orders.getRaw(id);
    if (!o) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    if (!isAdmin(auth) && o.username !== normUser(auth)) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    const q = queue.stateOf(o.id);
    return sendJson(res, 200, {
      ok: true,
      order: orders.view(o, Date.now()),
      verify: {
        queued: !!q, tries: q ? q.tries : 0, escalated: q ? !!q.escalated : false,
        matched: !!o.proofMatchedAt, matchedAt: o.proofMatchedAt || null,
      },
    });
  }

  function confirmReceipt(req, res, _, body, auth) {
    if (!isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', msg: '仅站长可操作。' });
    const id = String((body && body.id) || '');
    const o = orders.getRaw(id);
    if (!o) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', msg: '订单不存在。' });
    if (o.status === 'completed') { queue.remove(id); return sendJson(res, 200, { ok: true, already: true, order: orders.view(o, Date.now()) }); }
    const d = orders.decide(id, 'approve', 'admin-confirm', Date.now(), { expectStage: 2 });
    if (!d.ok) return sendJson(res, 409, d);
    queue.remove(id);
    try { lg({ ev: 'pay-confirm-receipt', orderId: id, by: normUser(auth) }); } catch (e) {}
    return sendJson(res, 200, { ok: true, order: d.order });
  }

  function importBill(req, res, _, body, auth) {
    if (!isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', msg: '仅站长可操作。' });
    const now = Date.now(); const by = normUser(auth);
    let r;
    if (body && typeof body.csvText === 'string') r = ledger.importCsv(body.csvText, now, by);
    else if (body && typeof body.csvBase64 === 'string') {
      try { r = ledger.importCsv(Buffer.from(String(body.csvBase64).replace(/^data:[^,]*,/, ''), 'base64').toString('utf8'), now, by); }
      catch (e) { r = { ok: false, code: 'VALIDATION', msg: '账单解码失败，请重新上传。' }; }
    } else r = ledger.addBill({ orderNo: body && body.orderNo, amount: body && body.amount, payer: body && body.payer, remark: body && body.remark }, now, by);
    if (!r.ok) return sendJson(res, 400, r);
    const retry = queue.retryUnverified(now);
    return sendJson(res, 200, Object.assign({ ok: true, matched: retry.matched }, r.added != null ? { added: r.added, skipped: r.skipped } : { bill: r.bill }));
  }

  function listLedger(req, res, _, __, auth) {
    if (!isAdmin(auth)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', msg: '仅站长可操作。' });
    return sendJson(res, 200, { ok: true, bills: ledger.list(200) });
  }

  return { getPayStatus, confirmReceipt, importBill, listLedger };
}
module.exports = { payVerifyRouteHandlers };
