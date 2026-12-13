'use strict';
// 订单一审秒审（主通道）：只放行「台账已到账＋金额/订单号一致」的单，
// 其余一律转人工链。秒审不读截图内容、不做视觉判断——确定性规则之外不猜。
// 台账与队列共用 LIC_DIR/pay-ledger.json（单文件正本）：本模块每次判定前
// reload 现读，markMatched 走同一单写者口径（一号一钥）。
// tryReview(orderId)：order 处于 stage1 待审 → 找台账（订单号精确优先，金额兜底）
// → 命中则 decide approve（一审通过即发钥、进二审），未命中返回 NO_MATCH 不裁定。
let _ledgerMod = null;
try { _ledgerMod = require('./pay-ledger'); } catch (e) { _ledgerMod = null; }

function createInstantReview({ payOrders, reviewEvents, lic, log = () => {}, licDir, extDir, clock = Date.now }) {
  if (!payOrders || typeof payOrders.getRaw !== 'function' || typeof payOrders.decide !== 'function' || !lic) {
    throw new TypeError('instant-review requires payOrders and lic instances');
  }
  const ledger = _ledgerMod && licDir ? _ledgerMod.createPayLedger({ dir: licDir, log }) : null;
  return {
    async tryReview(orderId, testDeps) {
      const now = clock();
      const o = payOrders.getRaw(String(orderId || ''));
      if (!o) return { ok: false, code: 'SKIP', reason: 'order-missing' };
      if (o.status !== 'reviewing' || o.stage !== 1) return { ok: false, code: 'SKIP', reason: 'not-stage1' };
      const src = (testDeps && testDeps.ledger) || ledger;
      if (!src || typeof src.findUnmatched !== 'function') return { ok: false, code: 'SKIP', reason: 'ledger-unavailable' };
      if (typeof src.reload === 'function') { try { src.reload(); } catch (e) {} }
      if (!['wechat', 'alipay'].includes(o.method) || !Number.isFinite(o.amount)) return { ok: false, code: 'SKIP', reason: 'bad-order-fields' };
      const cand = (typeof o.orderNo === 'string' && o.orderNo)
        ? (src.byOrderNo(o.method, o.orderNo) || src.findUnmatched(o.method, o.amount, now))
        : src.findUnmatched(o.method, o.amount, now);
      if (!cand) return { ok: false, code: 'NO_MATCH', reason: 'no-ledger-entry' };
      // 一号一钥：台账条目已被别的订单核销时不得再放行。
      if (cand.matchedOrderId && cand.matchedOrderId !== o.id) return { ok: false, code: 'NO_MATCH', reason: 'ledger-consumed' };
      if (!src.markMatched(cand.id, o.id, now)) return { ok: false, code: 'NO_MATCH', reason: 'ledger-mark-failed' };
      o.payVerified = { at: now, ledgerEntryId: cand.id, amount: cand.amount, method: cand.method };
      const out = payOrders.decide(o.id, 'approve', 'instant-review', now, { expectStage: 1 });
      if (!out.ok) {
        try { src.markMatched(cand.id, null, now); } catch (e) {}
        log({ ev: 'instant-review-decide-failed', orderId: o.id, code: out.code });
        return { ok: false, code: 'SKIP', reason: 'decide-' + (out.code || 'failed') };
      }
      try { reviewEvents && reviewEvents.enqueue('order', o.id, { instantReviewed: true, viaLedger: cand.id, stage: 2, awaitingOwnerReview: true }); } catch (e) {}
      // 补改线3 W-055：秒审通过同样通知站长（进二审到账核对）。
      try { reviewEvents && reviewEvents.enqueue('owner_notice', o.id + ':s1:approve:' + now, { kind: 'order-review-result', orderId: o.id, username: o.username || null, stage: 1, decision: 'approve', actor: 'instant-review', awaitingOwnerReview: true }); } catch (e) {}
      log({ ev: 'instant-review-approved', orderId: o.id, ledgerId: cand.id, actor: 'instant-review' });
      return { ok: true, code: 'APPROVED', order: out.order };
    },
  };
}

module.exports = { createInstantReview };
