'use strict';
// Candidate supply side for the touch sessionAuthority / hostOwnerFor ports
// that server.js L2348-2366 and round6 touch5-assembly.cjs require but nobody
// supplies today (launcher passes undefined, so no broker is ever created).
//
// Lifecycle owned here, per authenticated handle (WeakMap identity, same
// convention as server.js touch ports):
//   open(handle, {deviceId, scopes})
//     -> resolveDeviceScope(handle, deviceId)   [injected, server-owned]
//     -> createConsentOwner({hostPublicKey, binding, current, retireView})
//        [host-control-consent.cjs, injected factory]
//     -> consentDriverFor(owner, binding).request(scope) per scope
//        [round6 host-consent-prompt driver: host prompt + P-256 sign]
//     -> only scopes whose signed decision is 'allow' are granted
//   current(handle) / permits(handle, scope, expected) / hostOwnerFor(handle)
//     -> the exact shapes requireHostControl(upstream, ownerFor, onRetire)
//        consumes; permits re-checks binding identity, grant set, consent
//        owner, upstream account/device authorization and expiry on every
//        call. Nothing is cached as "once allowed, always allowed".
//   close(handle)
//     -> drops the binding and invalidates the consent owner. Invalidating
//        fires the consent module's retireView and requireHostControl's
//        onRetire, which is what clears server.js's per-handle broker cache
//        (server.js L2353-2365 returns the previous port otherwise, so a
//        reopened session would resurrect a closed broker). Touch close and
//        view retirement therefore share fate by design of the consent
//        module; the assembly's retireView must retire both.
//
// Binding contract (resolves the round6 scope-mapping gap):
//   { account, device, session, revision, hostKey }
//   revision := the native gateway access_revision string
//   ("mapping.license.revocation.directory", see native-gateway scope());
//   the Dart access int is only the local序号 of that exact string
//   (QfrSoftwareNativePort.revisionIds). session := server-minted UUID for
//   this touch session only; it is an identifier, not a credential -- every
//   op still needs the signed ticket proof plus permits() below.
//   hostKey := sha256 of the host P-256 public point, as pinned by
//   host-control-consent verifyShape.
//
// Fail-closed: any missing injected piece -> factory returns null; any
// malformed scope resolution, unknown scope, denied/absent consent or
// expired grant -> open returns null / permits false. No default allow, no
// remembered consent across sessions (a reopen mints a new session id, so
// the old consent owner can never match the new binding).
//
// Consent-prompt guard (round9, closes round8 residual gap 3; ruling
// R8-02-PURPOSE-01 scheme B makes the identity ticket able to *attempt*
// open, so open must not be a popup cannon):
//   1. Upstream precheck BEFORE any prompt: scopes the user's API
//      permission settings / key state already refuse are never prompted;
//      if none pass, open returns null with zero host popups. This is a
//      precheck only -- permits() still re-checks upstream on every op.
//   2. Prompt-bearing opens are rate-limited per account+device
//      (default 5 per 60 s sliding window); excess returns null, no prompt.
//   3. A prompt round that grants nothing (deny / revoke / no receipt)
//      starts a per account+device cooldown (default 30 s) with no new
//      prompts. An allow clears the cooldown. This bounds popup fatigue
//      from a held identity ticket without adding any判定门槛: the limits
//      only throttle *asking the host again*, never grant anything.
//   4. Concurrent identical opens from the same handle coalesce into one
//      prompt round (double-tap / client retry); a concurrent open for
//      the same account+device from a different handle is refused while a
//      prompt round is in flight instead of stacking a second popup --
//      the caller may retry after it settles (grant is per-session, so
//      sharing one prompt's grant across handles is deliberately not done).
// Guard numbers are injectable via deps.consentGuard for tests/tuning;
// malformed values fall back to the defaults above.
const { randomUUID } = require('node:crypto');

const SCOPES = new Set(['input', 'clipboard:read-host', 'clipboard:write-host']);
const REVISION_RE = /^[1-9][0-9]*\.[1-9][0-9]*\.(?:0|[1-9][0-9]*)\.[1-9][0-9]*$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const BINDING_FIELDS = ['account', 'device', 'session', 'revision', 'hostKey'];
const sameBinding = (a, b) => !!a && !!b && BINDING_FIELDS.every(k => a[k] === b[k]);
// host-control-consent grants live 120 s from accept(); the exact accept
// instant stays inside that module, so expiresAtMs here is a client hint
// capped by the resolved session expiry. permits() below re-checks the
// owner's own expiry on every call and is the authority.
const CONSENT_GRANT_MS = 120000;
const GUARD_DEFAULTS = Object.freeze({
  maxPromptOpens: 5, windowMs: 60000, denyCooldownMs: 30000,
});
const guardNum = (v, d) =>
  (Number.isSafeInteger(v) && v > 0 ? v : d);

function createTouchSessionAuthority(deps = {}) {
  const {
    resolveDeviceScope, createConsentOwner, consentDriverFor,
    upstreamPermits, onRetire, now = Date.now, mintSession = randomUUID,
    consentGuard = {},
  } = deps;
  const guard = {
    maxPromptOpens: guardNum(consentGuard?.maxPromptOpens,
      GUARD_DEFAULTS.maxPromptOpens),
    windowMs: guardNum(consentGuard?.windowMs, GUARD_DEFAULTS.windowMs),
    denyCooldownMs: guardNum(consentGuard?.denyCooldownMs,
      GUARD_DEFAULTS.denyCooldownMs),
  };
  if (typeof resolveDeviceScope !== 'function' ||
      typeof createConsentOwner !== 'function' ||
      typeof consentDriverFor !== 'function' ||
      typeof upstreamPermits !== 'function' ||
      typeof onRetire !== 'function' ||
      typeof now !== 'function' || typeof mintSession !== 'function') {
    return null;
  }
  const sessions = new WeakMap();
  // Prompt guard state, keyed account\0device (survives handle churn, so
  // re-login does not reset the popup budget). Entries are pruned lazily.
  const promptBudget = new Map();
  const prompting = new Set();       // account\0device with a live prompt
  const inflightByHandle = new WeakMap(); // handle -> Map(key -> Promise)
  const budgetKey = (account, device) => account + '\0' + device;
  function budgetFor(key) {
    let b = promptBudget.get(key);
    if (!b) { b = { times: [], cooldownUntil: 0 }; promptBudget.set(key, b); }
    const t = now();
    b.times = b.times.filter(x => t - x < guard.windowMs);
    if (b.times.length === 0 && b.cooldownUntil <= t) {
      promptBudget.delete(key);
      return { times: [], cooldownUntil: 0, fresh: true };
    }
    return b;
  }

  function live(handle) {
    const row = sessions.get(handle);
    if (!row || row.closed) return null;
    if (now() >= row.expiresAtMs) {
      close(handle);
      return null;
    }
    return row;
  }

  function close(handle) {
    const row = sessions.get(handle);
    if (!row) return;
    sessions.delete(handle);
    if (row.closed) return;
    row.closed = true;
    row.granted.clear();
    // Owner invalidation is the revocation path: consent module clears its
    // grants, notifies requireHostControl listeners (server.js onRetire
    // closes and un-caches the broker) and calls retireView.
    try { row.owner?.invalidate(); } catch { /* already retired */ }
  }

  function open(handle, request = {}) {
    if (!handle || typeof handle !== 'object') return Promise.resolve(null);
    const { deviceId, scopes } = request;
    if (typeof deviceId === 'string' && Array.isArray(scopes)) {
      let per = inflightByHandle.get(handle);
      if (!per) { per = new Map(); inflightByHandle.set(handle, per); }
      const key = deviceId + '\0' + [...scopes].sort().join(',');
      const existing = per.get(key);
      if (existing) return existing;
      const pending = openOnce(handle, request)
        .finally(() => { if (per.get(key) === pending) per.delete(key); });
      per.set(key, pending);
      return pending;
    }
    return openOnce(handle, request);
  }

  async function openOnce(handle, request = {}) {
    const { deviceId, scopes } = request;
    if (typeof deviceId !== 'string' || !ID_RE.test(deviceId) ||
        !Array.isArray(scopes) || scopes.length === 0 ||
        scopes.length > SCOPES.size ||
        new Set(scopes).size !== scopes.length ||
        !scopes.every(s => SCOPES.has(s))) return null;
    // One touch session per handle: reopening replaces (and revokes) the old.
    if (sessions.has(handle)) close(handle);

    let resolved;
    try { resolved = await resolveDeviceScope(handle, deviceId); }
    catch { return null; }
    if (!resolved || typeof resolved !== 'object' ||
        typeof resolved.account !== 'string' || !ID_RE.test(resolved.account) ||
        resolved.device !== deviceId ||
        typeof resolved.revision !== 'string' ||
        resolved.revision.length > 67 || !REVISION_RE.test(resolved.revision) ||
        typeof resolved.hostKey !== 'string' ||
        !/^[a-f0-9]{64}$/.test(resolved.hostKey) ||
        !resolved.hostPublicKey ||
        !Number.isSafeInteger(resolved.expiresAtMs) ||
        resolved.expiresAtMs <= now()) return null;

    const session = mintSession();
    if (typeof session !== 'string' || session.length === 0 ||
        session.length > 256) return null;
    const binding = Object.freeze({
      account: resolved.account,
      device: resolved.device,
      session,
      revision: resolved.revision,
      hostKey: resolved.hostKey,
    });
    // Upstream precheck: never prompt for scopes the user's settings /
    // key state already refuse (round8 gap 3). Throwing upstream = refuse.
    const promptScopes = scopes.filter(scope => {
      try { return upstreamPermits(handle, scope, binding) === true; }
      catch { return false; }
    });
    if (promptScopes.length === 0) return null;
    // Prompt guard admission (rate limit + deny cooldown + one live
    // prompt round per account+device). Refusal here shows no popup.
    const key = budgetKey(binding.account, binding.device);
    if (prompting.has(key)) return null;
    const budget = budgetFor(key);
    if (now() < budget.cooldownUntil ||
        budget.times.length >= guard.maxPromptOpens) return null;
    budget.times.push(now());
    promptBudget.set(key, budget);
    prompting.add(key);
    try {
      return await promptAndGrant(handle, binding, resolved, promptScopes,
        key, budget);
    } finally {
      prompting.delete(key);
    }
  }

  async function promptAndGrant(handle, binding, resolved, scopes, key,
      budget) {
    const row = {
      binding,
      owner: null,
      granted: new Set(),
      expiresAtMs: Math.min(resolved.expiresAtMs, now() + CONSENT_GRANT_MS),
      closed: false,
    };
    let owner;
    try {
      owner = createConsentOwner({
        hostPublicKey: resolved.hostPublicKey,
        binding,
        // Consent module re-reads current() on every valid() check; it must
        // see this exact binding while the session lives and nothing after.
        current: () => (sessions.get(handle) === row && !row.closed &&
          now() < row.expiresAtMs ? binding : null),
        retireView: bind => {
          // Consent-side close (revoke / expiry / invalidate) retires this
          // row even when close() was not the caller.
          row.closed = true;
          row.granted.clear();
          try { onRetire(bind); } catch { /* retired */ }
        },
      });
    } catch { owner = null; }
    if (!owner || typeof owner.prepare !== 'function' ||
        typeof owner.accept !== 'function' ||
        typeof owner.permits !== 'function' ||
        typeof owner.invalidate !== 'function') return null;
    row.owner = owner;
    // Publish before consent so owner.current() can validate during
    // prepare/accept; granted stays empty until a signed allow lands, so
    // permits() is false throughout the prompt.
    sessions.set(handle, row);

    let driver;
    try { driver = consentDriverFor(owner, binding); }
    catch { driver = null; }
    if (!driver || typeof driver.request !== 'function') {
      close(handle);
      return null;
    }
    let sawReceipt = false;
    for (const scope of scopes) {
      let receipt = null;
      try { receipt = await driver.request(scope); } catch { receipt = null; }
      // A concurrent close/replace during the host prompt retires this row;
      // a late allow must not resurrect it.
      if (sessions.get(handle) !== row || row.closed) return null;
      if (receipt) sawReceipt = true;
      if (receipt && receipt.scope === scope && receipt.decision === 'allow') {
        row.granted.add(scope);
      }
      // deny / revoke / no receipt: scope simply not granted. A signed
      // revoke (or deny of an already-granted scope) closes the owner
      // inside the consent module, which retires this row via onRetire;
      // the loop then stops granting further scopes.
      if (row.closed) {
        if (sawReceipt) budget.cooldownUntil = now() + guard.denyCooldownMs;
        return null;
      }
    }
    if (row.granted.size === 0 || now() >= row.expiresAtMs ||
        ![...row.granted].every(scope => {
          try { return owner.permits(scope, binding) === true; }
          catch { return false; }
        })) {
      // Host was asked and granted nothing: cool down before asking again.
      if (sawReceipt) budget.cooldownUntil = now() + guard.denyCooldownMs;
      close(handle);
      return null;
    }
    budget.cooldownUntil = 0;
    return Object.freeze({
      binding: Object.freeze({
        account: binding.account, device: binding.device,
        session: binding.session, revision: binding.revision,
      }),
      grantedScopes: Object.freeze([...row.granted]),
      expiresAtMs: row.expiresAtMs,
    });
  }

  return Object.freeze({
    open,
    close,
    current(handle) {
      if (!handle || typeof handle !== 'object') return null;
      const row = live(handle);
      return row ? row.binding : null;
    },
    hostOwnerFor(handle) {
      if (!handle || typeof handle !== 'object') return null;
      const row = live(handle);
      return row ? row.owner : null;
    },
    permits(handle, scope, expected) {
      if (!handle || typeof handle !== 'object' || !SCOPES.has(scope)) {
        return false;
      }
      const row = live(handle);
      if (!row || !sameBinding(expected, row.binding) ||
          !row.granted.has(scope)) return false;
      try {
        return row.owner.permits(scope, row.binding) === true &&
          upstreamPermits(handle, scope, row.binding) === true;
      } catch { return false; }
    },
  });
}

module.exports = {
  createTouchSessionAuthority, TOUCH_SCOPES: [...SCOPES], GUARD_DEFAULTS,
};
