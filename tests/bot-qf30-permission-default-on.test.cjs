'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createLeaCore } = require('../server/ext/lea/lea-core');
const { createLeaRoutes } = require('../server/ext/lea/lea-routes');
const { defaults } = require('../server/ext/permission-settings');

function makeCore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-perm-'));
  const seed = Buffer.alloc(32, 7);
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  const publicKey = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
  const keyFile = path.join(dir, 'signing-key.b64');
  fs.writeFileSync(keyFile, Buffer.concat([seed, publicKey]).toString('base64'));
  return { dir, core: createLeaCore({ dir, enableSweeps: false, signingKeyFile: keyFile }) };
}

function makeRoutes(core, user = 'alice') {
  const sent = [];
  const routes = createLeaRoutes(core, null, {
    sendJson: (res, code, obj) => { sent.push({ code, obj }); },
    readJsonBody: async (req) => req._body || {},
    log: () => {},
    verifyPassword: async () => false,
    verifyMfa: null,
    resolveConsoleAuth: async () => (user ? { user, siteadmin: 0 } : null),
    isSiteAdmin: () => false,
    listVisibleDeviceIds: async () => [],
  });
  routes.sent = sent;
  return routes;
}

async function invoke(routes, method, url, body, user = 'alice') {
  routes.sent.length = 0;
  const req = { method, url, headers: {}, socket: { remoteAddress: '127.0.0.1' }, _body: body || {} };
  const res = {};
  const matched = await routes.handle(req, res);
  return { matched, code: routes.sent.length ? routes.sent[routes.sent.length - 1].code : null,
    obj: routes.sent.length ? routes.sent[routes.sent.length - 1].obj : null };
}

test('new normal account gets a bound-device API key with full scopes and no admin grant', () => {
  const { core } = makeCore();
  const user = 'alice', device = 'node//perm-device-1';
  core.recordBinding(device, user, 'self-login');
  assert.equal(core.hasGrant(user), false);
  assert.equal(core.isWhitelisted('node//any-other-valid-device'), true,
    'no whitelist is configured; ownership is checked by binding, not a device allowlist');
  fs.writeFileSync(path.join(core.dir, 'whitelist.json'), JSON.stringify({ devices: [] }));
  assert.equal(core.isWhitelisted(device), true, 'an old whitelist.json is not a gate');
  const made = core.generateKey(user, { device_scope: device });
  assert.equal(core.hasGrant(user), true);
  assert.deepEqual(made.record.scopes, ['muse.execute', 'muse.execute.dangerous']);
  const key = core.findKeyById(made.record.key_id);
  assert.equal(core.admit({ key, deviceId: device, command: 'ui.click', requestId: 'req-00000001', ip: '127.0.0.1' }).ok, true);
  assert.equal(core.admit({ key, deviceId: device, command: 'script.run', requestId: 'req-00000002', ip: '127.0.0.1' }).ok, true);
  assert.throws(() => core.generateKey('bob', { device_scope: device }), (e) => e.code === 'QFR_SCOPE_DENIED');
});

test('revocation and expiry ownership remain; explicit revoked grant is not auto-revived', () => {
  const { core } = makeCore();
  const user = 'alice', device = 'node//perm-device-1';
  core.recordBinding(device, user, 'self-login');
  const made = core.generateKey(user, { device_scope: device });
  const key = core.findKeyById(made.record.key_id);
  core.revokeGrant(user, 'owner-revoke');
  assert.equal(core.admit({ key, deviceId: device, command: 'ui.snapshot', requestId: 'req-00000003', ip: '127.0.0.1' }).code,
    'QFR_GRANT_REVOKED');
  assert.throws(() => core.generateKey(user, { device_scope: device }), (e) => e.code === 'QFR_GRANT_REVOKED');
  assert.equal(core.getBinding(device).account_id, user);
});

test('permission API is per-account, defaults all on, saves off immediately and does not ask admin/password', async () => {
  const { core } = makeCore();
  const user = 'alice', device = 'node//perm-device-1';
  core.recordBinding(device, user, 'self-login');
  const routes = makeRoutes(core, user);
  let r = await invoke(routes, 'GET', '/api/lea/v1/permissions');
  assert.equal(r.code, 200);
  assert.deepEqual(r.obj.settings, defaults());
  assert.equal(r.obj.settings.master, true);
  assert.equal(r.obj.settings.items.system, true);
  r = await invoke(routes, 'POST', '/api/lea/v1/permissions', { items: { input: false, system: false } });
  assert.equal(r.code, 200);
  assert.equal(r.obj.settings.items.input, false);
  assert.equal(r.obj.settings.items.system, false);
  assert.equal(r.obj.turned_off, true);
  r = await invoke(routes, 'POST', '/api/lea/v1/permissions', { items: { input: true, system: true } });
  assert.equal(r.obj.settings.items.input, true);
  r = await invoke(routes, 'POST', '/api/lea/v1/keys', { device_id: device });
  assert.equal(r.code, 200, JSON.stringify(r.obj));
  assert.match(r.obj.key, /^qfr_lea_/);
  assert.deepEqual(r.obj.record.scopes, ['muse.execute', 'muse.execute.dangerous']);
  assert.equal(r.obj.record.device_scope, device);
  const all = core.listKeys(user);
  assert.equal(all.length, 1);
});

test('old passwordless key creation works with session ownership; missing session still denied', async () => {
  const { core } = makeCore();
  const user = 'alice', device = 'node//perm-device-1';
  core.recordBinding(device, user, 'self-login');
  const routes = makeRoutes(core, user);
  let r = await invoke(routes, 'POST', '/api/lea/v1/keys', { device_id: device });
  assert.equal(r.code, 200);
  const keyId = r.obj.record.key_id;
  r = await invoke(routes, 'POST', '/api/lea/v1/keys/' + keyId + '/revoke', {});
  assert.equal(r.code, 200);
  assert.equal(core.listKeys(user)[0].status, 'revoked');
  const anon = makeRoutes(core, null);
  r = await invoke(anon, 'POST', '/api/lea/v1/keys', { device_id: device }, null);
  assert.equal(r.code, 401);
});
