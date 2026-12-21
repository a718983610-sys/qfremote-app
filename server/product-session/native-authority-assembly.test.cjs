'use strict';
// Synthetic full chain for the A4 authority assembly:
//   provision keys -> resolveIdentity (map/login/bind/publish from a fake
//   LEA binding ledger) -> native-login ticket -> gateway directory ->
//   revalidate (first-frame precheck) -> view (no softwareView provisioned:
//   must refuse, not fake frames) -> revoke -> directory refused.
// Username is email-shaped and the LEA device id contains '$' on purpose:
// both must be translated to authority-grammar ids. No production data.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');
const HTTPS = require('node:https');
const {createHash, generateKeyPairSync, randomBytes, sign} =
  require('node:crypto');
const {createLicenseCore} = require('../ext/license-core.js');
const {createNativeProdAssembly} = require('./native-prod-assembly.cjs');
const {createNativeAuthorityAssembly, nativeAuthorityFromEnv,
  provisionNativeAuthorityKeys} = require('./native-authority-assembly.cjs');

const DEPLOY = 'native-a4-test', ISSUER = 'qfr-native-issuer-test';
const sha = (x) => createHash('sha256').update(x).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const now = () => Math.floor(Date.now() / 1000);
const canonical = (v) => v && typeof v === 'object'
  ? '{' + Object.keys(v).sort().map((k) =>
      JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}'
  : JSON.stringify(v);

test('unconfigured env is null; missing keys fail closed', () => {
  assert.equal(nativeAuthorityFromEnv({}, {}), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-a4-fail-'));
  try {
    const config = {deployment: DEPLOY, origin: 'https://127.0.0.1:1',
      issuer: ISSUER, mode: 'isolated',
      pins: {kind: 'isolated', coordinator: 'native-head',
        mapping: 'native-login', login: 'native-login',
        binding: 'native-acl', revocation: 'native-acl',
        license: 'native-license'},
      storageRoot: path.join(root, 'storage'),
      stateDir: path.join(root, 'state'), keysDir: path.join(root, 'keys'),
      replayDir: path.join(root, 'replay'), bootstrap: true};
    assert.throws(() => createNativeAuthorityAssembly(config, {
      ledger: {activeKeys: () => [], activeBansFor: () => [],
        effectiveExpiry: () => 0,
        proState: () => ({proActive: false, permanent: false,
          proUntil: null, pcMax: 2, mobileMax: 2})},
      listBoundDevices: () => [],
      issuerPublicKey: generateKeyPairSync('ed25519').publicKey,
    }), /0600|ENOENT/);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('synthetic: login -> directory -> revalidate -> view refused -> revoke',
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-a4-chain-'));
    for (const d of ['storage', 'state', 'keys', 'replay', 'lic']) {
      fs.mkdirSync(path.join(root, d), {mode: 0o700});
    }
    fs.writeFileSync(path.join(root, 'lic', 'state.json'),
      JSON.stringify({version: 1, accounts: {}, keys: {}, keyStrHashes: {}}),
      {mode: 0o600});
    const ledger = createLicenseCore({dir: path.join(root, 'lic'),
      mirrorFile: path.join(root, 'no-mirror'), clock: () => Date.now()});
    const username = 'alice@example.com';
    const leaDeviceId = 'rmV1knGeks5JWpFQ$yGSYBnk$RUBk4KIG6VSRVhCUs';
    ledger.registerSuccess(username, '', '', Date.now());
    ledger.activateKey(
      ledger.issueKey(username, 'd7', 'paid', Date.now()), Date.now());
    ledger.save();
    let bindings = [{deviceId: leaDeviceId, epoch: 3, state: 'ACTIVE'}];

    const prints = provisionNativeAuthorityKeys(path.join(root, 'keys'));
    assert.equal(new Set(Object.values(prints)).size, 7);
    // Provisioning is idempotent and never overwrites.
    assert.deepEqual(provisionNativeAuthorityKeys(path.join(root, 'keys')),
      prints);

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

    const issuerKeys = generateKeyPairSync('ed25519');
    const authorityAssembly = createNativeAuthorityAssembly({
      deployment: DEPLOY, origin, issuer: ISSUER, mode: 'isolated',
      pins: {kind: 'isolated', coordinator: 'native-head',
        mapping: 'native-login', login: 'native-login',
        binding: 'native-acl', revocation: 'native-acl',
        license: 'native-license'},
      storageRoot: path.join(root, 'storage'),
      stateDir: path.join(root, 'state'), keysDir: path.join(root, 'keys'),
      replayDir: path.join(root, 'replay'), bootstrap: true,
    }, {ledger, listBoundDevices: () => bindings,
      describeDevice: () => ({name: '合成主机', platform: 'windows',
        online: true}),
      issuerPublicKey: issuerKeys.publicKey});
    const assembly = createNativeProdAssembly({
      config: {gateway: 'qfr-native-gateway-test', issuer: ISSUER,
        deployment: DEPLOY, origin, webAssetSha256: 'b'.repeat(64)},
      signingKey: issuerKeys.privateKey,
      verifyPassword: async (u, p) => u === username && p === 'synthetic-pw',
      evaluateAccount: async (u) => ({allow: u === username}),
      resolveIdentity: (u) => authorityAssembly.resolveIdentity(u),
    });
    const gatewayConfig = assembly.gatewayConfig(
      authorityAssembly.gatewayRest());

    const env = {QFEXT_NO_LISTEN: '1', QFEXT_DATA_DIR: root,
      QFLIC_DIR: path.join(root, 'lic'), QFEXT_DIR: root,
      QFEXT_MC_DATA_DIR: root,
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
    t.after(() => { srv.closeAllConnections(); srv.close();
      authorityAssembly.close();
      fs.rmSync(root, {recursive: true, force: true}); });

    const call = (method, pathname, headers, body) => new Promise(
      (resolve, reject) => {
        const req = HTTPS.request({hostname: '127.0.0.1',
          port: srv.address().port, path: pathname, method, headers,
          ca: tls.cert, agent: false}, (res) => {
          const chunks = [];
          res.on('data', (b) => chunks.push(b));
          res.on('end', () => resolve({status: res.statusCode,
            text: Buffer.concat(chunks).toString()}));
        });
        req.on('error', reject);
        req.end(body);
      });

    const proofKeys = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
    const proofSpki = proofKeys.publicKey.export({type: 'spki', format: 'der'});
    const login = await call('POST', '/license/api/qfcore/native-login/v1',
      {'content-type': 'application/json'}, JSON.stringify({username,
        password: 'synthetic-pw',
        proofKey: proofSpki.toString('base64url'), application: 'android'}));
    assert.equal(login.status, 200, login.text);
    const ticket = JSON.parse(login.text).compactTicket;
    assert.ok(ticket);

    const nativeCall = (actionObj) => {
      const body = canonical(actionObj);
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

    const page = await nativeCall({action: 'directory'});
    assert.equal(page.status, 200, page.text);
    const devices = JSON.parse(page.text).devices;
    assert.equal(devices.length, 1);
    assert.match(devices[0].id, /^qfd_[0-9a-f]{32}$/);
    assert.equal(devices[0].name, '合成主机');
    assert.equal(devices[0].online, true);
    assert.equal(JSON.parse(page.text).view_available, false);

    // First-frame precheck: revalidate returns the device scope.
    const precheck = await nativeCall(
      {action: 'revalidate', deviceId: devices[0].id});
    assert.equal(precheck.status, 200, precheck.text);
    assert.equal(JSON.parse(precheck.text).device.id, devices[0].id);

    // No softwareView worker provisioned: view must refuse, not fake frames.
    const view = await nativeCall({action: 'view', deviceId: devices[0].id});
    assert.equal(view.status, 503, view.text);

    // LEA binding removed + re-login syncs the revocation: directory empty.
    bindings = [];
    const relogin = await call('POST', '/license/api/qfcore/native-login/v1',
      {'content-type': 'application/json'}, JSON.stringify({username,
        password: 'synthetic-pw',
        proofKey: proofSpki.toString('base64url'), application: 'android'}));
    assert.equal(relogin.status, 200, relogin.text);

    // Revocation: issuer live session + authority logout both close.
    assert.equal(assembly.revokeAccount(username), 2);
    assert.equal(authorityAssembly.revokeIdentity(username), true);
    const after = await nativeCall({action: 'directory'});
    assert.equal(after.status, 401, after.text);
  });
