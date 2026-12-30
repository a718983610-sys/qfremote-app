'use strict';
// Supply side (round10): the provider pieces round7/8/9 left injected --
// readHandle, resolveDeviceScope, readCredentialState, getSettings --
// assembled from the real sources that already exist in this tree. Nothing
// here is a constant-true placeholder (ruling R8-02-PURPOSE-01 clause 5):
// every answer is re-read from its source on every call, and any missing
// or malformed source fails closed (null / false upstream).
//
// Sources (all injected by touch-launcher.cjs composition):
//   readNativeSession(sessionHash)  issuer live-login record (native-prod)
//   authorityPorts                  signed-authority-ports ports
//                                   (clock/resolveVerifiedLogin/
//                                    readBindingPage/readCheckpoint/
//                                    readVerifiedGrant)
//   pins                            authority pins for the verified source
//   usernameForAccountId(accountId) registry reverse map (authority asm)
//   leaDeviceFor(username, deviceId) auth device id -> LEA device id
//   leaBinding(leaDeviceId)         LEA binding ledger record
//   evaluate(username, nowMs, ctx)  license-core evaluate (key state)
//   getSettingsRaw(username)        permission-settings store record, or
//                                   undefined = never touched (registered
//                                   default-all-open); a broken store
//                                   throws and upstream fails closed
//   hostPinFor(leaDeviceId)         pinned host P-256 public key or null
//   allows                          permission-settings allows()
//
// Handle identity: resolveVerifiedLogin mints a NEW loginHandle per call,
// but authority/broker WeakMaps key on handle identity, so readHandle
// caches one wrapper per live session_hash and returns that same object
// across calls. The cache never grants anything by itself: readHandle
// re-validates the issuer live record on every call, resolveDeviceScope
// re-runs the verified-account decision, and readCredentialState (called
// by upstreamPermits on every op) re-checks live login + LEA ownership +
// key state. A dead login evicts the wrapper.
const { createHash, KeyObject } = require('node:crypto');
const { createVerifiedAccountSource } = require('./authority-boundary.cjs');
const { createTouchUpstreamPermits } = require('./touch-upstream-permits.cjs');

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const IDENT = ['account_id', 'login_id', 'login_generation'];
const LIVE_FIELDS = ['token_id', 'subject', 'audience', 'application',
  'channel', 'expires_at_ms', 'proof_key_sha256', ...IDENT];
const sha = v => createHash('sha256').update(v).digest('hex');
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

function createTouchProvider(deps = {}) {
  const {
    readNativeSession, authorityPorts, pins, usernameForAccountId,
    leaDeviceFor, leaBinding, evaluate, getSettingsRaw, hostPinFor,
    allows, nowMs = Date.now,
  } = deps;
  const ports = authorityPorts;
  if (typeof readNativeSession !== 'function' || !isObj(ports) ||
      typeof ports.clock !== 'function' ||
      typeof ports.resolveVerifiedLogin !== 'function' ||
      typeof ports.readBindingPage !== 'function' ||
      typeof ports.readCheckpoint !== 'function' ||
      typeof ports.readVerifiedGrant !== 'function' ||
      !isObj(pins) ||
      typeof usernameForAccountId !== 'function' ||
      typeof leaDeviceFor !== 'function' ||
      typeof leaBinding !== 'function' ||
      typeof evaluate !== 'function' ||
      typeof getSettingsRaw !== 'function' ||
      typeof hostPinFor !== 'function' ||
      typeof allows !== 'function' ||
      typeof nowMs !== 'function') return null;

  const bySession = new Map(); // session_hash -> row
  const meta = new WeakMap();  // wrapper handle -> row
  const MAX_HANDLES = 256;

  function liveRecord(claims) {
    // Same live-login checks as native-gateway current(): the issuer
    // record must attest this exact ticket, proof key and generation.
    if (!isObj(claims) || !HASH_RE.test(claims.session_hash || '') ||
        !HASH_RE.test(claims.token_id || '') ||
        typeof claims.proof_key !== 'string' ||
        !Number.isSafeInteger(claims.issued_at_unix) ||
        !Number.isSafeInteger(claims.expires_at_unix)) return null;
    const nowSec = Math.floor(nowMs() / 1000);
    if (claims.issued_at_unix > nowSec ||
        claims.expires_at_unix <= nowSec) return null;
    let live;
    try { live = readNativeSession(claims.session_hash); } catch { return null; }
    if (!isObj(live) || !LIVE_FIELDS.every(k => k in live)) return null;
    if (live.token_id !== claims.token_id ||
        live.audience !== claims.audience ||
        live.application !== claims.application ||
        live.channel !== claims.channel ||
        !IDENT.every(k => live[k] === claims[k]) ||
        typeof live.subject !== 'string' || !live.subject ||
        live.proof_key_sha256 !==
          sha(Buffer.from(claims.proof_key, 'base64url')) ||
        !Number.isSafeInteger(live.expires_at_ms) ||
        live.expires_at_ms < claims.expires_at_unix * 1000 ||
        live.expires_at_ms <= nowMs()) return null;
    return live;
  }

  function prune() {
    const t = nowMs();
    for (const [hash, row] of bySession) {
      if (row.expiresAtMs <= t) bySession.delete(hash);
    }
  }

  // touch-authenticate readHandle(claims): same wrapper per live login.
  function readHandle(claims) {
    const live = liveRecord(claims);
    if (!live) {
      if (isObj(claims)) bySession.delete(claims.session_hash);
      return null;
    }
    prune();
    const cached = bySession.get(claims.session_hash);
    if (cached && IDENT.every(k => cached[k] === claims[k]) &&
        cached.tokenId === claims.token_id) {
      cached.expiresAtMs = live.expires_at_ms;
      cached.subject = live.subject;
      return cached.wrapper;
    }
    if (bySession.size >= MAX_HANDLES) return null;
    let resolved;
    try {
      resolved = ports.resolveVerifiedLogin(Object.freeze({
        sessionHash: claims.session_hash, subject: live.subject,
        expiresAtMs: live.expires_at_ms,
      }), ports.clock());
    } catch { return null; }
    if (!isObj(resolved) || !isObj(resolved.loginHandle) ||
        !IDENT.every(k => resolved[k] === claims[k])) return null;
    const wrapper = Object.freeze(Object.create(null));
    const row = {
      wrapper, loginHandle: resolved.loginHandle,
      sessionHash: claims.session_hash, tokenId: claims.token_id,
      subject: live.subject, expiresAtMs: live.expires_at_ms,
      account_id: claims.account_id, login_id: claims.login_id,
      login_generation: claims.login_generation,
      proofKeySha256: live.proof_key_sha256,
    };
    bySession.set(claims.session_hash, row);
    meta.set(wrapper, row);
    return wrapper;
  }

  // Re-validate the live login behind a wrapper (per-op upstream check).
  function liveRow(handle) {
    const row = isObj(handle) ? meta.get(handle) : null;
    if (!row || row.expiresAtMs <= nowMs()) return null;
    let live;
    try { live = readNativeSession(row.sessionHash); } catch { return null; }
    if (!isObj(live) || live.token_id !== row.tokenId ||
        !IDENT.every(k => live[k] === row[k]) ||
        live.proof_key_sha256 !== row.proofKeySha256 ||
        !Number.isSafeInteger(live.expires_at_ms) ||
        live.expires_at_ms <= nowMs()) {
      bySession.delete(row.sessionHash);
      return null;
    }
    row.expiresAtMs = live.expires_at_ms;
    return row;
  }

  function ownerLeaDevice(username, deviceId) {
    let leaDeviceId, binding;
    try {
      leaDeviceId = leaDeviceFor(username, deviceId);
      if (typeof leaDeviceId !== 'string' || !leaDeviceId) return null;
      binding = leaBinding(leaDeviceId);
    } catch { return null; }
    if (!isObj(binding) || binding.account_id !== username ||
        binding.state !== 'ACTIVE') return null;
    return leaDeviceId;
  }

  // touch-session-authority resolveDeviceScope(handle, deviceId).
  function resolveDeviceScope(handle, deviceId) {
    try {
      const row = liveRow(handle);
      if (!row || typeof deviceId !== 'string' || !ID_RE.test(deviceId)) {
        return null;
      }
      const username = usernameForAccountId(row.account_id);
      if (typeof username !== 'string' || !ID_RE.test(username)) return null;
      const leaDeviceId = ownerLeaDevice(username, deviceId);
      if (!leaDeviceId) return null;
      const pin = hostPinFor(leaDeviceId);
      const hostPublicKey = pin && pin.hostPublicKey;
      if (!(hostPublicKey instanceof KeyObject) ||
          hostPublicKey.type !== 'public' ||
          hostPublicKey.asymmetricKeyType !== 'ec') return null;
      const jwk = hostPublicKey.export({ format: 'jwk' });
      if (jwk.crv !== 'P-256') return null;
      const hostKey = sha(Buffer.concat([Buffer.from([4]),
        Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
      // Verified-account decision, same composition as native-gateway
      // permission(): signed grant + checkpoint, never client assertion.
      let checkpoint;
      const source = createVerifiedAccountSource(pins, {
        clock: ports.clock,
        readVerifiedGrant: ports.readVerifiedGrant,
        readCheckpoint(...args) {
          checkpoint = ports.readCheckpoint(...args);
          return checkpoint;
        },
      });
      const decision = source.resolve(deviceId, {
        loginHandle: row.loginHandle, channel: 'software',
      });
      if (!decision || decision.ok !== true || !checkpoint) return null;
      const access = decision.verified_access;
      if (!isObj(access) || access.device_id !== deviceId ||
          !IDENT.every(k => access[k] === row[k]) ||
          !Array.isArray(access.capabilities) ||
          access.capabilities.length !== 1 ||
          access.capabilities[0] !== 'ViewDesktop' ||
          !Number.isSafeInteger(access.session_expires_at)) return null;
      const page = ports.readBindingPage(row.loginHandle, null, 32);
      if (!isObj(page) || !IDENT.every(k => page[k] === row[k]) ||
          !Number.isSafeInteger(page.revision) || page.revision <= 0) {
        return null;
      }
      const revision = [checkpoint.mapping_revision,
        checkpoint.license_revision, checkpoint.revocation_sequence,
        page.revision].join('.');
      const expiresAtMs = Math.min(access.session_expires_at * 1000,
        row.expiresAtMs);
      if (expiresAtMs <= nowMs()) return null;
      return Object.freeze({
        account: username, device: deviceId, revision, hostKey,
        hostPublicKey, expiresAtMs,
      });
    } catch {
      return null;
    }
  }

  // touch-upstream-permits readCredentialState(handle, binding): live
  // login + LEA ownership + license key state, re-read on every op.
  // No Pro/threshold judgement is added: evaluate() is the same key-state
  // verdict the login issuer already applies, mapped onto the four flags.
  function readCredentialState(handle, binding) {
    try {
      const row = liveRow(handle);
      if (!row || !isObj(binding) ||
          typeof binding.account !== 'string' ||
          typeof binding.device !== 'string') return null;
      const username = usernameForAccountId(row.account_id);
      if (username !== binding.account) return null;
      const owner = ownerLeaDevice(username, binding.device) !== null;
      const verdict = evaluate(username, nowMs(), { channel: 'software' });
      if (!isObj(verdict) || typeof verdict.allow !== 'boolean') return null;
      const code = typeof verdict.code === 'string' ? verdict.code : '';
      return Object.freeze({
        owner,
        credentialValid: verdict.allow === true,
        expired: code === 'G5' || code === 'G2',
        revoked: code.startsWith('BAN_') || code === 'DEVICE_BANNED',
      });
    } catch {
      return null;
    }
  }

  function getSettings(account) {
    // undefined = user never touched settings -> registered default-all-
    // open inside allows()/normalize(). A throwing store propagates;
    // upstreamPermits turns it into false (settings-off zero-popup path
    // is preserved by the authority precheck, round9 guard).
    return getSettingsRaw(account);
  }

  const upstreamPermits = createTouchUpstreamPermits({
    allows, getSettings, readCredentialState,
  });
  if (!upstreamPermits) return null;

  return Object.freeze({
    readHandle, resolveDeviceScope, readCredentialState, getSettings,
    upstreamPermits,
    // Live wrappers, for the receipt-matcher permits closure in the
    // launcher (binding -> handle lookup). Pruned, never grants alone.
    liveHandles() {
      prune();
      return [...bySession.values()].map(row => row.wrapper);
    },
  });
}

module.exports = { createTouchProvider };
