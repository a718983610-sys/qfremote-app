'use strict';

// Native login issuer (isolated candidate, NOT wired into production).
//
// This is the missing "formal login provider" for the Android native entry:
// it verifies the existing QFRemote account password through an injected
// verifyPassword (production wiring passes verifyAccountPassword from
// server/ext/server.js) plus an injected entitlement evaluation, then issues
// the short-lived Ed25519 ticket that server/product-session/native-wire.cjs
// and the Android QfrSoftwareNativePort already verify. It also keeps the
// live-session registry the native gateway reads via readNativeSession().
//
// Nothing here self-provisions keys or reads production data. Composition
// must inject: an Ed25519 signing key (private, server-side only), the
// issuer/deployment identifiers pinned into the app build, and the account
// checks. Without those, construction throws and no ticket can be issued.
const {createHash, randomBytes, sign, createPublicKey, KeyObject} = require('node:crypto');
const {canon, checkId, requireTrue} = require('./local-authority-wire.cjs');
const {AUDIENCE} = require('./native-wire.cjs');

const LOGIN_PATH = '/license/api/qfcore/native-login/v1';
const MARKER_PATH = '/license/api/qfcore/native-marker/v1';
const CLAIMS_SCHEMA = 'qfr.native-session.v1';
const MARKER_SCHEMA = 'qfr.product-session.v1';
const MARKER_CAPABILITY = 'qfr.readonly.rgba.v1';
const APPS = new Set(['windows', 'android', 'ios', 'ipados']);
const MAX_TTL_SEC = 90;
const sha256hex = (x) => createHash('sha256').update(x).digest('hex');
const b64url = (buf) => Buffer.from(buf).toString('base64url');

function validProofKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  let wire;
  try { wire = Buffer.from(value, 'base64url'); } catch { return null; }
  if (wire.length !== 91 || wire.toString('base64url') !== value) return null;
  try {
    const key = createPublicKey({key: wire, format: 'der', type: 'spki'});
    if (key.asymmetricKeyType !== 'ec' ||
        key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
        !key.export({type: 'spki', format: 'der'}).equals(wire)) return null;
  } catch { return null; }
  return wire;
}

function createNativeLoginIssuer(cfg) {
  const {
    issuer, deployment, origin, gateway, webAssetSha256,
    signingKey, verifyPassword, evaluateAccount,
    ttlSec = MAX_TTL_SEC, now = () => Math.floor(Date.now() / 1000),
  } = cfg || {};
  checkId(issuer); checkId(deployment); checkId(gateway);
  requireTrue(!/^fixture-/i.test(issuer) && !/^fixture-/i.test(deployment));
  requireTrue(typeof origin === 'string' && new URL(origin).origin === origin &&
    origin.startsWith('https://'));
  requireTrue(/^[a-f0-9]{64}$/.test(webAssetSha256 || ''));
  requireTrue(signingKey instanceof KeyObject && signingKey.type === 'private' &&
    signingKey.asymmetricKeyType === 'ed25519');
  requireTrue(typeof verifyPassword === 'function' &&
    typeof evaluateAccount === 'function');
  requireTrue(Number.isSafeInteger(ttlSec) && ttlSec > 0 && ttlSec <= MAX_TTL_SEC);

  const publicSpki = createPublicKey(signingKey)
    .export({type: 'spki', format: 'der'});
  const markerBytes = Buffer.from(canon({
    schema: MARKER_SCHEMA, capability: MARKER_CAPABILITY,
    gateway, authority: issuer, assetSha256: webAssetSha256,
  }));
  const sessions = new Map(); // session_hash -> live record
  const generations = new Map(); // account_id -> last login_generation
  const attempts = new Map(); // username -> {count, windowStart}
  const MAX_ATTEMPTS = 10, WINDOW_SEC = 300;

  function prune() {
    const t = now();
    for (const [hash, rec] of sessions) {
      if (rec.expires_at_ms <= t * 1000) sessions.delete(hash);
    }
  }

  function rateLimited(username) {
    const t = now();
    const row = attempts.get(username);
    if (!row || t - row.windowStart >= WINDOW_SEC) {
      attempts.set(username, {count: 1, windowStart: t});
      return false;
    }
    row.count += 1;
    return row.count > MAX_ATTEMPTS;
  }

  // Marker the app pins by SHA-256 at build time (markerSha256 define).
  function marker() {
    return {
      bytes: markerBytes,
      sha256: sha256hex(markerBytes),
      issuerPublicKeySpkiB64url: b64url(publicSpki),
    };
  }

  async function issue(input) {
    const username = String(input?.username || '').trim().toLowerCase();
    const password = String(input?.password || '');
    const application = String(input?.application || 'android');
    const proofWire = validProofKey(input?.proofKey);
    // One generic failure for every rejection: no account-existence oracle.
    const fail = () => { throw Object.assign(new Error('native login rejected'), {code: 'NATIVE_LOGIN_REJECTED'}); };
    if (!username || username.length > 128 || !password || password.length > 512 ||
        !APPS.has(application) || !proofWire) fail();
    if (rateLimited(username)) fail();
    let ok = false;
    try { ok = await verifyPassword(username, password); } catch { ok = false; }
    if (!ok) fail();
    let verdict = null;
    try { verdict = await evaluateAccount(username); } catch { verdict = null; }
    if (!verdict || verdict.allow !== true) fail();

    prune();
    const accountId = 'acct-' + sha256hex('qfr-account\0' + username).slice(0, 32);
    const generation = (generations.get(accountId) || 0) + 1;
    generations.set(accountId, generation);
    const issued = now();
    const expires = issued + ttlSec;
    const claims = {
      schema: CLAIMS_SCHEMA, audience: AUDIENCE, issuer, deployment, origin,
      channel: 'software', purpose: 'readonly', application,
      token_id: sha256hex(randomBytes(32)),
      session_hash: sha256hex(randomBytes(32)),
      account_id: accountId,
      login_id: 'login-' + randomBytes(16).toString('hex'),
      login_generation: generation,
      issued_at_unix: issued, expires_at_unix: expires,
      proof_key: b64url(proofWire),
    };
    const payload = Buffer.from(canon(claims));
    const signature = sign(null,
      Buffer.concat([Buffer.from('qfr.native-session/1\n'), payload]), signingKey);
    const compactTicket = b64url(payload) + '.' + b64url(signature);
    sessions.set(claims.session_hash, {
      token_id: claims.token_id, subject: username, audience: AUDIENCE,
      application, channel: 'software', expires_at_ms: expires * 1000,
      proof_key_sha256: sha256hex(proofWire),
      account_id: accountId, login_id: claims.login_id,
      login_generation: generation,
    });
    return {compactTicket, expiresAtUnix: expires, loginId: claims.login_id};
  }

  // Shape required by native-gateway.cjs LIVE_FIELDS. Returns null when the
  // session is unknown, expired or revoked (gateway then fails closed).
  function readNativeSession(sessionHash) {
    prune();
    const rec = sessions.get(sessionHash);
    return rec ? {...rec} : null;
  }

  function revoke(loginId) {
    let removed = 0;
    for (const [hash, rec] of sessions) {
      if (rec.login_id === loginId) { sessions.delete(hash); removed += 1; }
    }
    return removed;
  }

  function revokeAccount(username) {
    const accountId = 'acct-' + sha256hex(
      'qfr-account\0' + String(username || '').trim().toLowerCase()).slice(0, 32);
    let removed = 0;
    for (const [hash, rec] of sessions) {
      if (rec.account_id === accountId) { sessions.delete(hash); removed += 1; }
    }
    return removed;
  }

  // HTTP surface for composition to mount behind direct TLS, same transport
  // discipline as the native gateway (no cookies, no CORS, no redirects).
  async function handle(req, res) {
    const send = (status, body, type = 'application/json') => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      res.writeHead(status, {'content-type': type, 'content-length': bytes.length,
        'cache-control': 'no-store, private'});
      res.end(bytes);
    };
    try {
      const url = new URL(req.url, 'https://placeholder.invalid');
      if (req.method === 'GET' && url.pathname === MARKER_PATH) {
        return send(200, markerBytes);
      }
      if (req.method !== 'POST' || url.pathname !== LOGIN_PATH) {
        return send(404, {ok: false, code: 'NOT_FOUND'});
      }
      if (req.headers.cookie || req.headers.origin || req.headers.referer) {
        return send(403, {ok: false, code: 'NATIVE_LOGIN_REJECTED'});
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) return send(413, {ok: false, code: 'BODY_TOO_LARGE'});
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return send(400, {ok: false, code: 'BAD_REQUEST'}); }
      const issued = await issue(input);
      return send(200, {ok: true, compactTicket: issued.compactTicket,
        expiresAtUnix: issued.expiresAtUnix});
    } catch (e) {
      if (e && e.code === 'NATIVE_LOGIN_REJECTED') {
        return send(401, {ok: false, code: 'NATIVE_LOGIN_REJECTED'});
      }
      return send(503, {ok: false, code: 'NATIVE_LOGIN_UNAVAILABLE'});
    }
  }

  return Object.freeze({
    marker, issue, readNativeSession, revoke, revokeAccount, handle,
    issuer, deployment, gateway, origin,
  });
}

module.exports = {createNativeLoginIssuer, LOGIN_PATH, MARKER_PATH};
