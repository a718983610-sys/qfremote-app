'use strict';
const { randomBytes } = require('node:crypto');
const { newRecord, ensureEarn, earnSpend } = require('./points-core');

const pending = () => ({
  ok: false, code: 'WELFARE_PENDING',
  msg: '兑换正在对账，请稍后重试。此时不会重复扣分。',
});
// commit() must atomically persist its new snapshot or leave the previous
// record intact. lookup() consults the authoritative committed license state.
function settleWelfare({ now, username, plan, cost, planName, get, commit, lookup, issue, mask }) {
  let current = get();
  if (current && Object.hasOwn(current, 'welfarePending')) {
    // A caller retry reconciles the previous request, not a new purchase.
    return finish(current);
  }
  if (!Number.isSafeInteger(cost) || cost <= 0) return { ok: false, code: 'VALIDATION' };
  const next = current ? structuredClone(current) : newRecord(now);
  const spent = earnSpend(next, cost, '福利兑换 ' + planName, now);
  if (!spent.ok) return spent;
  const id = 'welfare-' + randomBytes(16).toString('hex');
  next.welfarePending = { id, username, plan, cost };
  const earn = ensureEarn(next, now);
  earn.ledger.at(-1).welfareId = id;
  try { commit(next); }
  catch (_) { return { ok: false, code: 'WELFARE_UNAVAILABLE', msg: '兑换未开始，未扣分。' }; }
  // Only after the debit and its intent are persisted. A failed or interrupted
  // issuance is recovered from the authoritative issuance stamp, never guessed.
  try { issue(id); } catch (_) {}
  return finish(next);

  function finish(rec) {
    const w = rec.welfarePending;
    if (!w || w.username !== username || !/^welfare-[0-9a-f]{32}$/.test(w.id) ||
        !Number.isSafeInteger(w.cost) || w.cost <= 0) return pending();
    let key;
    try { key = lookup(w.id); } catch (_) { return pending(); }
    if (key && (key.welfareRedemptionId !== w.id || key.username !== username ||
        key.plan !== w.plan || key.source !== 'points' || (key.lifecycle !== 'unactivated' && key.lifecycle !== 'activated'))) return pending();
    const resolved = structuredClone(rec);
    const e = ensureEarn(resolved, now);
    if (!key) {
      if (!Number.isSafeInteger(e.balance) || !Number.isSafeInteger(e.balance + w.cost)) return pending();
      e.balance += w.cost;
      e.ledger.push({ at: now, kind: 'welfare_refund', delta: w.cost, balance: e.balance, welfareId: w.id, note: '发钥未落账，原积分退回' });
      if (e.ledger.length > 200) e.ledger = e.ledger.slice(-200);
    }
    delete resolved.welfarePending;
    try { commit(resolved); }
    catch (_) { return pending(); }
    return key
      ? { ok: true, keyId: key.id, maskedKey: mask(key.str), planName: key.planName, balance: e.balance, msg: '兑换成功，密钥已进入您的「待兑换」列表，在「兑换KEY」页一键兑换即可激活。' }
      : { ok: false, code: 'WELFARE_REFUNDED', balance: e.balance, msg: '发钥未完成，本次积分已退回。' };
  }
}
module.exports = { settleWelfare };
