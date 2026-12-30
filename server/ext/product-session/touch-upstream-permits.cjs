'use strict';
// Candidate upstreamPermits(handle, scope, binding) for
// touch-session-authority.cjs, per ruling R8-02-PURPOSE-01 (scheme B:
// identity-only ticket + host consent + this dynamic check).
//
// This is where the user's permission rules live, and nowhere else:
//   - No判定门槛: no Pro/review/threshold check is added here. Login is
//     enough to attempt; authorization is the user's own settings.
//   - Permissions are the API permission settings (permission-settings.js
//     allows()): master + input/clipboard items, DEFAULT ALL OPEN, user
//     can switch any item off and permits() re-checks on every op, so
//     switching off stops control immediately (no 90-second ticket lag).
//   - 一切绑钥: readCredentialState(handle, binding) must be supplied by
//     gateway/key composition and report the bound credential's live
//     state {owner, credentialValid, expired, revoked}. It must never be
//     derived from client assertions. Revoked/expired key or non-owner
//     fails closed here even while a consent grant is still live.
//   - Host consent is NOT replaced by this module: authority.permits()
//     requires consent grant AND this check on every call.
//
// Fail-closed: any missing injected piece -> factory returns null (the
// assembly then stays view-only); unknown scope, missing credential
// state, or a throwing dependency -> false. Settings may be undefined
// for a user who never touched them: allows()/normalize() then apply
// the default-all-open settings, which is the registered default, not
// a silent allow for a broken store (a throwing getSettings is false).
const SCOPE_ITEM = Object.freeze({
  'input': 'input',
  'clipboard:read-host': 'clipboard',
  'clipboard:write-host': 'clipboard',
});

function createTouchUpstreamPermits(deps = {}) {
  const { allows, getSettings, readCredentialState } = deps;
  if (typeof allows !== 'function' ||
      typeof getSettings !== 'function' ||
      typeof readCredentialState !== 'function') return null;

  return function upstreamPermits(handle, scope, binding) {
    try {
      const item = SCOPE_ITEM[scope];
      if (!item || !handle || typeof handle !== 'object' ||
          !binding || typeof binding.account !== 'string' ||
          binding.account.length === 0) return false;
      const ctx = readCredentialState(handle, binding);
      if (!ctx || typeof ctx !== 'object') return false;
      const raw = getSettings(binding.account);
      // Accept either the settings object itself or a {settings} record
      // (permission-settings createStore().get shape).
      const settings = raw && typeof raw === 'object' &&
        'settings' in raw ? raw.settings : raw;
      const verdict = allows(settings, item, {
        owner: ctx.owner === true,
        credentialValid: ctx.credentialValid === true,
        expired: ctx.expired === true,
        revoked: ctx.revoked === true,
      });
      return !!verdict && verdict.ok === true;
    } catch {
      return false;
    }
  };
}

module.exports = { createTouchUpstreamPermits, SCOPE_ITEM };
