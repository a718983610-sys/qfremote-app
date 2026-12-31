'use strict';
/*
 * 注销处置步骤表（批 2 整合版，2026-12-30，隔离候选，未部署未合 main）。
 * 骨架正本：候选 candidate/codex-delete-audit-20261229 的
 * account-delete-steps.cjs（12 步）；整合偏离登记：
 *  - 每步补 semantics（与 deletion-wiring GOVERNANCE_18 target 逐字一致）
 *    与 idempotent=true，armed 名实核对据此判定；
 *  - revoke-api-keys / delete-owned-files 吸收夜班 purge-steps.cjs
 *    回读复核（零活钥 / remaining），purge-steps 退役删除；
 *  - delete-feedback 双落点串行：account-feedback 账号日志清理 +
 *    feedbackRelay 中继落盘清理（relayedCopies 如实回，邮箱副本
 *    口径待 G7）；反馈存储接受注入单实例，不自建第二实例；
 *  - revoke-automation 子实现接 leaCore.voidReconnectTickets +
 *    二次作废复核，自动化密钥/授权/待执行任务子项无落点前
 *    available=false（不因票据子项可用报整步可用）；
 *  - delete-social 批 3 整链替换：注销版 gate/social-purge 传输 +
 *    friends/forum/chat/support 接收端入树；available 认
 *    QFEXT_SOCIAL_DELETE=1 + 双钥已配置，运行走 createDeleteSocialStep
 *    带 subject/operationId/幂等键，回执逐字段对齐。夜班本地 JSON
 *    清理双保留于 account-social-purge-local-legacy.cjs（未接线，
 *    anonymizeForum 改名留文口径不进处置链，去留待定夺）。
 * 缺落点一律 available=false + 明确拒绝码，绝不假报 DONE。
 */
function normUser(u) { return String(u || '').trim().toLowerCase(); }

function makeStep(id, available, run) {
  const fn = async (username, ctx) => {
    const u = normUser(username);
    if (!u) return { ok: false, code: 'VALIDATION', noEffect: true };
    try { return await run(u, ctx); }
    catch (e) { return { ok: false, code: 'STEP_ERROR', detail: String(e && e.message || e) }; }
  };
  fn.semantics = id;
  fn.idempotent = true;
  fn.available = available;
  return fn;
}
function missing(id, code) {
  return makeStep(id, () => false, async () => ({ ok: false, code, noEffect: true }));
}

function createDeleteSteps(read) {
  const deps = () => {
    try { return (typeof read === 'function' ? read() : read) || {}; }
    catch { return {}; }
  };
  let feedbackStoreCache = null;
  function feedbackStore() {
    const d = deps();
    if (d.feedbackStore && typeof d.feedbackStore.purge === 'function') return d.feedbackStore;
    if (!d.dataDir) return null;
    if (!feedbackStoreCache) {
      feedbackStoreCache = require('./account-feedback.cjs').createFeedbackStore({ dataDir: d.dataDir });
    }
    return feedbackStoreCache;
  }

  const revokeApiKeys = makeStep('revoke-api-keys',
    () => { const desk = deps().apiKeyDesk; return !!(desk && typeof desk.revokeAccount === 'function'); },
    async (u) => {
      const desk = deps().apiKeyDesk;
      if (!desk || typeof desk.revokeAccount !== 'function') return { ok: false, code: 'NOT_RUN', noEffect: true };
      const out = await desk.revokeAccount(u);
      if (!out || out.ok !== true) return { ok: false, code: (out && out.code) || 'REVOKE_FAILED' };
      if (typeof desk.list === 'function') {
        const after = await desk.list(u);
        const live = after && Array.isArray(after.items)
          ? after.items.filter((it) => it.revoked !== true).length : null;
        if (live === null) return { ok: false, code: 'VERIFY_UNAVAILABLE', revoked: out.revoked || 0 };
        if (live > 0) return { ok: false, code: 'LIVE_KEYS_REMAIN', revoked: out.revoked || 0, remaining: live };
      }
      return { ok: true, code: 'API_KEYS_REVOKED', revoked: out.revoked || 0, remaining: 0 };
    });

  const revokeAutomation = makeStep('revoke-automation',
    () => deps().automationComplete === true &&
      !!(deps().leaCore && typeof deps().leaCore.voidReconnectTickets === 'function'),
    async (u) => {
      const lea = deps().leaCore;
      if (!lea || typeof lea.voidReconnectTickets !== 'function') return { ok: false, code: 'NOT_RUN', noEffect: true };
      const out = await lea.voidReconnectTickets({ accountId: u }, 'account-delete');
      if (!out || out.ok !== true) return { ok: false, code: (out && out.code) || 'VOID_FAILED' };
      const again = await lea.voidReconnectTickets({ accountId: u }, 'account-delete-verify');
      if (!again || again.ok !== true || again.voided_count !== 0) {
        return { ok: false, code: 'VOID_VERIFY_FAILED', voided: out.voided_count || 0 };
      }
      return { ok: true, code: 'TICKETS_VOIDED', voided: out.voided_count || 0, remaining: 0 };
    });

  function storeStep(id, getPort, call) {
    return makeStep(id,
      () => { const p = getPort(deps()); return !!(p && typeof p.purgeAccount === 'function'); },
      async (u) => {
        const p = getPort(deps());
        if (!p || typeof p.purgeAccount !== 'function') return { ok: false, code: 'NOT_RUN', noEffect: true };
        const out = await call(p, u);
        if (!out || out.ok !== true) {
          return { ok: false, code: (out && out.code) || 'PURGE_FAILED',
            purged: (out && out.purged) || 0,
            remaining: out && typeof out.remaining === 'number' ? out.remaining : null };
        }
        return out;
      });
  }

  const deleteFeedback = makeStep('delete-feedback',
    () => !!(feedbackStore() && deps().feedbackRelay &&
      typeof deps().feedbackRelay.purgeAccount === 'function'),
    async (u) => {
      const store = feedbackStore();
      const relay = deps().feedbackRelay;
      if (!store || !relay || typeof relay.purgeAccount !== 'function') {
        return { ok: false, code: 'NOT_RUN', noEffect: true };
      }
      const first = await store.purge(u);
      if (!first || first.ok !== true) return { ok: false, code: (first && first.code) || 'FEEDBACK_IO' };
      const second = await relay.purgeAccount(u);
      if (!second || second.ok !== true) {
        return { ok: false, code: (second && second.code) || 'PURGE_FAILED',
          purged: (second && second.purged) || 0 };
      }
      return { ok: true, code: 'FEEDBACK_PURGED',
        removed: first.removed || 0, purged: second.purged || 0,
        relayedCopies: second.relayedCopies || 0 };
    });

  function socialPort() {
    const { createDeleteSocialStep, postPurge } = require('./account-social-purge.cjs');
    const { secretsConfigured } = require('./account-delete-gate.cjs');
    const d = deps();
    return createDeleteSocialStep({
      enabled: () => process.env.QFEXT_SOCIAL_DELETE === '1' && secretsConfigured(),
      postFriends: typeof d.postFriendsPurge === 'function' ? d.postFriendsPurge
        : (op) => postPurge('https://127.0.0.1:10084', '/internal/account-delete-purge', op),
      postForum: typeof d.postForumPurge === 'function' ? d.postForumPurge
        : (op) => postPurge('http://127.0.0.1:10085', '/api/forum/internal/account-delete-purge', op),
    });
  }
  const deleteSocial = makeStep('delete-social',
    () => { try { return socialPort().available(); } catch { return false; } },
    async (u, ctx) => {
      let port;
      try { port = socialPort(); } catch { return { ok: false, code: 'NOT_ARMED', noEffect: true }; }
      if (!port.available()) return { ok: false, code: 'NOT_ARMED', noEffect: true };
      return port(u, ctx);
    });

  return {
    'fence-account': missing('fence-account', 'ACCOUNT_FENCE_UNAVAILABLE'),
    'revoke-api-keys': revokeApiKeys,
    'revoke-automation': revokeAutomation,
    'delete-profile': storeStep('delete-profile', d => d.profileCore, (p, u) => p.purgeAccount(u)),
    'delete-theme': missing('delete-theme', 'THEME_CLOSE_UNAVAILABLE'),
    'delete-feedback': deleteFeedback,
    'delete-unattributed-feedback': missing('delete-unattributed-feedback', 'FEEDBACK_OWNERSHIP_UNAVAILABLE'),
    'delete-owned-files': storeStep('delete-owned-files', d => d.fileStage, async (p, u) => {
      const out = await p.purgeAccount(u);
      if (out && out.ok === true && typeof out.remaining === 'number' && out.remaining > 0) {
        return { ok: false, code: 'FILES_REMAIN', purged: out.purged || 0, remaining: out.remaining };
      }
      return out && out.ok === true
        ? { ok: true, code: 'FILES_PURGED', purged: out.purged || 0, remaining: 0 }
        : out;
    }),
    'delete-social': deleteSocial,
    'clear-registration': missing('clear-registration', 'REGISTRATION_AUTHORITY_UNAVAILABLE'),
    'clear-freeze-bans': missing('clear-freeze-bans', 'FREEZE_BAN_CLOSE_UNAVAILABLE'),
    'detach-retained': missing('detach-retained', 'LICENSE_HISTORY_CLOSE_UNAVAILABLE'),
  };
}

module.exports = { createDeleteSteps };
