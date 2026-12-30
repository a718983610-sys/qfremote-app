'use strict';
// Synthetic full chain for the web (browser) qfcore assembly:
//   provision keys + ingress secret -> ext session cookie -> directory /
//   signin-status served from fake LEA ledger + real license core ->
//   session/view honest 503 -> unbind -> directory empty.
// Plus: unconfigured ext keeps all four routes at 503 QFCORE_UNAVAILABLE,
// and configured ext (env) serves directory 200. No production data.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {createHash, randomBytes} = require('node:crypto');
const {createLicenseCore} = require('../ext/license-core.js');
const {createProductGateway} = require('./gateway.cjs');
const {createWebAuthorityAssembly, webAuthorityFromEnv,
  provisionWebAuthorityKeys, INGRESS_HEADER} =
  require('./web-authority-assembly.cjs');

const ORIGIN = 'https://app.example.test';
const sha = (x) => createHash('sha256').update(x).digest('hex');
const PINS = {kind: 'isolated', coordinator: 'web-head',
  mapping: 'web-login', login: 'web-login', binding: 'web-acl',
  revocation: 'web-acl', license: 'web-license'};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-web-auth-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const d of ['storage', 'state', 'keys', 'lic']) {
    fs.mkdirSync(path.join(root, d), {mode: 0o700});
  }
  fs.writeFileSync(path.join(root, 'lic', 'state.json'),
    JSON.stringify({version: 1, accounts: {}, keys: {}, keyStrHashes: {}}),
    {mode: 0o600});
  const ledger = createLicenseCore({dir: path.join(root, 'lic'),
    mirrorFile: path.join(root, 'no-mirror'), clock: () => Date.now()});
  const username = 'alice@example.com';
  ledger.registerSuccess(username, '', '', Date.now());
  ledger.activateKey(
    ledger.issueKey(username, 'd7', 'paid', Date.now()), Date.now());
  ledger.save();
  provisionWebAuthorityKeys(path.join(root, 'keys'));
  const secret = randomBytes(32).toString('base64url');
  const secretFile = path.join(root, 'ingress-secret');
  fs.writeFileSync(secretFile, secret + '\n', {mode: 0o600});
  const config = {deployment: 'web-test', origin: ORIGIN, pins: PINS,
    storageRoot: path.join(root, 'storage'),
    stateDir: path.join(root, 'state'), keysDir: path.join(root, 'keys'),
    ingressSecretFile: secretFile, bootstrap: true};
  const leaDeviceId = 'rmV1knGeks5JWpFQ$yGSYBnk$RUBk4KIG6VSRVhCUs';
  let bindings = [{deviceId: leaDeviceId, epoch: 3, state: 'ACTIVE'}];
  const sessions = new Map(); // sha256(cookie) -> {user, exp}
  const assembly = createWebAuthorityAssembly(config, {
    ledger,
    listBoundDevices: (u) => u === username ? bindings : [],
    readSessionByHash: (h) => sessions.get(h) || null,
    describeDevice: () => ({name: 'Alice 台式机', platform: 'windows',
      online: true}),
  });
  t.after(() => assembly.close());
  const gateway = createProductGateway(assembly.gatewayConfig(),
    (h) => sessions.get(h) || null);
  assert.ok(gateway, 'gateway must assemble');
  function login(user = username) {
    const cookie = randomBytes(32).toString('hex');
    sessions.set(sha(cookie),
      {user, exp: Date.now() + 30 * 24 * 3600 * 1000});
    return cookie;
  }
  return {root, config, secret, assembly, gateway, sessions, login, ledger,
    username, leaDeviceId, setBindings: (b) => { bindings = b; }};
}

async function call(gateway, route, {cookie, body = {}, headers = {}} = {}) {
  const server = http.createServer((req, res) => gateway.handle(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const payload = JSON.stringify(body);
    const req = http.request({hostname: '127.0.0.1',
      port: server.address().port, path: '/license/api/qfcore/' + route,
      method: 'POST',
      headers: {host: 'app.example.test', origin: ORIGIN,
        'x-forwarded-proto': 'https', 'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        ...(cookie ? {cookie: 'qfr_ext=' + cookie} : {}), ...headers}});
    req.end(payload);
    const [res] = await once(req, 'response');
    let data = '';
    for await (const c of res) data += c;
    return {status: res.statusCode,
      body: data ? JSON.parse(data) : null,
      headers: res.headers};
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const ingress = (f) => ({[INGRESS_HEADER]: f.secret});

// Mirror of the webapp's qfParseProductPage acceptance rules
// (server/webapp/app-*.js): exact keys, sorted ids, label grammar.
function assertFrontendPage(body, after = null) {
  assert.deepEqual(Object.keys(body).sort(),
    ['devices', 'nextAfter', 'ok', 'schema']);
  assert.equal(body.ok, true);
  assert.equal(body.schema, 'qfr.product-session.v1');
  assert.ok(Array.isArray(body.devices) && body.devices.length <= 32);
  let previous = after;
  for (const d of body.devices) {
    assert.deepEqual(Object.keys(d).sort(),
      ['busy', 'id', 'name', 'online', 'platform']);
    assert.match(d.id, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/);
    if (previous !== null) assert.ok(previous < d.id, 'ids sorted');
    assert.ok(d.name.length >= 1 && d.name.length <= 128);
    assert.equal(typeof d.online, 'boolean');
    assert.equal(typeof d.busy, 'boolean');
    previous = d.id;
  }
  if (body.nextAfter !== null) {
    assert.equal(body.devices.length, 32);
    assert.equal(body.nextAfter, previous);
  }
}

test('unconfigured env is null; missing secret/keys fail closed', (t) => {
  assert.equal(webAuthorityFromEnv({}, {}), null);
  const f = fixture(t);
  const deps = {ledger: {activeKeys: () => [], activeBansFor: () => [],
      effectiveExpiry: () => 0,
      proState: () => ({proActive: false, permanent: false,
        proUntil: null, pcMax: 2, mobileMax: 2})},
    listBoundDevices: () => [], readSessionByHash: () => null};
  assert.throws(() => createWebAuthorityAssembly(
    {...f.config, ingressSecretFile: path.join(f.root, 'nope')}, deps),
    /ENOENT/);
  const weak = path.join(f.root, 'weak-secret');
  fs.writeFileSync(weak, 'short\n', {mode: 0o600});
  assert.throws(() => createWebAuthorityAssembly(
    {...f.config, ingressSecretFile: weak}, deps), /ingress secret/);
  assert.throws(() => createWebAuthorityAssembly(
    {...f.config, keysDir: path.join(f.root, 'no-keys')}, deps), /ENOENT/);
});

test('directory + signin-status served; session/view honest 503', async (t) => {
  const f = fixture(t);
  const cookie = f.login();
  const dir = await call(f.gateway, 'directory',
    {cookie, headers: ingress(f)});
  assert.equal(dir.status, 200, JSON.stringify(dir.body));
  assertFrontendPage(dir.body);
  assert.equal(dir.body.devices.length, 1);
  assert.equal(dir.body.devices[0].name, 'Alice 台式机');
  assert.equal(dir.body.devices[0].online, true);
  assert.equal(dir.body.nextAfter, null);
  // LEA id (with '$') never leaks; authority id is opaque.
  assert.ok(!JSON.stringify(dir.body).includes(f.leaDeviceId));

  const status = await call(f.gateway, 'signin-status',
    {cookie, headers: ingress(f)});
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, {ok: true, code: 'SIGNED_IN_VERIFIED'});

  const deviceId = dir.body.devices[0].id;
  const session = await call(f.gateway, 'session',
    {cookie, body: {deviceId}, headers: ingress(f)});
  assert.equal(session.status, 503);
  assert.deepEqual(session.body,
    {ok: false, code: 'QFCORE_SESSION_UNAVAILABLE'});

  const view = await call(f.gateway, 'view',
    {cookie, body: {deviceId}, headers: ingress(f)});
  assert.equal(view.status, 503);
  assert.deepEqual(view.body,
    {ok: false, code: 'QFCORE_SESSION_UNAVAILABLE'});
});

test('auth: no/bad cookie 401, bad origin/ingress 403', async (t) => {
  const f = fixture(t);
  const cookie = f.login();
  const noCookie = await call(f.gateway, 'directory',
    {headers: ingress(f)});
  assert.equal(noCookie.status, 401);
  assert.deepEqual(noCookie.body, {ok: false, code: 'UNAUTHENTICATED'});

  const badCookie = await call(f.gateway, 'directory',
    {cookie: randomBytes(32).toString('hex'), headers: ingress(f)});
  assert.equal(badCookie.status, 401);

  const badOrigin = await call(f.gateway, 'directory',
    {cookie, headers: {...ingress(f), origin: 'https://evil.example'}});
  assert.equal(badOrigin.status, 403);
  assert.deepEqual(badOrigin.body, {ok: false, code: 'ACCESS_DENIED'});

  const noIngress = await call(f.gateway, 'directory', {cookie});
  assert.equal(noIngress.status, 403);

  const wrongIngress = await call(f.gateway, 'directory',
    {cookie, headers: {[INGRESS_HEADER]: randomBytes(32).toString('base64url')}});
  assert.equal(wrongIngress.status, 403);

  // Expired ext session: gateway refuses before any authority work.
  const expired = randomBytes(32).toString('hex');
  f.sessions.set(sha(expired), {user: f.username, exp: Date.now() - 1000});
  const expiredRes = await call(f.gateway, 'directory',
    {cookie: expired, headers: ingress(f)});
  assert.equal(expiredRes.status, 401);
});

test('unbind and other-account isolation', async (t) => {
  const f = fixture(t);
  const cookie = f.login();
  const before = await call(f.gateway, 'directory',
    {cookie, headers: ingress(f)});
  assert.equal(before.body.devices.length, 1);

  f.setBindings([]);
  // Fresh ext session re-syncs immediately (5s throttle is per session).
  const cookie2 = f.login();
  const after = await call(f.gateway, 'directory',
    {cookie: cookie2, headers: ingress(f)});
  assert.equal(after.status, 200);
  assertFrontendPage(after.body);
  assert.deepEqual(after.body.devices, []);

  // Another account never sees alice's device.
  f.setBindings([{deviceId: f.leaDeviceId, epoch: 3, state: 'ACTIVE'}]);
  f.ledger.registerSuccess('bob@example.com', '', '', Date.now());
  f.ledger.activateKey(
    f.ledger.issueKey('bob@example.com', 'd7', 'paid', Date.now()),
    Date.now());
  f.ledger.save();
  const bob = f.login('bob@example.com');
  const bobDir = await call(f.gateway, 'directory',
    {cookie: bob, headers: ingress(f)});
  assert.equal(bobDir.status, 200);
  assert.deepEqual(bobDir.body.devices, []);

  // Pinned known limit: an account with no active web-entitled key cannot
  // publish authority projections, so directory answers 401 (frontend
  // reads that as unauthenticated). Fixing needs an authority-side
  // publish-empty-directory path; see README card point.
  const carol = f.login('carol@example.com');
  const carolDir = await call(f.gateway, 'directory',
    {cookie: carol, headers: ingress(f)});
  assert.equal(carolDir.status, 401);
});

function extEnv(t, root, extra = {}) {
  const env = {QFEXT_NO_LISTEN: '1', QFEXT_DATA_DIR: root,
    QFLIC_DIR: path.join(root, 'license'), QFEXT_DIR: root,
    QFEXT_MC_DATA_DIR: root, QFEXT_DB_FILE: path.join(root, 'empty.db'),
    QFEXT_APPEALS_FILE: path.join(root, 'appeals.json'),
    QFEXT_ASSISTANT_TOKEN_FILE: path.join(root, 'test-only-assistant.txt'),
    QFEXT_OWNER_TOKEN_FILE: path.join(root, 'test-only-owner.txt'),
    QFEXT_LEA_DIR: path.join(root, 'lea'), ...extra};
  const saved = Object.fromEntries(
    [...Object.keys(env), 'QFR_WEB_AUTHORITY_CONFIG_FILE']
      .map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    delete require.cache[require.resolve('../ext/server.js')];
  });
  Object.assign(process.env, env);
  if (!extra.QFR_WEB_AUTHORITY_CONFIG_FILE) {
    delete process.env.QFR_WEB_AUTHORITY_CONFIG_FILE;
  }
  delete require.cache[require.resolve('../ext/server.js')];
  return require('../ext/server.js');
}

async function extCall(server, route, {cookie, headers = {}} = {}) {
  const payload = '{}';
  const req = http.request({hostname: '127.0.0.1',
    port: server.address().port, path: '/license/api/qfcore/' + route,
    method: 'POST',
    headers: {host: 'app.example.test', origin: ORIGIN,
      'x-forwarded-proto': 'https', 'content-type': 'application/json',
      'content-length': Buffer.byteLength(payload),
      ...(cookie ? {cookie: 'qfr_ext=' + cookie} : {}), ...headers}});
  req.end(payload);
  const [res] = await once(req, 'response');
  let data = '';
  for await (const c of res) data += c;
  return {status: res.statusCode, body: JSON.parse(data)};
}

test('ext unconfigured: all four routes honest 503', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-web-ext-off-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.writeFileSync(path.join(root, 'sessions.json'), '{}', {mode: 0o600});
  fs.mkdirSync(path.join(root, 'license'), {mode: 0o700});
  fs.writeFileSync(path.join(root, 'license', 'state.json'),
    JSON.stringify({version: 1, accounts: {}, keys: {}, keyStrHashes: {}}),
    {mode: 0o600});
  const {createExtServer} = extEnv(t, root);
  const server = createExtServer(undefined);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  for (const route of ['directory', 'signin-status', 'session', 'view']) {
    const res = await extCall(server, route);
    assert.equal(res.status, 503, route);
    assert.deepEqual(res.body, {ok: false, code: 'QFCORE_UNAVAILABLE'});
  }
});

test('ext configured via env: directory 200 through real launcher path',
  async (t) => {
    const f = fixture(t);
    const root = f.root;
    const cookie = randomBytes(32).toString('hex');
    fs.writeFileSync(path.join(root, 'sessions.json'), JSON.stringify({
      [sha(cookie)]: {user: f.username, siteadmin: false,
        exp: Date.now() + 30 * 24 * 3600 * 1000}}), {mode: 0o600});
    for (const d of ['storage2', 'state2']) {
      fs.mkdirSync(path.join(root, d), {mode: 0o700});
    }
    const configFile = path.join(root, 'web-authority.json');
    fs.writeFileSync(configFile, JSON.stringify({...f.config,
      storageRoot: path.join(root, 'storage2'),
      stateDir: path.join(root, 'state2')}), {mode: 0o600});
    const {generateKeyPairSync} = require('node:crypto');
    const leaKey = generateKeyPairSync('ed25519');
    fs.writeFileSync(path.join(root, 'lea-signing-key.b64'), Buffer.concat([
      leaKey.privateKey.export({format: 'der', type: 'pkcs8'}).subarray(-32),
      leaKey.publicKey.export({format: 'der', type: 'spki'}).subarray(-32),
    ]).toString('base64'), {mode: 0o600});
    const {spawn} = require('node:child_process');
    const port = 18000 + Math.floor(Math.random() * 2000);
    const child = spawn(process.execPath,
      [path.join(__dirname, '..', 'ext', 'server.js')],
      {env: {...process.env, QFEXT_PORT: String(port),
        QFEXT_BIND: '127.0.0.1', QFEXT_DATA_DIR: root,
        QFLIC_DIR: path.join(root, 'lic'), QFEXT_DIR: root,
        QFEXT_MC_DATA_DIR: root, QFEXT_DB_FILE: path.join(root, 'empty.db'),
        QFEXT_APPEALS_FILE: path.join(root, 'appeals.json'),
        QFEXT_ASSISTANT_TOKEN_FILE: path.join(root, 'a.txt'),
        QFEXT_OWNER_TOKEN_FILE: path.join(root, 'o.txt'),
        QFEXT_LEA_DIR: path.join(root, 'lea'),
        QFR_WEB_AUTHORITY_CONFIG_FILE: configFile},
       stdio: ['ignore', 'pipe', 'pipe']});
    t.after(() => child.kill('SIGKILL'));
    let log = '';
    child.stdout.on('data', (c) => { log += c; });
    child.stderr.on('data', (c) => { log += c; });
    const deadline = Date.now() + 15000;
    let res = null;
    while (Date.now() < deadline) {
      try {
        res = await extCall({address: () => ({port})}, 'directory',
          {cookie, headers: ingress(f)});
        break;
      } catch (e) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    assert.ok(res, 'ext child never answered; log: ' + log);
    assert.equal(res.status, 200, JSON.stringify(res.body) + ' log: ' + log);
    assertFrontendPage(res.body);
    assert.deepEqual(res.body.devices, []); // no LEA bindings in child
    assert.match(log, /web-authority-assembly-ready/);
    const status = await extCall({address: () => ({port})},
      'signin-status', {cookie, headers: ingress(f)});
    assert.equal(status.status, 200);
    assert.deepEqual(status.body, {ok: true, code: 'SIGNED_IN_VERIFIED'});
  });
