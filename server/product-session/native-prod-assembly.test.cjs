'use strict';
// Synthetic full chain for the A3 production assembly:
//   POST native-login (issuer) -> ticket -> native gateway directory -> revoke.
// The signed-authority fixture mirrors native-gateway.test.cjs; the account,
// password check and entitlement are synthetic. No production data, no mail.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');
const HTTPS = require('node:https');
const {createHash, generateKeyPairSync, randomBytes, sign} = require('node:crypto');
const {openLocalAuthority} = require('./local-authority.cjs');
const {createLicenseCore} = require('../ext/license-core.js');
const {openNativeReplayGuard} = require('./native-replay-guard.cjs');
const {createNativeProdAssembly, loadNativeProdConfig} =
  require('./native-prod-assembly.cjs');

const DEPLOY = 'native-isolated-test', ISSUER = 'operator-native-idp';
const sha = (x) => createHash('sha256').update(x).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const now = () => Math.floor(Date.now() / 1000);
const canonical = (v) => v && typeof v === 'object'
  ? '{' + Object.keys(v).sort().map((k) =>
      JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}'
  : JSON.stringify(v);

test('assembly refuses unbound identity and loose key files', () => {
  const keys = generateKeyPairSync('ed25519');
  const config = {gateway: 'g1', issuer: ISSUER, deployment: DEPLOY,
    origin: 'https://app.qfremote.top', webAssetSha256: 'a'.repeat(64)};
  assert.throws(() => createNativeProdAssembly({config,
    signingKey: keys.privateKey, verifyPassword: async () => true,
    evaluateAccount: async () => ({allow: true})}), /resolveIdentity/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-a3-key-'));
  try {
    const cfgFile = path.join(root, 'config.json');
    const keyFile = path.join(root, 'key.pem');
    fs.writeFileSync(cfgFile, JSON.stringify(config));
    fs.writeFileSync(keyFile,
      keys.privateKey.export({type: 'pkcs8', format: 'pem'}), {mode: 0o644});
    fs.chmodSync(keyFile, 0o644); // Make this negative case independent of umask.
    assert.throws(() => loadNativeProdConfig(cfgFile, keyFile), /0600/);
    fs.chmodSync(keyFile, 0o600);
    assert.equal(loadNativeProdConfig(cfgFile, keyFile).config.gateway, 'g1');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('synthetic account: login ticket -> gateway directory -> revoke closes',
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-a3-chain-'));
    const state = path.join(root, 'native-id'), repo = path.join(root, 'qual'),
      replay = path.join(root, 'replay');
    for (const d of [state, repo, replay]) fs.mkdirSync(d, {mode: 0o700});
    fs.writeFileSync(path.join(repo, 'state.json'),
      JSON.stringify({version: 1, accounts: {}, keys: {}, keyStrHashes: {}}),
      {mode: 0o600});
    const ledger = createLicenseCore({dir: repo,
      mirrorFile: path.join(root, 'no-mirror'), clock: () => Date.now()});
    const serviceTime = now();
    const roles = ['registrar', 'authenticator', 'enrollment', 'consent',
      'login', 'acl', 'head'];
    const keys = Object.fromEntries([...roles, 'audience'].map((role) =>
      [role, generateKeyPairSync('ed25519')]));
    const pins = {kind: 'isolated', coordinator: 'native-head',
      mapping: 'native-login', login: 'native-login', binding: 'native-acl',
      revocation: 'native-acl', license: 'native-license'};
    const meta = {kind: 'isolated', sourceId: pins.license, revision: 4,
      observedAtMs: serviceTime * 1000, validUntilMs: (serviceTime + 29) * 1000};
    const username = 'alice001', sessionHash = nonce();
    const softwareSessions = new Map([[sessionHash,
      {user: username, exp: (now() + 180) * 1000}]]);
    const authority = openLocalAuthority({deployment: DEPLOY,
      channel: 'software', root: state, pins,
      keyByRole: Object.fromEntries(roles.map((r) => [r, keys[r].publicKey])),
      signers: Object.fromEntries(['login', 'acl', 'head'].map((r) =>
        [r, (b) => sign(null, b, keys[r].privateKey)])),
      readSessionByHash: (h) => softwareSessions.get(h),
      license: {ledger, readMetadata: () => ({...meta})}}, {bootstrap: true});
    assert.ok(authority);
    const apply = (action, claims, signRoles) => {
      const event = {schema: 'qfr.authority-event.v1', deployment: DEPLOY,
        channel: 'software', op_id: nonce(), at_unix: now(), action, ...claims};
      const serialized = canonical(event);
      const signatures = Object.fromEntries(signRoles.map((r) => [r,
        sign(null, Buffer.from(
          'qfr.authority-source/1\n' + DEPLOY + '\n' + r + '\n' + serialized),
          keys[r].privateKey).toString('base64url')]));
      const got = authority.apply(
        Buffer.from(canonical({event, signatures})));
      assert.equal(got.ok, true, action);
      return got.value;
    };
    // Authority identity for the synthetic account (map + login + bind).
    const subject = 'legacy-license-key-a3';
    ledger.registerSuccess(subject, '', '', serviceTime * 1000);
    ledger.activateKey(
      ledger.issueKey(subject, 'd7', 'paid', serviceTime * 1000),
      serviceTime * 1000);
    ledger.save();
    const principal = nonce();
    const httpExpires = (now() + 180) * 1000;
    const mapped = apply('map', {principal_sha256: principal,
      ledger_subject: subject, review_sha256: nonce(),
      origin: 'verified_registration', expected_mapping_revision: 0},
      ['registrar']);
    const login = apply('login', {...mapped, principal_sha256: principal,
      session_hash: sessionHash, http_expires_at_ms: httpExpires,
      subject_sha256: sha(username)}, ['authenticator']);
    apply('bind', {...mapped, login_id: login.login_id, device_id: 'a3-host',
      device_class: 'pc', key_fingerprint: nonce(),
      expected_binding_revision: 0, possession_sha256: nonce(),
      consent_sha256: nonce(), purpose: 'qfcore_owner_view'},
      ['enrollment', 'consent']);
    assert.ok(authority.publish(sessionHash).ok);

    // TLS loopback + ext server with assembly + gateway wired together.
    const tlsKey = path.join(root, 'tls-key.pem'),
      tlsCert = path.join(root, 'tls-cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt',
      'ec_paramgen_curve:P-256', '-nodes', '-days', '1', '-subj',
      '/CN=loopback-native-fixture', '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', tlsKey, '-out', tlsCert], {stdio: 'ignore'});
    const tls = {key: fs.readFileSync(tlsKey), cert: fs.readFileSync(tlsCert)};
    const dispatch = {};
    const srv = HTTPS.createServer(tls,
      (req, res) => dispatch.ext.emit('request', req, res));
    srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
    const origin = 'https://127.0.0.1:' + srv.address().port;
    const assembly = createNativeProdAssembly({
      config: {gateway: 'qfr-native-gateway-test', issuer: ISSUER,
        deployment: DEPLOY, origin, webAssetSha256: 'b'.repeat(64)},
      signingKey: keys.audience.privateKey,
      verifyPassword: async (u, p) => u === username && p === 'synthetic-pw',
      evaluateAccount: async (u) => ({allow: u === username}),
      resolveIdentity: async (u) => u === username ? {
        account_id: mapped.account_id, login_id: login.login_id,
        login_generation: login.login_generation, session_hash: sessionHash,
        http_expires_at_ms: httpExpires,
      } : null,
    });
    const guard = openNativeReplayGuard(replay,
      {origin, issuer: ISSUER, deployment: DEPLOY,
        publicKey: keys.audience.publicKey}, {bootstrap: true});
    assert.ok(guard);
    const gatewayConfig = assembly.gatewayConfig({mode: 'isolated',
      verifierConfig: authority.verifierConfig, replay: guard,
      fetchSelected: async (loginRow, access) => ({id: access.device_id,
        name: '合成设备', platform: 'test-fixture', online: true, busy: false,
        capabilities: ['ViewDesktop']})});
    const env = {QFEXT_NO_LISTEN: '1', QFEXT_DATA_DIR: root, QFLIC_DIR: repo,
      QFEXT_DIR: root, QFEXT_MC_DATA_DIR: root,
      QFEXT_DB_FILE: path.join(root, 'mesh-unavailable'),
      QFEXT_APPEALS_FILE: path.join(root, 'appeals.json'),
      QFEXT_ASSISTANT_TOKEN_FILE: path.join(root, 'absent-a.txt'),
      QFEXT_OWNER_TOKEN_FILE: path.join(root, 'absent-o.txt')};
    const previous = Object.fromEntries(
      Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    const mod = require.resolve('../ext/server.js');
    delete require.cache[mod];
    try {
      dispatch.ext = require(mod).createExtServer(
        undefined, gatewayConfig, undefined, assembly);
    } finally {
      delete require.cache[mod];
      for (const [k, v] of Object.entries(previous)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    t.after(() => { srv.closeAllConnections(); srv.close(); guard.close();
      authority.close(); fs.rmSync(root, {recursive: true, force: true}); });

    const call = (method, pathname, headers, body) => new Promise(
      (resolve, reject) => {
        const req = HTTPS.request({hostname: '127.0.0.1',
          port: srv.address().port, path: pathname, method,
          headers, ca: tls.cert, agent: false}, (res) => {
          const chunks = [];
          res.on('data', (b) => chunks.push(b));
          res.on('end', () => resolve({status: res.statusCode,
            text: Buffer.concat(chunks).toString()}));
        });
        req.on('error', reject);
        req.end(body);
      });

    // Marker: hash-pinnable canonical bytes.
    const markerRes = await call('GET',
      '/license/api/qfcore/native-marker/v1', {}, '');
    assert.equal(markerRes.status, 200);
    assert.equal(sha(Buffer.from(markerRes.text)), assembly.marker().sha256);

    // Login: wrong password and right password.
    const proofKeys = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
    const proofSpki = proofKeys.publicKey.export({type: 'spki', format: 'der'});
    const loginBody = (password) => JSON.stringify({username, password,
      proofKey: proofSpki.toString('base64url'), application: 'android'});
    const bad = await call('POST', '/license/api/qfcore/native-login/v1',
      {'content-type': 'application/json'}, loginBody('wrong'));
    assert.equal(bad.status, 401);
    const good = await call('POST', '/license/api/qfcore/native-login/v1',
      {'content-type': 'application/json'}, loginBody('synthetic-pw'));
    assert.equal(good.status, 200, good.text);
    const ticket = JSON.parse(good.text).compactTicket;
    assert.ok(ticket);

    // Gateway directory with the issued ticket + device proof.
    const directory = async () => {
      const body = canonical({action: 'directory'});
      const sentNonce = nonce(), stamp = now();
      const signed = Buffer.from(['qfr.native-request/1', origin,
        '/license/api/qfcore/native/v1', 'POST', sha(ticket), sha(body),
        sentNonce, stamp, ''].join('\n'));
      const proof = sign('sha256', signed,
        {key: proofKeys.privateKey, dsaEncoding: 'ieee-p1363'})
        .toString('base64url');
      return call('POST', '/license/api/qfcore/native/v1', {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        authorization: 'QFRNative1 ' + ticket,
        'x-qfr-native-proof': ['v1', sentNonce, stamp, proof].join('.'),
      }, body);
    };
    const page = await directory();
    assert.equal(page.status, 200, page.text);
    assert.deepEqual(JSON.parse(page.text).devices.map((d) => d.id),
      ['a3-host']);

    // Revocation closes the live session: same ticket now refused.
    assert.equal(assembly.revokeAccount(username), 1);
    const after = await directory();
    assert.equal(after.status, 401, after.text);
  });
