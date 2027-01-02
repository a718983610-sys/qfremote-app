'use strict';
// Gate-1 logout-revoke contract: the Android native logout must carry the
// current native ticket (+ device proof) to the server, which revokes
// exactly that ticket/session. After logout the old ticket is refused by
// identify/directory immediately; a second live session of the same
// account (another device) and a fresh re-login keep working; a revoke
// request without a ticket, with a wrong proof, or naming only a username
// must never kick anyone. Full synthetic chain: authority assembly +
// prod issuer assembly + ext dispatcher, same wiring as ext/server.js.
// No production data, no real credentials, tickets never printed.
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
const {createNativeAuthorityAssembly, provisionNativeAuthorityKeys} =
  require('./native-authority-assembly.cjs');

const DEPLOY = 'native-logout-test', ISSUER = 'qfr-native-issuer-test';
const sha = (x) => createHash('sha256').update(x).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const now = () => Math.floor(Date.now() / 1000);
const canonical = (v) => v && typeof v === 'object'
  ? '{' + Object.keys(v).sort().map((k) =>
      JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}'
  : JSON.stringify(v);

test('native logout revokes exactly the presented ticket/session',
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-logout-chain-'));
    for (const d of ['storage', 'state', 'keys', 'replay', 'lic']) {
      fs.mkdirSync(path.join(root, d), {mode: 0o700});
    }
    fs.writeFileSync(path.join(root, 'lic', 'state.json'),
      JSON.stringify({version: 1, accounts: {}, keys: {}, keyStrHashes: {}}),
      {mode: 0o600});
    const ledger = createLicenseCore({dir: path.join(root, 'lic'),
      mirrorFile: path.join(root, 'no-mirror'), clock: () => Date.now()});
    const users = {alice: 'alice@example.com', bob: 'bob@example.com'};
    for (const username of Object.values(users)) {
      ledger.registerSuccess(username, '', '', Date.now());
      ledger.activateKey(
        ledger.issueKey(username, 'd7', 'paid', Date.now()), Date.now());
    }
    ledger.save();
    const bindings = [{deviceId: 'lea-host-1', epoch: 1, state: 'ACTIVE'}];

    provisionNativeAuthorityKeys(path.join(root, 'keys'));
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
      verifyPassword: async (u, p) =>
        Object.values(users).includes(u) && p === 'synthetic-pw',
      evaluateAccount: async (u) => ({allow: Object.values(users).includes(u)}),
      resolveIdentity: (u) => authorityAssembly.resolveIdentity(u),
      revokeSessionIdentity: (row) =>
        authorityAssembly.revokeSessionIdentity(row),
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

    const call = (pathname, headers, body) => new Promise(
      (resolve, reject) => {
        const req = HTTPS.request({hostname: '127.0.0.1',
          port: srv.address().port, path: pathname, method: 'POST', headers,
          ca: tls.cert, agent: false}, (res) => {
          const chunks = [];
          res.on('data', (b) => chunks.push(b));
          res.on('end', () => resolve({status: res.statusCode,
            text: Buffer.concat(chunks).toString()}));
        });
        req.on('error', reject);
        req.end(body);
      });

    // One native login = one device session (own proof key + ticket).
    async function login(username) {
      const proofKeys = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
      const proofSpki = proofKeys.publicKey
        .export({type: 'spki', format: 'der'});
      const res = await call('/license/api/qfcore/native-login/v1',
        {'content-type': 'application/json'}, JSON.stringify({username,
          password: 'synthetic-pw',
          proofKey: proofSpki.toString('base64url'),
          application: 'android'}));
      assert.equal(res.status, 200, res.text);
      const ticket = JSON.parse(res.text).compactTicket;
      assert.ok(ticket);
      const native = (actionObj, opts = {}) => {
        const body = opts.body ?? canonical(actionObj);
        const sentNonce = nonce(), stamp = now();
        const signed = Buffer.from(['qfr.native-request/1', origin,
          '/license/api/qfcore/native/v1', 'POST', sha(ticket), sha(body),
          sentNonce, stamp, ''].join('\n'));
        const proof = sign('sha256', signed,
          {key: (opts.proofKeys || proofKeys).privateKey,
            dsaEncoding: 'ieee-p1363'}).toString('base64url');
        const headers = {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          authorization: 'QFRNative1 ' + ticket,
          'x-qfr-native-proof': ['v1', sentNonce, stamp, proof].join('.'),
          ...(opts.headers || {}),
        };
        for (const [k, v] of Object.entries(headers)) {
          if (v === null) delete headers[k];
        }
        return call('/license/api/qfcore/native/v1', headers, body);
      };
      return {ticket, proofKeys, native};
    }

    const alicePhone = await login(users.alice);
    const aliceTablet = await login(users.alice);
    const bobPhone = await login(users.bob);
    for (const s of [alicePhone, aliceTablet, bobPhone]) {
      assert.equal((await s.native({action: 'identify'})).status, 200);
      assert.equal((await s.native({action: 'directory'})).status, 200);
    }

    // No ticket at all: cannot revoke (and cannot kick by username).
    const noTicket = await alicePhone.native({action: 'logout'},
      {headers: {authorization: null, 'x-qfr-native-proof': null}});
    assert.equal(noTicket.status, 401, noTicket.text);
    // Username-only body is not a revoke credential.
    const byName = await alicePhone.native(null,
      {body: canonical({action: 'logout', username: users.alice})});
    assert.equal(byName.status, 400, byName.text);
    // Right ticket, wrong device proof: refused, session untouched.
    const wrongProof = await alicePhone.native({action: 'logout'},
      {proofKeys: bobPhone.proofKeys});
    assert.equal(wrongProof.status, 401, wrongProof.text);
    assert.equal((await alicePhone.native({action: 'identify'})).status, 200);

    // Another account's logout revokes only its own session.
    const bobOut = await bobPhone.native({action: 'logout'});
    assert.equal(bobOut.status, 200, bobOut.text);
    assert.equal(JSON.parse(bobOut.text).revoked, true);
    assert.equal((await bobPhone.native({action: 'identify'})).status, 401);
    assert.equal((await alicePhone.native({action: 'identify'})).status, 200);

    // The logout itself: presented ticket dies immediately.
    const out = await alicePhone.native({action: 'logout'});
    assert.equal(out.status, 200, out.text);
    const outBody = JSON.parse(out.text);
    assert.equal(outBody.ok, true);
    assert.equal(outBody.revoked, true);
    assert.equal((await alicePhone.native({action: 'identify'})).status, 401);
    assert.equal((await alicePhone.native({action: 'directory'})).status, 401);
    // Replaying logout with the dead ticket is refused too.
    assert.equal((await alicePhone.native({action: 'logout'})).status, 401);

    // Same account, other device session: unharmed.
    assert.equal((await aliceTablet.native({action: 'identify'})).status, 200);
    assert.equal((await aliceTablet.native({action: 'directory'})).status, 200);

    // Fresh re-login gets a new ticket that works.
    const aliceAgain = await login(users.alice);
    assert.notEqual(aliceAgain.ticket, alicePhone.ticket);
    assert.equal((await aliceAgain.native({action: 'directory'})).status, 200);
    // And its logout works the same way.
    assert.equal((await aliceAgain.native({action: 'logout'})).status, 200);
    assert.equal((await aliceAgain.native({action: 'identify'})).status, 401);
    assert.equal((await aliceTablet.native({action: 'identify'})).status, 200);
  });
