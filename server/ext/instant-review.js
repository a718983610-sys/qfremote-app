'use strict';
// 订单一审秒审（主通道，2026-12-13 补入仓）：仅对「机器可证」的单据自动一审通过——
// 订单号为 8-32 位纯数字、付款截图已落盘且非空。其余一律转人工（绝不自动驳回），
// 收款人/金额等肉眼比对留人工口径。裁定走 orders-core 统一 decide() 入口
// （review1 标记、发钥、判假计数全在核心层），秒审只做触发与前置校验。
const fs = require('fs');

function createInstantReview({ payOrders, reviewEvents, lic, log, licDir, extDir }) {
  const lg = log || (() => {});
  function tryReview(orderId, now) {
    const t = now == null ? Date.now() : now;
    const o = payOrders.getRaw(orderId);
    if (!o) return { ok: true, decided: false, reason: 'not-found' };
    if (o.status !== 'reviewing' || o.stage !== 1 || o.review1) return { ok: true, decided: false, reason: 'not-stage1' };
    const orderNo = String(o.orderNo || '').trim();
    if (!/^[0-9]{8,32}$/.test(orderNo)) return { ok: true, decided: false, reason: 'orderNo-not-machine-verifiable' };
    const fp = payOrders.shotPath(o);
    let shotOk = false;
    try { const st = fp ? fs.statSync(fp) : null; shotOk = !!(st && st.size > 0); } catch (e) { shotOk = false; }
    if (!shotOk) return { ok: true, decided: false, reason: 'shot-missing' };
    const d = payOrders.decide(o.id, 'approve', 'instant-review', t, { expectStage: 1 });
    if (!d.ok) return { ok: true, decided: false, reason: 'decide-failed:' + (d.code || 'unknown') };
    try { lg({ ev: 'instant-review-approved', orderId: o.id, orderNoTail: orderNo.slice(-4) }); } catch (e) {}
    return { ok: true, decided: true, decision: 'approve', out: d };
  }
  return { tryReview };
}
module.exports = { createInstantReview };
