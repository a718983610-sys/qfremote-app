'use strict';

// Only adapters for implemented ownership-aware stores belong here. Unavailable
// authorities have explicit failures, not username-based stand-ins.
function createDeleteSteps(read) {
  function missing(code) {
    return Object.assign(async () => ({ ok: false, code, noEffect: true }), { available: () => false });
  }
  function store(field, method) {
    const get = () => read()?.[field];
    async function run(username) {
      if (!run.available()) return { ok: false, code: 'NOT_ARMED', noEffect: true };
      const out = await get()[method](username);
      return out?.ok === true && !out.error ? out : { ok: false, code: out?.code || 'STORE_PURGE' };
    }
    run.available = () => {
      try { return typeof get()?.[method] === 'function'; } catch { return false; }
    };
    run.idempotent = true;
    return run;
  }

  const feedback = async username => {
    if (!feedback.available()) return { ok: false, code: 'NOT_ARMED', noEffect: true };
    const { createFeedbackStore } = require('./account-feedback.cjs');
    return createFeedbackStore({ dataDir: read().dataDir }).purge(username);
  };
  feedback.available = () => {
    try { return typeof read()?.dataDir === 'string' && !!read().dataDir &&
      typeof require('./account-feedback.cjs').createFeedbackStore === 'function'; } catch { return false; }
  };
  feedback.idempotent = true;

  function socialPort() {
    const { createDeleteSocialStep, postPurge } = require('./account-social-purge.cjs');
    const { secretsConfigured } = require('./account-delete-gate.cjs');
    return createDeleteSocialStep({
      enabled: () => process.env.QFEXT_SOCIAL_DELETE === '1' && secretsConfigured(),
      postFriends: op => postPurge('https://127.0.0.1:10084', '/internal/account-delete-purge', op),
      postForum: op => postPurge('http://127.0.0.1:10085', '/api/forum/internal/account-delete-purge', op),
    });
  }
  async function social(...args) {
    if (!social.available()) return { ok: false, code: 'NOT_ARMED', noEffect: true };
    return socialPort()(...args);
  }
  social.available = () => { try { return socialPort().available(); } catch { return false; } };
  social.idempotent = true;

  return {
    'fence-account': missing('ACCOUNT_FENCE_UNAVAILABLE'),
    'revoke-api-keys': store('apiKeyDesk', 'revokeAccount'),
    'revoke-automation': missing('AUTOMATION_CLOSE_UNAVAILABLE'),
    'delete-profile': store('profileCore', 'purgeAccount'),
    'delete-theme': missing('THEME_CLOSE_UNAVAILABLE'),
    'delete-feedback': feedback,
    'delete-unattributed-feedback': missing('FEEDBACK_OWNERSHIP_UNAVAILABLE'),
    'delete-owned-files': store('fileStage', 'purgeAccount'),
    'delete-social': social,
    'clear-registration': missing('REGISTRATION_AUTHORITY_UNAVAILABLE'),
    'clear-freeze-bans': missing('FREEZE_BAN_CLOSE_UNAVAILABLE'),
    'detach-retained': missing('LICENSE_HISTORY_CLOSE_UNAVAILABLE'),
  };
}

module.exports = { createDeleteSteps };
