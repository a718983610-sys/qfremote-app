'use strict';

// LEA execution-point adapter for the API queue (round5 candidate,
// 2026-12-29, NOT deployed, NOT merged). Sits where lea-routes would
// dispatch an AI command presented on an API key:
//
//   AI command -> adapter.enqueueAi(job)
//     -> ownership pre-check (desk.verify: account+secret+device)
//     -> api-queue FIFO per key -> authorizeAiCommand (quota/settings)
//     -> leaDispatch(job, auth)          [injected lea execution point]
//     -> receipt re-check (44 guard, adapted to the no-judgement ruling)
//
// Core ruling, unchanged: no judgement gates. Health, freshness,
// membership expiry, host-receipt presence, whitelist/blacklist never
// refuse a logged-in user's own control, and never hide a receipt.
// The only refusals on the AI-key path are the key's own record:
// not-owned / wrong secret / revoked (immediate), the user's own
// API-settings switch (ITEM_OFF, fixable in settings, no key switch),
// and quota/expiry of that key (switch to a newly purchased key,
// rebind+migrate, manual regenerated, AI closes old key/reconnects).
// Login control never enters this queue and is never quota-gated.
//
// 44-guard adaptation: the old receipt guard re-read the key before
// showing the receipt and cancelled on admission/health failure.
// Adapted: re-read only for revocation / replacement / account or
// device change / user switch turned off during execution. A bad
// health signal, a stale/missing host receipt, or expired membership
// does NOT hide the receipt and does NOT deny login control.

const { createApiQueue } = require('./api-queue.cjs');
const { authorizeAiCommand, authorizeLoginControl } = require('./api-settings-wiring.cjs');
const { COMMAND_ITEM, allows } = require('../permission-settings');

function createLeaQueueAdapter(deps) {
  const d = deps || {};
  const desk = d.desk;
  const leaDispatch = d.leaDispatch; // (job, auth) -> receipt/result
  const grants = new Map(); // account\ndeviceId -> {granted, tombstone}
  const missing = [];
  if (!desk || typeof desk.aiUse !== 'function' || typeof desk.verify !== 'function') missing.push('desk');
  if (typeof leaDispatch !== 'function') missing.push('leaDispatch');

  // Receipt re-check (adapted 44): only the key's own live record and
  // the user's own switch can hide a receipt. Health/receipt/expiry
  // signals in job.signals are deliberately not read.
  function receiptVisible(job, auth) {
    const v = desk.verify(job.account, job.id, job.secret);
    if (!v.ok) return { visible: false, code: 'RECEIPT_HIDDEN_KEY_GONE' };
    if (v.deviceId !== auth.deviceId) return { visible: false, code: 'RECEIPT_HIDDEN_DEVICE_CHANGED' };
    const item = COMMAND_ITEM[job.command];
    if (item) {
      const row = (desk.list(job.account).items || []).find((r) => r.id === job.id);
      if (!row || row.revoked) return { visible: false, code: 'RECEIPT_HIDDEN_KEY_GONE' };
      const gate = allows(row.settings, item, { owner: true, credentialValid: true, revoked: false });
      if (!gate.ok) return { visible: false, code: 'RECEIPT_HIDDEN_SWITCH_OFF', item };
    }
    return { visible: true };
  }

  const queue = createApiQueue({
    authorize(job) {
      // Ownership first, before quota is touched: a foreign account,
      // wrong secret, revoked key or device mismatch consumes nothing.
      const v = desk.verify(job.account, job.id, job.secret);
      if (!v.ok) {
        return { ok: false, code: 'KEY_STOPPED', switchKey: true, reason: '旧密钥已失效。请换上新密钥和新说明书。' };
      }
      if (job.deviceId && job.deviceId !== v.deviceId) {
        return { ok: false, code: 'NOT_OWNED', switchKey: false, httpStatus: 403, reason: '这把密钥不属于这台设备。' };
      }
      return authorizeAiCommand(desk, job);
    },
    async execute(job, auth) {
      const receipt = await leaDispatch(job, auth);
      const check = receiptVisible(job, auth);
      if (!check.visible) {
        // Executed is not denied after the fact; only the receipt is
        // hidden, and no further batch on this key is admitted by the
        // queue (next enqueue re-verifies and stops).
        return { receipt: null, receiptHidden: check.code, item: check.item || null };
      }
      return { receipt };
    },
    replaceKey(args) {
      return desk.replaceKey(args.account, args.oldId, args.entitlement);
    },
  });

  return {
    missing,
    // AI-key path. NOT_OWNED is surfaced with httpStatus 403 and does
    // not pause the queue (it is not a switch-key condition).
    enqueueAi(job) {
      if (missing.length) return Promise.resolve({ ok: false, code: 'UNAVAILABLE', executed: false, missing });
      const j = job || {};
      const v = desk.verify(j.account, j.id, j.secret);
      if (v.ok && j.deviceId && j.deviceId !== v.deviceId) {
        return Promise.resolve({ ok: false, code: 'NOT_OWNED', httpStatus: 403, switchKey: false, executed: false, reason: '这把密钥不属于这台设备。' });
      }
      return queue.enqueue(j);
    },
    switchKey(args) { return queue.switchKey(args || {}); },
    isPaused(id) { return queue.isPaused(id); },
    // Logged-in user's own control: never queued, never quota/health/
    // receipt/list gated; only session ownership refuses.
    loginControl(input) { return authorizeLoginControl(input || {}); },
    // LEA self-service alignment (candidate form): binding your own
    // device auto-grants (whitelist/authorization record); a foreign
    // device is 403; a revoked grant is a tombstone and is NOT
    // resurrected by a silent rebind -- only an explicit user action
    // in API settings (userExplicit) re-grants.
    bindOwnDevice({ account, deviceId, ownedIds, userExplicit } = {}) {
      const key = String(account || '').trim().toLowerCase() + '\n' + String(deviceId || '');
      const cur = grants.get(key);
      if (cur && cur.tombstone && userExplicit !== true) {
        return { ok: false, code: 'REVOKED_NOT_RESURRECTED', httpStatus: 403 };
      }
      const owned = Array.isArray(ownedIds) && ownedIds.includes(deviceId);
      if (!owned) return { ok: false, code: 'NOT_OWNED', httpStatus: 403 };
      grants.set(key, { granted: true, tombstone: false, auto: userExplicit !== true });
      return { ok: true, granted: true, autoWhitelisted: true, account, deviceId };
    },
    revokeGrant({ account, deviceId } = {}) {
      const key = String(account || '').trim().toLowerCase() + '\n' + String(deviceId || '');
      grants.set(key, { granted: false, tombstone: true });
      return { ok: true, revoked: true };
    },
    grantState({ account, deviceId } = {}) {
      const key = String(account || '').trim().toLowerCase() + '\n' + String(deviceId || '');
      return grants.get(key) || { granted: false, tombstone: false };
    },
  };
}

module.exports = { createLeaQueueAdapter };
