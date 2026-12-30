'use strict';
const { randomBytes } = require('node:crypto');
const { newRecord, ensureEarn, earnSpend } = require('./points-core');

const pending = () => ({
  ok: false, code: 'WELFARE_PENDING',
  msg: '兑换正在对账，请稍后重试。此时不会重复扣分。',
});
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
function validWallet(rec) {
  if (rec == null) return true;
  if (!object(rec)) return false;
  if (!Object.hasOwn(rec, 'earn')) return !Object.hasOwn(rec, 'welfarePending');
  const e = rec.earn;
  return object(e) && Number.isSafeInteger(e.balance) && e.balance >= 0 &&
    Array.isArray(e.ledger) && e.ledger.every(object);
}
// commit() must atomically persist its new snapshot or leave the previous
// record intact. lookup() consults the authoritative committed license state.
function settleWelfare({ now, username, plan, cost, planName, get, commit, lookup, issue, mask, validate, success, refundNote, refundedMsg }) {
  let current;
  try { current = get(); } catch { return pending(); }
  if (!validWallet(current)) return pending();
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
    if (!object(w) || w.username !== username || !/^welfare-[0-9a-f]{32}$/.test(w.id) ||
        w.plan !== plan || w.cost !== cost || !Number.isSafeInteger(w.cost) || w.cost <= 0) return pending();
    const debits = rec.earn.ledger.filter(row => row.welfareId === w.id);
    if (debits.length !== 1 || debits[0].kind !== 'spend' || debits[0].delta !== -w.cost) return pending();
    let key;
    try { key = lookup(w.id); } catch (_) { return pending(); }
    if (key && (validate ? !validate(key, w) : (key.welfareRedemptionId !== w.id || key.username !== username ||
        key.plan !== w.plan || key.source !== 'points' || (key.lifecycle !== 'unactivated' && key.lifecycle !== 'activated')))) return pending();
    const resolved = structuredClone(rec);
    const e = ensureEarn(resolved, now);
    if (!key) {
      if (!Number.isSafeInteger(e.balance) || !Number.isSafeInteger(e.balance + w.cost)) return pending();
      e.balance += w.cost;
      e.ledger.push({ at: now, kind: 'welfare_refund', delta: w.cost, balance: e.balance, welfareId: w.id, note: refundNote || '发钥未落账，原积分退回' });
      if (e.ledger.length > 200) e.ledger = e.ledger.slice(-200);
    }
    delete resolved.welfarePending;
    try { commit(resolved); }
    catch (_) { return pending(); }
    if (key && success) return success(key, e.balance);
    return key
      ? { ok: true, keyId: key.id, maskedKey: mask(key.str), planName: key.planName, balance: e.balance, msg: '兑换成功，密钥已进入您的「待兑换」列表，在「兑换KEY」页一键兑换即可激活。' }
      : { ok: false, code: 'WELFARE_REFUNDED', balance: e.balance, msg: refundedMsg || '发钥未完成，本次积分已退回。' };
  }
}
// pro7（2000 积分换 7 天 Pro）与普通福利同一套对账结算：先落意图与扣分，
// 再以 welfareId 为 redemptionId 幂等发放，finish 时按权威 grant 记录回查——
// 有 grant 清 pending 回成功，无 grant 退分并写 welfare_refund 流水。
function settleProWelfare({ now, username, get, commit, lookup, issue }) {
  return settleWelfare({
    now, username, plan: 'pro7', cost: 2000, planName: 'QFRemote Pro 7日',
    get, commit, lookup, issue,
    validate: (grant, w) => grant.welfareRedemptionId === w.id && grant.username === username &&
      w.plan === 'pro7' && grant.plan === 'pro7' && grant.source === 'points' && grant.days === 7,
    success: (grant, balance) => ({ ok: true, pro: true, proUntil: grant.proUntil ?? null, balance, msg: '兑换成功，Pro 7 天已生效；已有 Pro 时自动叠加顺延，设备名额不限。' }),
    refundNote: 'Pro 发放未落账，原积分退回',
    refundedMsg: 'Pro 发放未完成，本次积分已退回。',
  });
}
module.exports = { settleWelfare, settleProWelfare };
