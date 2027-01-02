'use strict';

// Production assembly for the signed authority behind the browser (web)
// product gateway: POST /license/api/qfcore/{directory,signin-status,
// session,view}. This is the web counterpart of native-authority-assembly
// (channel 'software'); the browser gateway was never assembled because the
// ext launcher passed productConfig=undefined.
//
// Identity model (existing data, no invented fields):
//   - session: the ext site session itself. The gateway hands us
//     sha256(qfr_ext cookie value) plus {subject, expiresAtMs} read from the
//     ext session table; the authority login is bound to that exact hash and
//     expiry, lazily on first use, and dies with the ext session. No new
//     credential is minted and no body-sourced identity is trusted.
//   - device ownership: LEA binding ledger (devicesForAccount/getBinding),
//     attested to the authority as bind/revoke events exactly like the
//     native assembly; authority device ids are opaque hashes of LEA ids.
//   - license metadata: persisted per-account revision counter over the
//     license fingerprint, cached <=29s window (same as native).
//   - directory card fields: name/platform/online come from the caller's
//     describeDevice (ext presence observations); absent data falls back to
//     a generic name and online=false, never an invented online state.
//
// Honest limits, by construction:
//   - openReadonly is supplied only when the caller wires a real frame
//     source (deps.openReadonly, the LEA bridge frame path in ext). Without
//     it /view answers 503 QFCORE_SESSION_UNAVAILABLE. No frames are faked.
//   - /session stays the gateway's honest preflight failure (503
//     QFCORE_SESSION_UNAVAILABLE after auth checks); no desktop-session
//     service exists yet.
//   - Trusted ingress: ext sits behind nginx on loopback, so a loopback
//     socket alone proves nothing. verifyHttpsPeer additionally requires the
//     per-deployment ingress secret header that only nginx injects (nginx
//     must strip any client-supplied copy). Without the secret file the
//     assembly refuses to build and the namespace stays 503.
//
// Fail-closed: missing/invalid config, keys, storage or deps throw at
// construction; the ext launcher then keeps the namespace at 503. Nothing
// auto-provisions keys or storage unless config.bootstrap is true and the
// directories are empty (first deployment only).
const fs = require('node:fs');
const path = require('node:path');
const {createHash, createPrivateKey, createPublicKey, randomBytes, sign,
  timingSafeEqual} = require('node:crypto');
const {openLocalAuthority} = require('./local-authority.cjs');
const {createSignedAuthorityPorts} = require('./signed-authority-ports.cjs');
const {canon} = require('./local-authority-wire.cjs');
const {provisionNativeAuthorityKeys, ALL_ROLES} =
  require('./native-authority-assembly.cjs');

const ACTOR_ROLES = ['registrar', 'authenticator', 'enrollment', 'consent'];
const SINK_ROLES = ['login', 'acl', 'head'];
const INGRESS_HEADER = 'x-qfr-ingress';
const sha = (x) => createHash('sha256').update(x).digest('hex');
const nowSec = () => Math.floor(Date.now() / 1000);

function requireTrue(v, msg) { if (!v) throw new Error(msg); }
function absDir(p, name) {
  requireTrue(typeof p === 'string' && path.isAbsolute(p) &&
    path.normalize(p) === p, 'web authority config: ' + name +
    ' must be an absolute normalized path');
  return p;
}
function privateFile(file, name) {
  const st = fs.lstatSync(file);
  requireTrue(st.isFile() && !st.isSymbolicLink() && (st.mode & 0o077) === 0,
    'web authority: ' + name + ' must be a regular 0600 file');
}

function loadRoleKeys(keysDir) {
  const priv = {}, pub = {}, prints = new Set();
  for (const role of ALL_ROLES) {
    const file = path.join(keysDir, role + '.pem');
    privateFile(file, role + ' key');
    priv[role] = createPrivateKey(fs.readFileSync(file));
    requireTrue(priv[role].asymmetricKeyType === 'ed25519',
      'web authority: ' + role + ' key must be Ed25519');
    pub[role] = createPublicKey(priv[role]);
    prints.add(sha(pub[role].export({type: 'spki', format: 'der'})));
  }
  requireTrue(prints.size === ALL_ROLES.length,
    'web authority: role keys must all be distinct');
  return {priv, pub};
}

function loadWebAuthorityConfig(configFile) {
  requireTrue(typeof configFile === 'string' && path.isAbsolute(configFile),
    'web authority config path must be absolute');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  for (const f of ['deployment', 'origin']) {
    requireTrue(typeof config[f] === 'string' && config[f],
      'web authority config missing ' + f);
  }
  requireTrue(config.origin.startsWith('https://') &&
    URL.canParse(config.origin) &&
    new URL(config.origin).origin === config.origin,
    'web authority config: origin must be a bare https origin');
  requireTrue(config.pins && typeof config.pins === 'object',
    'web authority config missing pins');
  for (const f of ['storageRoot', 'stateDir', 'keysDir']) absDir(config[f], f);
  requireTrue(new Set([config.storageRoot, config.stateDir]).size === 2,
    'web authority: storageRoot/stateDir must differ');
  requireTrue(typeof config.ingressSecretFile === 'string' &&
    path.isAbsolute(config.ingressSecretFile),
    'web authority config missing ingressSecretFile');
  return config;
}

function createWebAuthorityAssembly(config, deps) {
  requireTrue(deps && typeof deps.listBoundDevices === 'function' &&
    typeof deps.readSessionByHash === 'function' &&
    deps.ledger && typeof deps.ledger.activeKeys === 'function' &&
    typeof deps.ledger.activeBansFor === 'function' &&
    typeof deps.ledger.effectiveExpiry === 'function' &&
    typeof deps.ledger.proState === 'function',
    'web authority requires ledger + listBoundDevices + readSessionByHash');
  const deployment = config.deployment;
  privateFile(config.ingressSecretFile, 'ingress secret');
  const ingressSecret = fs.readFileSync(config.ingressSecretFile, 'utf8').trim();
  requireTrue(/^[A-Za-z0-9_-]{32,256}$/.test(ingressSecret),
    'web authority: ingress secret must be 32-256 url-safe chars');
  const {priv, pub} = loadRoleKeys(config.keysDir);

  // Registry: username -> authority mapping + device sync state + license
  // revision counter. 0600, atomic replace, write-ahead pending record.
  fs.mkdirSync(config.stateDir, {recursive: true, mode: 0o700});
  const registryFile = path.join(config.stateDir, 'registry.json');
  let registry = {version: 1, accounts: {}};
  if (fs.existsSync(registryFile)) {
    privateFile(registryFile, 'registry');
    registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
    requireTrue(registry.version === 1 && registry.accounts &&
      typeof registry.accounts === 'object', 'web authority: bad registry');
  }
  function saveRegistry() {
    const tmp = registryFile + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(registry), {mode: 0o600});
    fs.renameSync(tmp, registryFile);
  }
  const subjectFor = (username) =>
    'qfs_' + sha('qfr.ledger-subject/1\n' + deployment + '\n' + username)
      .slice(0, 32);
  const principalFor = (username) =>
    sha('qfr.principal/1\n' + deployment + '\n' + username);
  const deviceIdFor = (leaDeviceId) =>
    'qfd_' + sha('qfr.device/1\n' + deployment + '\n' + leaDeviceId)
      .slice(0, 32);
  function accountById(accountId) {
    for (const [username, rec] of Object.entries(registry.accounts)) {
      if (rec.account_id === accountId) return {username, rec};
    }
    return null;
  }
  function usernameForSubject(subject) {
    for (const [username, rec] of Object.entries(registry.accounts)) {
      if (rec.ledger_subject === subject) return username;
    }
    return null;
  }

  // License metadata windows (same contract as the native assembly).
  const metaCache = new Map();
  function licenseFingerprint(username) {
    const when = Date.now();
    return sha(canon({
      keys: deps.ledger.activeKeys(username, when).map((r) => ({
        id: r.id, lifecycle: r.lifecycle, plan: r.plan, source: r.source,
        webEntitled: r.webEntitled === true,
        expiresBaseMs: r.expiresBaseMs || 0,
        activatedAt: r.activatedAt || 0})),
      bans: deps.ledger.activeBansFor(username, when).length,
      pro: deps.ledger.proState(username, when),
    }));
  }
  function readMetadata(accountId) {
    const found = accountById(accountId);
    requireTrue(found, 'web authority: unknown account for metadata');
    const {username, rec} = found;
    const fingerprint = licenseFingerprint(username);
    const cached = metaCache.get(accountId);
    const t = Date.now();
    if (cached && cached.fingerprint === fingerprint &&
        cached.validUntilMs - t >= 25000) return {...cached.meta};
    if (rec.license_fingerprint !== fingerprint) {
      rec.license_revision = (rec.license_revision || 0) + 1;
      rec.license_fingerprint = fingerprint;
      saveRegistry();
    }
    const observedAtMs = Math.floor(t / 1000) * 1000;
    const meta = {kind: 'isolated', sourceId: config.pins.license,
      revision: rec.license_revision, observedAtMs,
      validUntilMs: observedAtMs + 29000};
    metaCache.set(accountId, {fingerprint, validUntilMs: meta.validUntilMs,
      meta});
    return {...meta};
  }
  const ledgerAdapter = Object.freeze({
    activeKeys(subject, when) {
      const u = usernameForSubject(subject);
      return u ? deps.ledger.activeKeys(u, when) : [];
    },
    activeBansFor(subject, when) {
      const u = usernameForSubject(subject);
      return u ? deps.ledger.activeBansFor(u, when) : [true];
    },
    effectiveExpiry(row, when) {
      return deps.ledger.effectiveExpiry(row, when);
    },
    proState(subject, when) {
      const u = usernameForSubject(subject);
      return u ? deps.ledger.proState(u, when)
        : {proActive: false, permanent: false, proUntil: null,
           pcMax: 2, mobileMax: 2};
    },
  });

  const authority = openLocalAuthority({
    deployment, channel: 'web', root: config.storageRoot,
    pins: config.pins,
    keyByRole: Object.fromEntries(ALL_ROLES.map((r) => [r, pub[r]])),
    signers: Object.fromEntries(SINK_ROLES.map((r) =>
      [r, (b) => sign(null, b, priv[r])])),
    readSessionByHash: (h) => {
      const s = deps.readSessionByHash(h);
      return s ? {user: s.user, exp: s.exp} : null;
    },
    license: {ledger: ledgerAdapter, readMetadata},
  }, {bootstrap: config.bootstrap === true});
  requireTrue(authority,
    'web authority: local authority refused to open (pins/keys/storage)');
  const signed = createSignedAuthorityPorts(authority.verifierConfig);
  requireTrue(signed, 'web authority: signed ports refused to build');

  function apply(action, claims, roles) {
    const event = {schema: 'qfr.authority-event.v1', deployment,
      channel: 'web', op_id: randomBytes(32).toString('hex'),
      at_unix: nowSec(), action, ...claims};
    const serialized = canon(event);
    const signatures = Object.fromEntries(roles.map((r) => [r,
      sign(null, Buffer.from('qfr.authority-source/1\n' + deployment +
        '\n' + r + '\n' + serialized), priv[r]).toString('base64url')]));
    const got = authority.apply(Buffer.from(canon({event, signatures})));
    requireTrue(got && got.ok, 'web authority: ' + action + ' refused');
    return got.value;
  }

  function ensureMapped(username) {
    let rec = registry.accounts[username];
    if (rec && rec.account_id) return rec;
    if (!rec) {
      rec = {principal_sha256: principalFor(username),
        ledger_subject: subjectFor(username), account_id: null,
        mapping_revision: 0, devices: {}, license_revision: 0,
        license_fingerprint: null, state: 'pending-map'};
      registry.accounts[username] = rec;
      saveRegistry();
    }
    const mapped = apply('map', {
      principal_sha256: rec.principal_sha256,
      ledger_subject: rec.ledger_subject,
      review_sha256: sha('qfr.map-review/1\n' + deployment + '\n' +
        username),
      origin: 'verified_registration', expected_mapping_revision: 0,
    }, ['registrar']);
    rec.account_id = mapped.account_id;
    rec.mapping_revision = mapped.mapping_revision;
    rec.state = 'mapped';
    saveRegistry();
    return rec;
  }

  function syncDevices(username, rec, loginId) {
    const desired = new Map();
    for (const b of deps.listBoundDevices(username) || []) {
      if (b && b.state === 'ACTIVE' && typeof b.deviceId === 'string' &&
          b.deviceId) {
        desired.set(deviceIdFor(b.deviceId),
          {leaDeviceId: b.deviceId, epoch: b.epoch || 0});
      }
    }
    const errors = [];
    for (const [authId, want] of desired) {
      const cur = rec.devices[authId];
      try {
        if (cur && cur.active && cur.epoch === want.epoch) continue;
        let expected = cur ? cur.binding_revision : 0;
        if (cur && cur.active && cur.epoch !== want.epoch) {
          const revoked = apply('revoke', {account_id: rec.account_id,
            device_id: authId, expected_binding_revision: expected,
            reason: 'owner_request'}, ['enrollment']);
          expected = revoked.binding_revision;
          cur.active = false; cur.binding_revision = expected;
          saveRegistry();
        }
        const bound = apply('bind', {
          account_id: rec.account_id,
          mapping_revision: rec.mapping_revision, login_id: loginId,
          device_id: authId, device_class: 'pc',
          key_fingerprint: sha('qfr.device-key/1\n' + authId),
          expected_binding_revision: expected,
          possession_sha256: sha('qfr.lea-possession/1\n' + authId + '\n' +
            want.epoch + '\n' + expected),
          consent_sha256: sha('qfr.lea-consent/1\n' + authId + '\n' +
            want.epoch + '\n' + expected),
          purpose: 'qfcore_owner_view',
        }, ['enrollment', 'consent']);
        rec.devices[authId] = {lea_device_id: want.leaDeviceId,
          epoch: want.epoch, binding_revision: bound.binding_revision,
          active: true};
        saveRegistry();
      } catch (e) {
        // One unbindable device (e.g. over license quota) must not block
        // the directory or the remaining devices.
        errors.push(authId);
        if (typeof deps.onSyncError === 'function') {
          deps.onSyncError(authId, e);
        }
      }
    }
    for (const [authId, cur] of Object.entries(rec.devices)) {
      if (!cur.active || desired.has(authId)) continue;
      try {
        const revoked = apply('revoke', {account_id: rec.account_id,
          device_id: authId,
          expected_binding_revision: cur.binding_revision,
          reason: 'owner_request'}, ['enrollment']);
        cur.active = false;
        cur.binding_revision = revoked.binding_revision;
        saveRegistry();
      } catch (e) { errors.push(authId); }
    }
    return errors;
  }

  // ext session hash -> {username, exp, login_id, syncedAtMs}
  const live = new Map();
  function ensureLogin(ref) {
    const session = deps.readSessionByHash(ref.sessionHash);
    requireTrue(session && session.user === ref.subject &&
      session.exp === ref.expiresAtMs && session.exp > Date.now(),
      'web authority: ext session no longer live');
    const username = session.user;
    const cached = live.get(ref.sessionHash);
    if (cached && cached.username === username &&
        cached.exp === ref.expiresAtMs) {
      // Re-sync at most every 5s so LEA bind/unbind shows up promptly
      // without a ledger walk on every directory read.
      if (Date.now() - cached.syncedAtMs >= 5000) {
        const rec = registry.accounts[username];
        if (rec && rec.account_id) {
          syncDevices(username, rec, cached.login_id);
          cached.syncedAtMs = Date.now();
        }
      }
      const refreshed = authority.refresh(ref.sessionHash);
      requireTrue(refreshed && refreshed.ok,
        'web authority: projection refresh refused');
      return cached;
    }
    const rec = ensureMapped(username);
    const login = apply('login', {
      account_id: rec.account_id,
      mapping_revision: rec.mapping_revision,
      principal_sha256: rec.principal_sha256,
      session_hash: ref.sessionHash,
      subject_sha256: sha(username),
      http_expires_at_ms: ref.expiresAtMs,
    }, ['authenticator']);
    rec.last_login_id = login.login_id;
    saveRegistry();
    syncDevices(username, rec, login.login_id);
    const published = authority.publish(ref.sessionHash);
    requireTrue(published && published.ok,
      'web authority: publish refused');
    const entry = {username, exp: ref.expiresAtMs,
      login_id: login.login_id, syncedAtMs: Date.now()};
    live.set(ref.sessionHash, entry);
    return entry;
  }

  // Projections live 20s; refresh live sessions well inside that window and
  // drop sessions the ext table no longer holds (logout/expiry).
  const timer = setInterval(() => {
    const t = Date.now();
    for (const [hash, entry] of live) {
      const session = deps.readSessionByHash(hash);
      if (!session || session.exp <= t || session.user !== entry.username) {
        live.delete(hash);
        continue;
      }
      try { authority.refresh(hash); } catch (e) { /* next tick retries */ }
    }
  }, 8000);
  timer.unref();

  // The browser gateway passes the opaque loginHandle, not the login
  // record; remember which account each handle was minted for.
  const handleAccounts = new WeakMap();
  async function fetchSelected(loginHandle, access) {
    const accountId = loginHandle && typeof loginHandle === 'object'
      ? handleAccounts.get(loginHandle) : null;
    const found = accountId ? accountById(accountId) : null;
    requireTrue(found, 'web authority: unknown account in directory');
    const rec = found.rec.devices[access.device_id];
    requireTrue(rec && rec.active,
      'web authority: device not bound in registry');
    // Re-check the LEA ledger at read time: a binding removed since login
    // must not keep rendering as an owned device.
    const still = (deps.listBoundDevices(found.username) || [])
      .some((b) => b && b.state === 'ACTIVE' &&
        b.deviceId === rec.lea_device_id && (b.epoch || 0) === rec.epoch);
    requireTrue(still, 'web authority: LEA binding no longer active');
    const described = typeof deps.describeDevice === 'function'
      ? deps.describeDevice(found.username, rec.lea_device_id) || {} : {};
    const clean = (v, fallback) => typeof v === 'string' && v.trim() &&
      v.length <= 128 && !/[<>\u0000-\u001f\u007f]/.test(v) ? v : fallback;
    return {id: access.device_id,
      name: clean(described.name,
        'QFRemote 设备 ' + access.device_id.slice(-4)),
      platform: clean(described.platform, 'windows'),
      online: described.online === true, busy: false,
      capabilities: ['ViewDesktop']};
  }

  function verifyHttpsPeer(socket, req) {
    if (!socket || !['127.0.0.1', '::1', '::ffff:127.0.0.1']
        .includes(socket.remoteAddress)) return false;
    const presented = req && req.headersDistinct &&
      req.headersDistinct[INGRESS_HEADER];
    if (!presented || presented.length !== 1) return false;
    const a = Buffer.from(presented[0]);
    const b = Buffer.from(ingressSecret);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // Readonly view opener for the gateway. Identity/access were already
  // verified by the gateway against the signed authority; here the opaque
  // authority device id is mapped back to the LEA device through the
  // registry and the LEA binding is re-checked at open time, exactly like
  // fetchSelected. The caller's frame source receives only the account
  // name, the LEA device id, the gateway-decided channel and the abort
  // signal -- never a credential or a caller-supplied route.
  async function openReadonly(identity, access, ctx) {
    const accountId = identity && identity.loginHandle &&
        typeof identity.loginHandle === 'object'
      ? handleAccounts.get(identity.loginHandle) : null;
    const found = accountId ? accountById(accountId) : null;
    requireTrue(found, 'web authority: unknown account in view');
    const rec = found.rec.devices[access.device_id];
    requireTrue(rec && rec.active,
      'web authority: device not bound in registry');
    const still = (deps.listBoundDevices(found.username) || [])
      .some((b) => b && b.state === 'ACTIVE' &&
        b.deviceId === rec.lea_device_id && (b.epoch || 0) === rec.epoch);
    requireTrue(still, 'web authority: LEA binding no longer active');
    return deps.openReadonly({username: found.username,
      leaDeviceId: rec.lea_device_id,
      channel: ctx && ctx.channel === 'video' ? 'video' : 'snapshot',
      signal: ctx && ctx.signal});
  }

  function gatewayConfig() {
    return {
      origin: config.origin,
      signinStatus: true,
      pins: signed.pins,
      verifyHttpsPeer,
      // Real frame source only when wired by the caller; otherwise /view
      // stays an honest 503 QFCORE_SESSION_UNAVAILABLE.
      ...(typeof deps.openReadonly === 'function' ? {openReadonly} : {}),
      ports: Object.freeze({
        ...signed.ports,
        resolveVerifiedLogin(ref, now) {
          try { ensureLogin(ref); } catch (e) { return null; }
          const resolved = signed.ports.resolveVerifiedLogin(ref, now);
          if (resolved && resolved.loginHandle) {
            handleAccounts.set(resolved.loginHandle, resolved.account_id);
          }
          return resolved;
        },
        fetchSelected,
      }),
    };
  }

  function revokeIdentity(username) {
    const rec = registry.accounts[username];
    if (!rec || !rec.account_id || !rec.last_login_id) return false;
    try {
      apply('logout', {account_id: rec.account_id,
        login_id: rec.last_login_id, reason: 'forced_logout'},
        ['authenticator']);
    } catch (e) { /* already inactive; session drop below still applies */ }
    for (const [hash, entry] of live) {
      if (entry.username === username) live.delete(hash);
    }
    return true;
  }

  return Object.freeze({gatewayConfig, fetchSelected, revokeIdentity,
    authority,
    publicFingerprints: Object.freeze(Object.fromEntries(ALL_ROLES.map(
      (r) => [r, sha(pub[r].export({type: 'spki', format: 'der'}))]))),
    close() { clearInterval(timer); authority.close(); }});
}

function webAuthorityFromEnv(env, deps) {
  const configFile = env.QFR_WEB_AUTHORITY_CONFIG_FILE;
  if (!configFile) return null;
  return createWebAuthorityAssembly(loadWebAuthorityConfig(configFile), deps);
}

module.exports = {createWebAuthorityAssembly, loadWebAuthorityConfig,
  webAuthorityFromEnv, provisionWebAuthorityKeys: provisionNativeAuthorityKeys,
  INGRESS_HEADER};
