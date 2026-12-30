'use strict';

// API queue hang points (round4 candidate, 2026-12-29, NOT deployed).
//
// Two queues, one rule set (core ruling 2026-12-28):
//  - No judgement gates: health/expiry/receipt/lists never refuse a
//    logged-in user's own control. This module only gates AI commands
//    presented on an API key, and only by that key's own record.
//  - Permission thresholds live in API settings, set by the user,
//    one-click all-on, effective immediately (ITEM_OFF -> open it,
//    never "switch key").
//  - Everything binds to the key: settings, device, quota, Pro, manual.
//  - Quota exhausted / key expired: prompt purchase of a NEW key,
//    rebind + migrate settings/device, quota recalculated on the new
//    key, manual regenerated; AI closes the old key and reconnects
//    with the new key + new manual. Old key dies immediately.
//    No same-key revival, no quota numbers invented here.
//
// Hang point 1 (AI command queue): lea execution point, in front of
//   execution, calling authorizeAiCommand/desk.aiUse (round3
//   api-settings-wiring.cjs; production zero-call today). Commands
//   are authorized (quota consumed) strictly in enqueue order per
//   key; a QUOTA/KEY_EXPIRED/KEY_STOPPED result pauses that key's
//   queue: nothing executes, nothing is partially deducted by this
//   layer, and every later command on the old key gets the same
//   switch-key prompt until switchKey() migrates to the new key.
// Hang point 2 (pay-verify queue): round3 WIRING option A+B.
//   A: queue constructor injects onIssued(order); attemptIssue calls
//      it synchronously after issueKeyIfVerified succeeds (tick
//      short-circuits to DONE once raw.keyId exists, so it cannot
//      wait for the next tick).
//   B: sweep(orders)补 KEY_ISSUED orders desk.findByPurchaseOrder
//      has not bound (crash-gap recovery). Both idempotent by
//      orderId; secret delivery stays with purchase-flow transport.

const SWITCH_CODES = new Set(['QUOTA', 'KEY_EXPIRED', 'KEY_STOPPED']);

function switchPrompt(code, extra) {
  return Object.assign({
    ok: false,
    code,
    switchKey: true,
    executed: false,
    aiAction: 'close-old-key',
    reason: code === 'QUOTA'
      ? '额度用完，请换新密钥：购买新密钥并重新绑定，设置与设备迁移、额度按新密钥重算、说明书重生成。把新密钥和新说明书交给 AI，关闭旧密钥后重连。旧密钥立即停用。'
      : '旧密钥已停用。购买新密钥并重新绑定，设置与设备迁移、额度按新密钥重算、说明书重生成。把新密钥和新说明书交给 AI，关闭旧密钥后重连。',
  }, extra || {});
}

function createApiQueue(deps) {
  const d = deps || {};
  // authorize({account,id,secret,command,cost}) -> desk.aiUse result
  // execute(job, auth) -> result (lea execution point)
  // replaceKey({account,oldId,entitlement}) -> desk.replaceKey /
  //   purchase-wiring.onPurchaseVerified result {ok,id,secret,manual,...}
  const missing = ['authorize', 'execute'].filter((k) => typeof d[k] !== 'function');
  const paused = new Map(); // account\nid -> switch code (round5: id alone can collide across accounts)
  const chains = new Map(); // account\nid -> promise chain (FIFO per key)
  const qkey = (account, id) => String(account || '') + '\n' + String(id || '');

  // round10: async run -- lea dispatch is async; FIFO must serialize the
  // whole authorize+dispatch, not just the synchronous prefix.
  async function run(job) {
    if (missing.length) {
      return { ok: false, code: 'UNAVAILABLE', switchKey: false, executed: false, missing };
    }
    const keyId = qkey(job && job.account, job && job.id);
    if (paused.has(keyId)) return switchPrompt(paused.get(keyId), { queued: true });
    const auth = await d.authorize(job);
    if (!auth || auth.ok !== true) {
      const code = (auth && auth.code) || 'UNAVAILABLE';
      if (SWITCH_CODES.has(code)) {
        paused.set(keyId, code);
        return switchPrompt(code, {
          quotaUsed: auth.quotaUsed, quotaTotal: auth.quotaTotal,
          quotaRemaining: auth.quotaRemaining,
        });
      }
      // ITEM_OFF / UNKNOWN_COMMAND: user's own switch, fixable in API
      // settings (open / one-click all-on), immediate, no key switch,
      // queue not paused.
      return {
        ok: false, code, switchKey: false, executed: false,
        item: auth && auth.item,
        reason: (auth && auth.reason) || '命令未执行。',
      };
    }
    const out = await d.execute(job, auth);
    // An executor that reports it did not execute (e.g. not wired) must
    // never be wrapped as executed:true.
    if (out && out.ok === false && out.executed === false) {
      return Object.assign({}, out, {
        quotaUsed: auth.quotaUsed, quotaTotal: auth.quotaTotal,
        quotaRemaining: auth.quotaRemaining,
      });
    }
    return {
      ok: true, executed: true, result: out,
      quotaUsed: auth.quotaUsed, quotaTotal: auth.quotaTotal,
      quotaRemaining: auth.quotaRemaining,
      deviceId: auth.deviceId, settings: auth.settings, pro: auth.pro,
      // round11 batch slot rule: a dispatch that already answered
      // (202 async batch) may carry holdUntil -- the caller is
      // released, but this key's FIFO slot stays occupied until the
      // batch reaches a terminal state (see enqueue).
      holdUntil: out && out.holdUntil ? out.holdUntil : null,
      holdTimeoutMs: job && Number.isFinite(job.holdTimeoutMs) ? job.holdTimeoutMs : null,
      needsRelink: auth.needsRelink === true,
      deviceMatch: auth.deviceMatch || null,
    };
  }

  return {
    // FIFO per key; different keys never block each other.
    enqueue(job) {
      const keyId = qkey(job && job.account, job && job.id);
      const prev = chains.get(keyId) || Promise.resolve();
      const next = prev.then(() => run(job));
      // Slot hold: chain (not the caller) waits for holdUntil, bounded
      // by holdTimeoutMs so a wedged batch cannot block the key
      // forever; on timeout the slot releases and the batch's own
      // per-step admit/receipt checks still apply. Other keys and
      // login control are never held.
      const slot = next.then(async (r) => {
        if (r && r.holdUntil && typeof r.holdUntil.then === 'function') {
          const cap = Number.isFinite(r.holdTimeoutMs) && r.holdTimeoutMs > 0
            ? r.holdTimeoutMs : null;
          await (cap
            ? Promise.race([Promise.resolve(r.holdUntil).catch(() => {}),
                new Promise((res) => setTimeout(res, cap))])
            : Promise.resolve(r.holdUntil).catch(() => {}));
        }
      });
      chains.set(keyId, slot.catch(() => {}));
      return next.then((r) => {
        if (r && (r.holdUntil || r.holdTimeoutMs)) {
          const { holdUntil, holdTimeoutMs, ...rest } = r;
          return rest;
        }
        return r;
      });
    },
    isPaused(id, account) { return account ? paused.has(qkey(account, id)) : [...paused.keys()].some((k) => k.endsWith('\n' + id)); },
    // round10: clear a pause after a completed key switch whose queue
    // key differs from the desk key id (lea key id vs desk key id).
    clearPause(account, id) { return paused.delete(qkey(account, id)); },
    // Purchase of a new key completed (purchase-flow confirmArrival /
    // onPurchaseVerified): migrate settings+device, quota on new key,
    // manual regenerated, old key invalid at once. Queued/paused old
    // -key commands are NOT replayed on the new key (AI reconnects
    // and re-issues); they keep returning the switch prompt.
    switchKey(args) {
      if (typeof d.replaceKey !== 'function') {
        return { ok: false, code: 'UNAVAILABLE', switchKey: false, missing: ['replaceKey'] };
      }
      const r = d.replaceKey(args || {});
      if (!r || r.ok !== true) return r || { ok: false, code: 'UNAVAILABLE' };
      if (args && args.oldId) paused.set(qkey(args.account, args.oldId), 'KEY_STOPPED');
      if (r.id) paused.delete(qkey(args && args.account, r.id));
      return Object.assign({}, r, {
        aiAction: 'close-old-key-reconnect-new-key',
        deliverTogether: ['secret', 'manual', 'aiSwitchPrompt'],
      });
    },
  };
}

// Hang point 2: pay-verify-queue adapter (A onIssued + B sweep).
// bind(order) = purchase-flow confirmArrival tail / onPurchaseVerified
//   + transport.deliver, injected; must be idempotent by orderId on
//   its side too (round3 flow already is). This adapter adds the
//   queue-side guard: synchronous, once per order, failure stays
//   pending for sweep instead of being marked done.
function createPayVerifyHook(deps) {
  const d = deps || {};
  const done = new Set();
  const pending = new Map(); // orderId -> order
  function attempt(order) {
    if (typeof d.bind !== 'function') {
      return { ok: false, code: 'UNAVAILABLE', missing: ['bind'] };
    }
    const orderId = order && (order.orderId || order.id);
    if (!orderId) return { ok: false, code: 'ORDER_REQUIRED' };
    if (done.has(orderId)) return { ok: true, duplicated: true, orderId };
    let r;
    try { r = d.bind(order); } catch (e) { r = { ok: false, code: 'BIND_FAILED' }; }
    if (r && r.ok === true) {
      done.add(orderId);
      pending.delete(orderId);
      return Object.assign({}, r, { orderId });
    }
    pending.set(orderId, order); // sweep retries; never fake-done
    return Object.assign({ ok: false, code: 'BIND_PENDING' }, r || {}, { orderId });
  }
  return {
    onIssued: attempt, // A: call inside attemptIssue, synchronously
    // B: orders = KEY_ISSUED list; isBound(order) =
    // desk.findByPurchaseOrder(orderId) hit. Skips bound/done.
    sweep(orders) {
      const out = [];
      for (const order of orders || []) {
        const orderId = order && (order.orderId || order.id);
        if (!orderId || done.has(orderId)) continue;
        if (typeof d.isBound === 'function' && d.isBound(order)) {
          done.add(orderId); pending.delete(orderId); continue;
        }
        out.push(attempt(order));
      }
      return out;
    },
    pendingCount() { return pending.size; },
  };
}

module.exports = { createApiQueue, createPayVerifyHook, SWITCH_CODES };
