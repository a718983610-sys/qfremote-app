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
 * 批 4（2026-12-30）骨架接线，默认关、诚实拒绝：
 *  - delete-theme：theme-purge.cjs 入树；available 认
 *    QFEXT_THEME_DELETE=1 + dataDir（或注入 themePurge 端口），
 *    运行须 ctx.subject+operationId（G2 代次），缺一拒绝。
 *    theme-core/theme-ai 写路径核墓碑围栏，purge 后不复活。
 *  - clear-freeze-bans：freeze-purge.cjs 入树；available 只认注入
 *    freezePurge 端口。生产组装未注入（license 侧属冻结模块独立
 *    变更、loginshim 侧归属未定），故默认 unavailable，不直改
 *    license state 文件绕冻结单写者。
 *  - clear-registration：ledger-closed-issuer.cjs 入树；available
 *    只认注入 registrationLedgerPurge 端口（签发方+消费者组合）。
 *    G1 签发边界/G2 subject 权威未定版，生产未注入，默认拒绝。
 *  - detach-retained：history-unlink.cjs 入树，policy 双口径
 *    （retain-audit/full-detach）保留参数；available 只认注入
 *    historyUnlink 端口 + 明确 policy。口径未定版不替定，默认拒绝。
 *  - G3 g3-license-close.cjs 骨架入树但不接线：unbind/void 仍在
 *    server.js 保持 unavailable，冻结模块不改。
 *  - legacy 本地 JSON 件去留未定版，保持未接线登记（同批 3）。
 * 2027-01-02 五门治理口径确认后隔离接线（deletion-steps-wiring.cjs
 * 组装端口，全部默认关、armed 不武装）：
 *  - revoke-automation 真消：LEA revokeGrant+revokeAllKeys（连带
 *    取消 job/在途/票据）+按账号作废重连票据+回读零活钥零授权；
 *    端口不全 available=false。
 *  - fence-account/delete-account：ext 权威端口（G2），未注入
 *    保持 ACCOUNT_FENCE_UNAVAILABLE / BAN_REFUSED 不冒充。
 *  - delete-unattributed-feedback：G7 口径端口（只删已核验身份
 *    全等的我方副本），未注入保持拒绝。
 *  - device-fingerprint（第 19 项，A 真删）：五端口齐才 available。
 *  - unbind-devices/void-entitlements：G3 licenseClose 夹具端口
 *    共用单事务；生产未注入（冻结独立变更另批）保持拒绝。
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

  // revoke-automation 全落点：授权（grant）+自动化钥（连带取消
  // job/在途）+重连票据。端口缺任一 available=false，不因票据
  // 子项可用报整步可用。
  function automationPort() {
    const lea = deps().leaCore;
    if (!lea) return null;
    for (const fn of ['voidReconnectTickets', 'revokeAllKeys', 'revokeGrant',
                      'hasGrant', 'listKeys']) {
      if (typeof lea[fn] !== 'function') return null;
    }
    return lea;
  }
  const revokeAutomation = makeStep('revoke-automation',
    () => !!automationPort(),
    async (u) => {
      const lea = automationPort();
      if (!lea) return { ok: false, code: 'NOT_RUN', noEffect: true };
      // 1) 撤销授权（无授权记录 NOT_FOUND 视为已撤销，幂等）。
      const grant = await lea.revokeGrant(u, 'account-delete');
      if (grant && grant.ok !== true && grant.code !== 'NOT_FOUND') {
        return { ok: false, code: grant.code || 'GRANT_REVOKE_FAILED' };
      }
      // 2) 吊销全部自动化钥：连带取消待执行 job 与在途、作废其票据。
      const keys = await lea.revokeAllKeys(u, 'account-delete', 'account-delete');
      if (!keys || keys.ok !== true) {
        return { ok: false, code: (keys && keys.code) || 'KEY_REVOKE_FAILED' };
      }
      // 3) 按账号作废剩余重连票据（不挂在钥名下的）。
      const tickets = await lea.voidReconnectTickets({ accountId: u }, 'account-delete');
      if (!tickets || tickets.ok !== true) {
        return { ok: false, code: (tickets && tickets.code) || 'VOID_FAILED' };
      }
      // 4) 回读：授权不在效、零活钥、票据二次作废为 0。
      if (lea.hasGrant(u)) return { ok: false, code: 'GRANT_REMAINS' };
      const live = (await lea.listKeys(u) || [])
        .filter((k) => k && k.status === 'active').length;
      if (live > 0) return { ok: false, code: 'LIVE_KEYS_REMAIN', remaining: live };
      const again = await lea.voidReconnectTickets({ accountId: u }, 'account-delete-verify');
      if (!again || again.ok !== true || again.voided_count !== 0) {
        return { ok: false, code: 'VOID_VERIFY_FAILED' };
      }
      return { ok: true, code: 'AUTOMATION_REVOKED',
        revokedKeys: keys.revoked_count || 0,
        voidedTickets: tickets.voided_count || 0, remaining: 0 };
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


  // 批 4 骨架步通用形：端口/开关缺失 available=false；运行须
  // ctx.subject（注册代次，G2）+ operationId，缺一诚实拒绝零副作用。
  function skeletonStep(id, getPort, call, okCode) {
    return makeStep(id,
      () => { try { return !!getPort(deps()); } catch { return false; } },
      async (u, ctx) => {
        const port = getPort(deps());
        if (!port) return { ok: false, code: 'NOT_RUN', noEffect: true };
        if (!ctx || !ctx.subject || !ctx.operationId) {
          return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED', noEffect: true };
        }
        const out = await call(port, u, ctx);
        if (!out || out.ok !== true) {
          return { ok: false, code: (out && out.code) || 'PURGE_FAILED',
            removed: (out && out.removed) || undefined,
            retained: (out && out.retained) || undefined };
        }
        return { ...out, ok: true, code: okCode };
      });
  }
  const deleteTheme = skeletonStep('delete-theme',
    (d) => {
      if (d.themePurge && typeof d.themePurge.purgeTheme === 'function') return d.themePurge;
      if (process.env.QFEXT_THEME_DELETE === '1' && d.dataDir) {
        return require('./theme-purge.cjs').createThemePurge({ dataDir: d.dataDir });
      }
      return null;
    },
    (port, u, ctx) => port.purgeTheme({ username: u, subject: ctx.subject, operationId: ctx.operationId }),
    'THEME_PURGED');
  const clearFreezeBans = skeletonStep('clear-freeze-bans',
    (d) => (d.freezePurge && typeof d.freezePurge.purgeFreezeResidue === 'function') ? d.freezePurge : null,
    (port, u, ctx) => port.purgeFreezeResidue({ username: u, subject: ctx.subject, operationId: ctx.operationId }),
    'FREEZE_RESIDUE_PURGED');
  const clearRegistration = skeletonStep('clear-registration',
    (d) => (typeof d.registrationLedgerPurge === 'function') ? d.registrationLedgerPurge : null,
    (port, u, ctx) => port({ account: u, subject: ctx.subject, operationId: ctx.operationId }),
    'REGISTRATION_LEDGER_CLEARED');
  const detachRetained = skeletonStep('detach-retained',
    (d) => (d.historyUnlink && typeof d.historyUnlink.unlinkAccountHistory === 'function' &&
      ['retain-audit', 'full-detach'].includes(d.historyUnlinkPolicy))
      ? { port: d.historyUnlink, policy: d.historyUnlinkPolicy, binding: d.historyUnlinkBinding } : null,
    (w, u, ctx) => w.port.unlinkAccountHistory({
      subject: ctx.subject, operationId: ctx.operationId, username: u,
      policy: w.policy, binding: w.binding }),
    'HISTORY_UNLINKED');

  // G2 ext 权威步：端口未注入保持原拒绝码；运行须 subject+operationId。
  const fenceAccount = makeStep('fence-account',
    () => { const a = deps().accountAuthority;
      return !!(a && typeof a.fence === 'function'); },
    async (u, ctx) => {
      const a = deps().accountAuthority;
      if (!a || typeof a.fence !== 'function') {
        return { ok: false, code: 'ACCOUNT_FENCE_UNAVAILABLE', noEffect: true };
      }
      if (!ctx || !ctx.subject || !ctx.operationId) {
        return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED', noEffect: true };
      }
      return a.fence({ username: u, subject: ctx.subject, operationId: ctx.operationId });
    });
  const deleteAccount = makeStep('delete-account',
    () => { const a = deps().accountAuthority;
      return !!(a && typeof a.deleteAccount === 'function'); },
    async (u, ctx) => {
      const a = deps().accountAuthority;
      if (!a || typeof a.deleteAccount !== 'function') {
        return { ok: false, code: 'BAN_REFUSED', noEffect: true };
      }
      if (!ctx || !ctx.subject || !ctx.operationId) {
        return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED', noEffect: true };
      }
      return a.deleteAccount({ username: u, subject: ctx.subject, operationId: ctx.operationId });
    });
  const deleteUnattributed = skeletonStep('delete-unattributed-feedback',
    (d) => (d.unattributedFeedback &&
      typeof d.unattributedFeedback.purgeUnattributed === 'function')
      ? d.unattributedFeedback : null,
    (port, u, ctx) => port.purgeUnattributed(
      { username: u, subject: ctx.subject, operationId: ctx.operationId }),
    'UNATTRIBUTED_FEEDBACK_PURGED');
  // skeletonStep 缺端口回 NOT_RUN；无归属步历史拒绝码保持不变。
  const deleteUnattributedFeedback = makeStep('delete-unattributed-feedback',
    () => deleteUnattributed.available(),
    async (u, ctx) => {
      if (!deleteUnattributed.available()) {
        return { ok: false, code: 'FEEDBACK_OWNERSHIP_UNAVAILABLE', noEffect: true };
      }
      return deleteUnattributed(u, ctx);
    });
  const deviceFingerprint = skeletonStep('device-fingerprint',
    (d) => (d.fingerprintPurge &&
      typeof d.fingerprintPurge.purgeFingerprint === 'function')
      ? d.fingerprintPurge : null,
    (port, u, ctx) => port.purgeFingerprint(
      { username: u, subject: ctx.subject, operationId: ctx.operationId }),
    'DEVICE_FINGERPRINT_PURGED');
  // G3 单事务共用：unbind 先跑关闭事务，void 同号幂等空转回执；
  // 夹具端口未注入时两步保持原拒绝码（生产冻结独立变更另批）。
  function licenseCloseStep(id, unavailableCode, okCode) {
    return makeStep(id,
      () => { const c = deps().licenseClose;
        return !!(c && typeof c.closeLicenseAccount === 'function'); },
      async (u, ctx) => {
        const c = deps().licenseClose;
        if (!c || typeof c.closeLicenseAccount !== 'function') {
          return { ok: false, code: unavailableCode, noEffect: true };
        }
        if (!ctx || !ctx.subject || !ctx.operationId) {
          return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED', noEffect: true };
        }
        const out = await c.closeLicenseAccount(
          { username: u, subject: ctx.subject, operationId: ctx.operationId });
        if (!out || out.ok !== true) return out || { ok: false, code: 'LICENSE_CLOSE_FAILED' };
        return { ...out, code: okCode };
      });
  }
  const unbindDevices = licenseCloseStep(
    'unbind-devices', 'DEVICE_CLOSE_UNAVAILABLE', 'DEVICES_UNBOUND');
  const voidEntitlements = licenseCloseStep(
    'void-entitlements', 'ENTITLEMENT_CLOSE_UNAVAILABLE', 'ENTITLEMENTS_VOIDED');

  return {
    'fence-account': fenceAccount,
    'unbind-devices': unbindDevices,
    'void-entitlements': voidEntitlements,
    'revoke-api-keys': revokeApiKeys,
    'revoke-automation': revokeAutomation,
    'delete-profile': storeStep('delete-profile', d => d.profileCore, (p, u) => p.purgeAccount(u)),
    'delete-theme': deleteTheme,
    'delete-feedback': deleteFeedback,
    'delete-unattributed-feedback': deleteUnattributedFeedback,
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
    'clear-registration': clearRegistration,
    'clear-freeze-bans': clearFreezeBans,
    'detach-retained': detachRetained,
    'device-fingerprint': deviceFingerprint,
    'delete-account': deleteAccount,
  };
}

module.exports = { createDeleteSteps };
