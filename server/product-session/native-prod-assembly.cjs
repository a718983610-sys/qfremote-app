'use strict';

// Production assembly for the Android native login issuer (A3, 2026-12-21).
//
// This is the composition root the ext service mounts. It does NOT self-
// provision anything: the deployment must supply
//   1. a config JSON file (ids + web asset hash, no secrets),
//   2. the Ed25519 signing key PEM in a 0600 file owned by the service user,
//   3. verifyPassword / evaluateAccount from the existing account system,
//   4. resolveIdentity binding the account to the signed authority login
//      (account_id/login_id/login_generation/session_hash). Without it the
//      gateway cannot resolve the ticket, so assembly refuses to construct
//      rather than issuing tickets that always fail at the gateway.
// The gateway side additionally needs its own provisioned config
// (verifierConfig/replay/fetchSelected/softwareView); gatewayConfig() below
// wires readNativeSession + publicKey from this assembly into that config.
const fs = require('node:fs');
const {createPrivateKey, createPublicKey, createHash} = require('node:crypto');
const {createNativeLoginIssuer, LOGIN_PATH, MARKER_PATH} =
  require('./native-login-issuer.cjs');

const CONFIG_FIELDS = ['gateway', 'issuer', 'deployment', 'origin',
  'webAssetSha256'];

function loadNativeProdConfig(configFile, keyFile) {
  if (typeof configFile !== 'string' || !configFile.startsWith('/') ||
      typeof keyFile !== 'string' || !keyFile.startsWith('/')) {
    throw new Error('native prod config/key paths must be absolute');
  }
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  for (const field of CONFIG_FIELDS) {
    if (typeof config[field] !== 'string' || !config[field]) {
      throw new Error('native prod config missing ' + field);
    }
  }
  const stat = fs.statSync(keyFile);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
    throw new Error('native signing key file must be a regular 0600 file');
  }
  const signingKey = createPrivateKey(fs.readFileSync(keyFile));
  if (signingKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('native signing key must be Ed25519');
  }
  return {config, signingKey};
}

function createNativeProdAssembly({config, signingKey, verifyPassword,
  evaluateAccount, resolveIdentity, revokeSessionIdentity, now} = {}) {
  if (typeof resolveIdentity !== 'function') {
    throw new Error('native prod assembly requires resolveIdentity ' +
      '(signed-authority login binding); refusing unbound tickets');
  }
  if (revokeSessionIdentity !== undefined &&
      typeof revokeSessionIdentity !== 'function') {
    throw new Error('native prod assembly revokeSessionIdentity ' +
      'must be a function when supplied');
  }
  const issuer = createNativeLoginIssuer({
    gateway: config.gateway, issuer: config.issuer,
    deployment: config.deployment, origin: config.origin,
    webAssetSha256: config.webAssetSha256,
    signingKey, verifyPassword, evaluateAccount, resolveIdentity, now,
  });
  const publicKey = createPublicKey(signingKey);

  // Route only the two issuer paths; returns false for everything else so
  // the ext dispatcher falls through to its existing namespaces.
  async function handle(req, res) {
    let pathname;
    try { pathname = new URL(req.url, 'https://placeholder.invalid').pathname; }
    catch { return false; }
    if (pathname !== LOGIN_PATH && pathname !== MARKER_PATH) return false;
    await issuer.handle(req, res);
    return true;
  }

  // Merge the issuer-backed fields into a gateway config provisioned by the
  // deployment (mode/origin/verifierConfig/replay/fetchSelected/softwareView
  // stay the deployment's responsibility and are validated by the gateway).
  function gatewayConfig(rest) {
    return {
      ...rest,
      origin: config.origin,
      issuer: config.issuer,
      deployment: config.deployment,
      publicKey,
      readNativeSession: (sessionHash) => issuer.readNativeSession(sessionHash),
      // Ticket-authenticated self logout (gateway action 'logout'): the
      // gateway verified the signed ticket + device proof before calling.
      // Close the signed-authority login and drop the issuer registry row
      // for exactly that session; the ticket is dead either way once its
      // registry row is gone, so report success when either fence closed.
      revokeNativeSession: (row) => {
        let authorityClosed = false;
        if (revokeSessionIdentity) {
          try { authorityClosed = revokeSessionIdentity(row) === true; }
          catch { authorityClosed = false; }
        }
        const registryClosed =
          issuer.revokeSession(row.session_hash, row.token_id);
        const revoked = authorityClosed || registryClosed;
        if (revoked) {
          // Desensitized observability for the gateway logout action
          // (distinct from the web shim 'logout-revoke' xid path): no
          // ticket/session identifiers, account only as sha256.
          try {
            console.log(JSON.stringify({
              at: new Date().toISOString(),
              ev: 'native-gateway-logout-revoke',
              accountSha256: createHash('sha256')
                .update(String(row.account_id || '')).digest('hex'),
              authorityClosed, registryClosed,
            }));
          } catch { /* logging must never block revocation */ }
        }
        return revoked;
      },
    };
  }

  return Object.freeze({
    issuer, handle, gatewayConfig, publicKey,
    marker: () => issuer.marker(),
    revoke: (loginId) => issuer.revoke(loginId),
    revokeSession: (sessionHash, tokenId) =>
      issuer.revokeSession(sessionHash, tokenId),
    revokeAccount: (username) => issuer.revokeAccount(username),
    config: Object.freeze({...config}),
  });
}

// Env-driven construction for the ext default launcher. Returns null when
// unconfigured (current production behaviour: namespace stays 503) and
// throws on partial/invalid configuration so a misdeployment fails loudly
// at startup instead of silently serving no login.
function nativeProdAssemblyFromEnv(env, deps) {
  const configFile = env.QFR_NATIVE_CONFIG_FILE;
  const keyFile = env.QFR_NATIVE_SIGNING_KEY_FILE;
  if (!configFile && !keyFile) return null;
  if (!configFile || !keyFile) {
    throw new Error('QFR_NATIVE_CONFIG_FILE and ' +
      'QFR_NATIVE_SIGNING_KEY_FILE must be set together');
  }
  const {config, signingKey} = loadNativeProdConfig(configFile, keyFile);
  return createNativeProdAssembly({config, signingKey, ...deps});
}

module.exports = {
  createNativeProdAssembly, loadNativeProdConfig, nativeProdAssemblyFromEnv,
  LOGIN_PATH, MARKER_PATH,
};
