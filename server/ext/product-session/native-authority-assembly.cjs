'use strict';

// Production assembly for the signed authority behind native login (A4).
//
// This is the composition root the A3 issuer assembly was missing. It opens
// the existing local authority (signed login/acl/head projections) with
// operator-provisioned role keys and storage, and supplies:
//   resolveIdentity(username)  account -> authority identity for the issuer
//   fetchSelected(login,access) directory card for an authorized device
//   gatewayRest()              verifierConfig/replay/fetchSelected for the
//                              native gateway (softwareView stays absent
//                              until a QFCore readonly worker is provisioned)
//
// Identity model (existing data, no invented fields):
//   - account: ext account username; ledger subject is a deterministic
//     opaque id translated back to the username for license-core reads.
//   - device ownership: LEA binding ledger (devicesForAccount/getBinding).
//     A LEA binding created after password login is the enrollment+consent
//     evidence; this assembly attests it to the authority as bind events
//     and revokes authority bindings whose LEA binding disappeared or
//     changed epoch. Authority device ids are opaque hashes of LEA ids
//     (LEA ids may contain characters the authority id grammar rejects).
//   - license metadata: revision is a persisted per-account counter that
//     increments when the license fingerprint (keys/bans/pro) changes;
//     observed/valid form a cached <=29s window so one snapshot read sees
//     identical metadata at start and end.
//
// Fail-closed: missing/invalid config, keys, storage or deps throw at
// construction; the ext launcher then keeps the namespace at 503. Nothing
// here auto-provisions keys or storage unless config.bootstrap is true and
// the directories are empty (first deployment only).
const fs = require('node:fs');
const path = require('node:path');
const {createHash, createPrivateKey, createPublicKey, generateKeyPairSync,
  randomBytes, sign} = require('node:crypto');
const {openLocalAuthority} = require('./local-authority.cjs');
const {openNativeReplayGuard} = require('./native-replay-guard.cjs');
const {canon} = require('./local-authority-wire.cjs');

const ACTOR_ROLES = ['registrar', 'authenticator', 'enrollment', 'consent'];
const SINK_ROLES = ['login', 'acl', 'head'];
const ALL_ROLES = [...ACTOR_ROLES, ...SINK_ROLES];
const sha = (x) => createHash('sha256').update(x).digest('hex');
const nowSec = () => Math.floor(Date.now() / 1000);

function requireTrue(v, msg) { if (!v) throw new Error(msg); }
function absDir(p, name) {
  requireTrue(typeof p === 'string' && path.isAbsolute(p) &&
    path.normalize(p) === p, 'native authority config: ' + name +
    ' must be an absolute normalized path');
  return p;
}
function privateFile(file, name) {
  const st = fs.lstatSync(file);
  requireTrue(st.isFile() && !st.isSymbolicLink() && (st.mode & 0o077) === 0,
    'native authority: ' + name + ' must be a regular 0600 file');
}

// Generate any missing role keys into keysDir (0700). Existing files are
// never overwritten. Returns public-key fingerprints only.
function provisionNativeAuthorityKeys(keysDir) {
  absDir(keysDir, 'keysDir');
  fs.mkdirSync(keysDir, {recursive: true, mode: 0o700});
  const out = {};
  for (const role of ALL_ROLES) {
    const file = path.join(keysDir, role + '.pem');
    if (!fs.existsSync(file)) {
      const pair = generateKeyPairSync('ed25519');
      fs.writeFileSync(file,
        pair.privateKey.export({type: 'pkcs8', format: 'pem'}),
        {mode: 0o600, flag: 'wx'});
    }
    privateFile(file, role + ' key');
    const key = createPrivateKey(fs.readFileSync(file));
    requireTrue(key.asymmetricKeyType === 'ed25519',
      'native authority: ' + role + ' key must be Ed25519');
    out[role] = sha(createPublicKey(key)
      .export({type: 'spki', format: 'der'}));
  }
  requireTrue(new Set(Object.values(out)).size === ALL_ROLES.length,
    'native authority: role keys must all be distinct');
  return out;
}

function loadRoleKeys(keysDir) {
  const priv = {}, pub = {}, prints = new Set();
  for (const role of ALL_ROLES) {
    const file = path.join(keysDir, role + '.pem');
    privateFile(file, role + ' key');
    priv[role] = createPrivateKey(fs.readFileSync(file));
    requireTrue(priv[role].asymmetricKeyType === 'ed25519',
      'native authority: ' + role + ' key must be Ed25519');
    pub[role] = createPublicKey(priv[role]);
    prints.add(sha(pub[role].export({type: 'spki', format: 'der'})));
  }
  requireTrue(prints.size === ALL_ROLES.length,
    'native authority: role keys must all be distinct');
  return {priv, pub};
}

function loadNativeAuthorityConfig(configFile) {
  requireTrue(typeof configFile === 'string' && path.isAbsolute(configFile),
    'native authority config path must be absolute');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  for (const f of ['deployment', 'origin', 'issuer']) {
    requireTrue(typeof config[f] === 'string' && config[f],
      'native authority config missing ' + f);
  }
  requireTrue(config.pins && typeof config.pins === 'object',
    'native authority config missing pins');
  for (const f of ['storageRoot', 'stateDir', 'keysDir', 'replayDir']) {
    absDir(config[f], f);
  }
  requireTrue(new Set([config.storageRoot, config.stateDir,
    config.replayDir]).size === 3,
    'native authority: storageRoot/stateDir/replayDir must differ');
  return config;
}

function createNativeAuthorityAssembly(config, deps) {
  requireTrue(deps && typeof deps.listBoundDevices === 'function' &&
    deps.ledger && typeof deps.ledger.activeKeys === 'function' &&
    typeof deps.ledger.activeBansFor === 'function' &&
    typeof deps.ledger.effectiveExpiry === 'function' &&
    typeof deps.ledger.proState === 'function',
    'native authority requires ledger + listBoundDevices deps');
  const deployment = config.deployment;
  const sessionTtlMs = config.sessionTtlMs || 600000;
  requireTrue(Number.isSafeInteger(sessionTtlMs) && sessionTtlMs >= 120000 &&
    sessionTtlMs <= 3600000, 'native authority: bad sessionTtlMs');
  const {priv, pub} = loadRoleKeys(config.keysDir);

  // Registry: username -> authority mapping + device sync state + license
  // revision counter. 0600, atomic replace. Write-ahead for map: the
  // pending record lands before the map event, so a crash mid-map is
  // visible and repairable instead of silently re-mapping.
  fs.mkdirSync(config.stateDir, {recursive: true, mode: 0o700});
  const registryFile = path.join(config.stateDir, 'registry.json');
  let registry = {version: 1, accounts: {}};
  if (fs.existsSync(registryFile)) {
    privateFile(registryFile, 'registry');
    registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
    requireTrue(registry.version === 1 && registry.accounts &&
      typeof registry.accounts === 'object',
      'native authority: bad registry');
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

  // License metadata windows (see header). Fingerprint covers the exact
  // inputs the snapshot qualifies on.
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
    requireTrue(found, 'native authority: unknown account for metadata');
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
    // observedAtMs must be second-aligned: the authority compares it
    // against a whole-second clock and refuses future-dated metadata.
    const observedAtMs = Math.floor(t / 1000) * 1000;
    const meta = {kind: 'isolated', sourceId: config.pins.license,
      revision: rec.license_revision, observedAtMs,
      validUntilMs: observedAtMs + 29000};
    metaCache.set(accountId, {fingerprint, validUntilMs: meta.validUntilMs,
      meta});
    return {...meta};
  }
  // Ledger adapter: authority sees opaque subjects, license-core sees
  // usernames. Unknown subject reads as no entitlement, never as another
  // account.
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

  const sessions = new Map(); // sessionHash -> {user, exp, account_id, login_id}
  const authority = openLocalAuthority({
    deployment, channel: 'software', root: config.storageRoot,
    pins: config.pins,
    keyByRole: Object.fromEntries(ALL_ROLES.map((r) => [r, pub[r]])),
    signers: Object.fromEntries(SINK_ROLES.map((r) =>
      [r, (b) => sign(null, b, priv[r])])),
    readSessionByHash: (h) => {
      const s = sessions.get(h);
      return s ? {user: s.user, exp: s.exp} : null;
    },
    license: {ledger: ledgerAdapter, readMetadata},
  }, {bootstrap: config.bootstrap === true});
  requireTrue(authority,
    'native authority: local authority refused to open (pins/keys/storage)');

  const replay = openNativeReplayGuard(config.replayDir, {
    origin: config.origin, issuer: config.issuer, deployment,
    publicKey: deps.issuerPublicKey,
  }, {bootstrap: config.bootstrap === true});
  requireTrue(replay, 'native authority: replay guard refused to open');

  function apply(action, claims, roles) {
    const event = {schema: 'qfr.authority-event.v1', deployment,
      channel: 'software', op_id: randomBytes(32).toString('hex'),
      at_unix: nowSec(), action, ...claims};
    const serialized = canon(event);
    const signatures = Object.fromEntries(roles.map((r) => [r,
      sign(null, Buffer.from('qfr.authority-source/1\n' + deployment +
        '\n' + r + '\n' + serialized), priv[r]).toString('base64url')]));
    const got = authority.apply(Buffer.from(canon({event, signatures})));
    requireTrue(got && got.ok, 'native authority: ' + action + ' refused');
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
        // login or the remaining devices; it stays out of the directory.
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

  // Projections live 20s; refresh live sessions well inside that window.
  // Each tick also re-syncs LEA bindings for live sessions, so a device
  // bound or unbound after login appears/disappears within one tick
  // instead of only at the next login (unbind must revoke directory and
  // revalidate access for the still-live ticket). Sync runs before
  // refresh: a revoke unpublishes projections, refresh then republishes
  // at the new acl_revision.
  const timer = setInterval(() => {
    const t = Date.now();
    const live = [];
    for (const [hash, s] of sessions) {
      if (s.exp <= t) { sessions.delete(hash); continue; }
      live.push([hash, s]);
    }
    const synced = new Set();
    for (const [, s] of live) {
      if (!s.login_id || synced.has(s.user)) continue;
      synced.add(s.user);
      const rec = registry.accounts[s.user];
      if (!rec || !rec.account_id) continue;
      try { syncDevices(s.user, rec, s.login_id); }
      catch (e) { /* next tick retries */ }
    }
    for (const [hash] of live) {
      try { authority.refresh(hash); } catch (e) { /* next tick retries */ }
    }
  }, 8000);
  timer.unref();

  async function resolveIdentity(username) {
    requireTrue(typeof username === 'string' && username &&
      username.length <= 128, 'native authority: bad username');
    const rec = ensureMapped(username);
    const sessionHash = randomBytes(32).toString('hex');
    const httpExpires = Date.now() + sessionTtlMs;
    sessions.set(sessionHash, {user: username, exp: httpExpires,
      account_id: rec.account_id, login_id: null});
    const prevLoginId = rec.last_login_id || null;
    try {
      const login = apply('login', {
        account_id: rec.account_id,
        mapping_revision: rec.mapping_revision,
        principal_sha256: rec.principal_sha256,
        session_hash: sessionHash,
        subject_sha256: sha(username),
        http_expires_at_ms: httpExpires,
      }, ['authenticator']);
      sessions.get(sessionHash).login_id = login.login_id;
      rec.last_login_id = login.login_id;
      saveRegistry();
      syncDevices(username, rec, login.login_id);
      // A fresh login revokes the previous authority login immediately
      // (old ticket must die now, not at TTL). Logout unpublishes every
      // projection of the account, so it runs before publish below.
      if (prevLoginId && prevLoginId !== login.login_id) {
        try {
          apply('logout', {account_id: rec.account_id,
            login_id: prevLoginId, reason: 'forced_logout'},
            ['authenticator']);
        } catch (e) { /* already inactive; session drop still applies */ }
        for (const [hash, s] of sessions) {
          if (hash !== sessionHash && s.user === username) {
            sessions.delete(hash);
          }
        }
      }
      const published = authority.publish(sessionHash);
      requireTrue(published && published.ok,
        'native authority: publish refused');
      return {account_id: rec.account_id, login_id: login.login_id,
        login_generation: login.login_generation,
        session_hash: sessionHash, http_expires_at_ms: httpExpires};
    } catch (e) {
      sessions.delete(sessionHash);
      throw e;
    }
  }

  async function fetchSelected(login, access) {
    const found = accountById(login.account_id);
    requireTrue(found, 'native authority: unknown account in directory');
    const rec = found.rec.devices[access.device_id];
    requireTrue(rec && rec.active,
      'native authority: device not bound in registry');
    // Re-check the LEA ledger at read time: a binding removed since login
    // must not keep rendering as an owned device.
    const still = (deps.listBoundDevices(found.username) || [])
      .some((b) => b && b.state === 'ACTIVE' &&
        b.deviceId === rec.lea_device_id && (b.epoch || 0) === rec.epoch);
    requireTrue(still, 'native authority: LEA binding no longer active');
    const described = typeof deps.describeDevice === 'function'
      ? deps.describeDevice(rec.lea_device_id) || {} : {};
    const clean = (v, fallback) => typeof v === 'string' && v.trim() &&
      v.length <= 128 && !/[<>\u0000-\u001f\u007f]/.test(v) ? v : fallback;
    return {id: access.device_id,
      name: clean(described.name,
        'QFRemote 设备 ' + access.device_id.slice(-4)),
      platform: clean(described.platform, 'windows'),
      online: described.online === true, busy: false,
      capabilities: ['ViewDesktop']};
  }

  function revokeIdentity(username) {
    const rec = registry.accounts[username];
    if (!rec || !rec.account_id || !rec.last_login_id) return false;
    try {
      apply('logout', {account_id: rec.account_id,
        login_id: rec.last_login_id, reason: 'forced_logout'},
        ['authenticator']);
    } catch (e) { /* already inactive; session drop below still applies */ }
    for (const [hash, s] of sessions) {
      if (s.user === username) sessions.delete(hash);
    }
    return true;
  }

  function gatewayRest() {
    return {mode: config.mode || 'production',
      verifierConfig: authority.verifierConfig, replay, fetchSelected,
      softwareView: undefined};
  }

  // Round10 touch supply: read-only registry projections for
  // touch-provider.cjs. Username/LEA mapping only -- no authority state
  // is exposed and nothing here grants access by itself.
  const touchSupply = Object.freeze({
    usernameForAccountId(accountId) {
      const found = accountById(accountId);
      return found ? found.username : null;
    },
    leaDeviceFor(username, deviceId) {
      const rec = registry.accounts[username];
      const dev = rec && rec.devices ? rec.devices[deviceId] : null;
      return dev && dev.active && typeof dev.lea_device_id === 'string'
        ? dev.lea_device_id : null;
    },
  });
  return Object.freeze({resolveIdentity, fetchSelected, revokeIdentity,
    gatewayRest, authority, touchSupply,
    publicFingerprints: Object.freeze(Object.fromEntries(ALL_ROLES.map(
      (r) => [r, sha(pub[r].export({type: 'spki', format: 'der'}))]))),
    close() { clearInterval(timer); replay.close(); authority.close(); }});
}

function nativeAuthorityFromEnv(env, deps) {
  const configFile = env.QFR_NATIVE_AUTHORITY_CONFIG_FILE;
  if (!configFile) return null;
  return createNativeAuthorityAssembly(
    loadNativeAuthorityConfig(configFile), deps);
}

module.exports = {createNativeAuthorityAssembly, loadNativeAuthorityConfig,
  nativeAuthorityFromEnv, provisionNativeAuthorityKeys, ALL_ROLES};
