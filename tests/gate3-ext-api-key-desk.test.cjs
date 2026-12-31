'use strict';
// Gate3 stranger walk regression (2027-01-01): POST
// /license/api/self-api-key/generate returned 500 because
// loadProductSession resolves server/ext/product-session/api-key-desk.cjs
// first and that copy lacked parseDeviceRequest (present in
// server/product-session/api-key-desk.cjs, which the older desk tests
// load). This test loads the desk exactly as ext/server.js does and
// pins every desk method ext call sites invoke, so ext/server drift
// fails here instead of at runtime. Formal acceptance stays 0/8.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const extServer = path.join(__dirname, '..', 'server', 'ext', 'server.js');
const { loadProductSession, resolveProductSessionFile } =
  require('../server/ext/product-session-path');
const deskMod = loadProductSession('api-key-desk.cjs', extServer);

const token = 'device-token-gate3-01';
const deviceId = createHash('sha256').update(token).digest('hex');

function makeDesk(extra) {
  let n = 0;
  return deskMod.createApiKeyDesk({
    random: () => 'gate3-secret-' + (n += 1) + '-0123456789abcdef',
    lookupDevice: (account, id, presented) => ({
      lookup: true,
      bound: true,
      revoked: false,
      owner: 'alice',
      deviceId,
      tokenHash: deviceId,
    }),
    ...extra,
  });
}

test('ext server resolves the ext desk copy (the one that 500ed)', () => {
  const resolved = resolveProductSessionFile('api-key-desk.cjs', extServer);
  assert.equal(
    resolved,
    path.join(__dirname, '..', 'server', 'ext', 'product-session', 'api-key-desk.cjs'),
  );
});

test('every desk method ext call sites invoke exists on the ext desk', () => {
  const desk = makeDesk();
  // server/ext/server.js: parseDeviceRequest, generate, downloadManual,
  // revoke, verify, activeBinding. api-key-settings-http.cjs (loaded by
  // ext for status/settings/replace): list, setSettings, openAll,
  // replaceKey. deletion wiring: revokeAccount.
  for (const name of [
    'parseDeviceRequest', 'generate', 'downloadManual', 'revoke',
    'verify', 'activeBinding', 'list', 'setSettings', 'openAll',
    'replaceKey', 'revokeAccount',
  ]) {
    assert.equal(typeof desk[name], 'function', 'desk.' + name + ' missing');
  }
});

test('parseDeviceRequest accepts both alias spellings, refuses ambiguous bodies', () => {
  const desk = makeDesk();
  assert.deepEqual(
    desk.parseDeviceRequest({ device_id: deviceId, device_token: token }),
    { ok: true, deviceId, deviceToken: token },
  );
  assert.deepEqual(
    desk.parseDeviceRequest({ deviceId, deviceToken: token }),
    { ok: true, deviceId, deviceToken: token },
  );
  assert.deepEqual(
    desk.parseDeviceRequest({ device_id: deviceId, deviceId, device_token: token, deviceToken: token }),
    { ok: true, deviceId, deviceToken: token },
  );
  assert.equal(desk.parseDeviceRequest({ device_id: deviceId, deviceId: 'another-id-long', device_token: token }).ok, false);
  assert.equal(desk.parseDeviceRequest({ deviceId, device_token: token, deviceToken: 'other-token-123' }).ok, false);
  assert.equal(desk.parseDeviceRequest({ deviceId: 7, deviceToken: token }).ok, false);
  assert.equal(desk.parseDeviceRequest(null).ok, false);
  assert.equal(desk.parseDeviceRequest([]).ok, false);
  assert.equal(desk.parseDeviceRequest('x').ok, false);
});

test('generate via parsed request issues key + manual without secret, manual downloads, activeBinding tracks revoke', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-gate3-desk-'));
  const desk = makeDesk({ dataDir: dir });
  const input = desk.parseDeviceRequest({ device_id: deviceId, device_token: token });
  assert.equal(input.ok, true);
  const made = desk.generate('alice', input.deviceId, input.deviceToken);
  assert.equal(made.ok, true);
  assert.equal(made.shownOnce, true);
  assert.equal(typeof made.manual, 'string');
  assert.ok(made.manual.length > 0);
  assert.equal(made.manual.includes(made.secret), false);
  assert.equal(made.manual.includes(token), false);
  const manual = desk.downloadManual('alice', made.id);
  assert.equal(manual.ok, true);
  assert.equal(manual.manual.includes(made.secret), false);
  assert.equal(desk.downloadManual('bob', made.id).ok, false);
  assert.equal(desk.activeBinding('alice', made.id, deviceId), true);
  assert.equal(desk.activeBinding('alice', made.id, 'some-other-device'), false);
  assert.equal(desk.activeBinding('bob', made.id, deviceId), false);
  assert.equal(desk.revoke('alice', made.id).ok, true);
  assert.equal(desk.activeBinding('alice', made.id, deviceId), false);
  assert.equal(desk.downloadManual('alice', made.id).ok, false);
});
