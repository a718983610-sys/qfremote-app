'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createApiKeyDesk, manualFor } = require('../server/product-session/api-key-desk.cjs');
const { createLicenseCore, sha } = require('../server/ext/license-core');

function hashOf(token) {
  return createHash('sha256').update(token).digest('hex');
}

function lookupFrom(rows) {
  return () => {
    return (account, deviceId, token) => {
      const row = rows[token];
      if (!row) return { lookup: true, bound: false, revoked: false, owner: null, deviceId: null, tokenHash: null };
      return {
        lookup: true,
        bound: row.bound === true,
        revoked: row.revoked === true,
        owner: row.owner || null,
        deviceId: row.deviceId,
        tokenHash: row.tokenHash,
      };
    };
  };
}

function deskFor(rows, extra) {
  let n = 0;
  return createApiKeyDesk({
    random: () => 'secret-' + (n += 1) + '-0123456789abcdef',
    lookupDevice: lookupFrom(rows)(),
    ...extra,
  });
}

const token = 'device-token-alice-01';
const deviceId = hashOf(token);
const owned = {
  [token]: { bound: true, revoked: false, owner: 'alice', deviceId, tokenHash: deviceId },
};

test('a matching account, device, and token can generate once, and the manual and disk omit the secret', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-api-desk-'));
  let n = 0;
  const desk = createApiKeyDesk({
    dataDir: dir,
    random: () => 'persist-' + (n += 1) + '-0123456789abcdef',
    lookupDevice: lookupFrom(owned)(),
  });
  assert.equal(desk.generate('alice').code, 'BAD_DEVICE');
  assert.equal(desk.generate('alice', deviceId).code, 'BAD_DEVICE');
  assert.equal(desk.generate('alice', 'device-a1', token).code, 'TOKEN_MISMATCH');
  const made = desk.generate('Alice', deviceId, token);
  assert.equal(made.ok, true);
  assert.equal(made.shownOnce, true);
  assert.equal(made.account, 'alice');
  assert.equal(made.deviceId, deviceId);
  assert.equal(made.containsSecret, false);
  assert.equal(made.manual.includes(made.secret), false);
  assert.equal(made.manual.includes(token), false);
  assert.match(made.manual, /账号：alice/);
  assert.match(made.manual, new RegExp('设备：' + deviceId));
  const manual = desk.downloadManual('alice', made.id);
  assert.equal(manual.ok, true);
  assert.equal(manual.manual.includes(made.secret), false);
  assert.equal(manual.manual.includes(token), false);
  assert.match(manual.manual, /POST \/license\/api\/self-api-key\/generate/);
  assert.match(manual.manual, /GET \/license\/api\/self-api-key\/manual\?id=/);
  assert.match(manual.manual, /POST \/license\/api\/self-api-key\/revoke/);
  assert.match(manual.manual, /POST \/license\/api\/self-api-key\/entitlement/);
  assert.match(manual.manual, new RegExp('--data \'\\{"device_id":"' + made.deviceId + '"'));
  assert.match(made.commands.generate, /curl -sS -X POST "\$QFR_BASE\/license\/api\/self-api-key\/generate"/);
  assert.match(made.commands.generate, new RegExp('"device_id":"' + made.deviceId + '"'));
  assert.match(made.commands.generate, /device_token/);
  assert.match(made.commands.manual, new RegExp('manual\\?id=' + made.id));
  assert.match(made.commands.entitlement, new RegExp('"id":"' + made.id + '"'));
  assert.match(made.commands.entitlement, /QFR_API_KEY_SECRET/);
  assert.match(made.commands.revoke, new RegExp('"id":"' + made.id + '"'));
  assert.equal(JSON.stringify(made.commands).includes(made.secret), false);
  assert.equal(JSON.stringify(made.commands).includes(token), false);
  assert.deepEqual(manual.commands, made.commands);
  const raw = fs.readFileSync(path.join(dir, 'self-api-keys.json'), 'utf8');
  assert.equal(raw.includes(made.secret), false);
  assert.equal(raw.includes(token), false);
  assert.equal(raw.includes(made.id), true);
  const again = createApiKeyDesk({ dataDir: dir, random: () => 'unused-0123456789abcdef', lookupDevice: lookupFrom(owned)() });
  assert.match(again.downloadManual('alice', made.id).manual, /账号：alice/);
  assert.equal(desk.downloadManual('bob', made.id).code, 'NOT_FOUND');
  assert.equal(desk.revoke('alice', made.id).ok, true);
  assert.equal(desk.downloadManual('alice', made.id).code, 'NOT_FOUND');
});

test('device_id/device_token aliases match the documented commands without accepting ambiguous bodies', () => {
  const desk = deskFor(owned);
  assert.deepEqual(desk.parseDeviceRequest({ device_id: deviceId, device_token: token }),
    { ok: true, deviceId, deviceToken: token });
  assert.deepEqual(desk.parseDeviceRequest({ deviceId, deviceToken: token }),
    { ok: true, deviceId, deviceToken: token });
  assert.equal(desk.parseDeviceRequest({ device_id: deviceId, deviceId: 'another-id-long', device_token: token }).ok, false);
  assert.equal(desk.parseDeviceRequest({ deviceId: 7, deviceToken: token }).ok, false);
  assert.equal(desk.parseDeviceRequest(null).ok, false);
  assert.equal(desk.parseDeviceRequest([]).ok, false);
  const made = desk.generate('alice', deviceId, token);
  assert.equal(made.ok, true);
  const generateData = made.commands.generate.match(/--data '(.+)'$/m);
  assert.ok(generateData);
  const parsed = JSON.parse(generateData[1].replace(/'"\$QFR_DEVICE_TOKEN"'/g, token));
  assert.deepEqual(parsed, { device_id: deviceId, device_token: token });
  assert.equal(desk.generate('alice', 'wrong-device-id', token).code, 'TOKEN_MISMATCH');
  assert.equal(desk.generate('alice', 'short', token).code, 'BAD_DEVICE');
  assert.match(manualFor({ account: 'alice', id: made.id, deviceId }), /QFR_BASE='https:\/\/app\.qfremote\.top'/);
});

test('issuance refuses another account, an unbound device, a revoked device, and a desk that cannot prove ownership', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-api-neg-'));
  const foreignToken = 'device-token-bob-0001';
  const foreignId = hashOf(foreignToken);
  const foreign = deskFor({
    [foreignToken]: { bound: true, revoked: false, owner: 'bob', deviceId: foreignId, tokenHash: foreignId },
  }, { dataDir: dir });
  assert.equal(foreign.generate('alice', foreignId, foreignToken).code, 'NOT_OWNED');
  assert.equal(fs.existsSync(path.join(dir, 'self-api-keys.json')), false);

  const looseToken = 'device-token-unbound-1';
  const looseId = hashOf(looseToken);
  const loose = deskFor({
    [looseToken]: { bound: false, revoked: false, owner: null, deviceId: looseId, tokenHash: looseId },
  }, { dataDir: dir });
  assert.equal(loose.generate('alice', looseId, looseToken).code, 'UNBOUND');

  const deadToken = 'device-token-revoked-1';
  const deadId = hashOf(deadToken);
  const dead = deskFor({
    [deadToken]: { bound: true, revoked: true, owner: 'alice', deviceId: deadId, tokenHash: deadId },
  }, { dataDir: dir });
  assert.equal(dead.generate('alice', deadId, deadToken).code, 'DEVICE_REVOKED');
  const unboundRevoked = deskFor({
    [deadToken]: { bound: false, revoked: true, owner: null, deviceId: deadId, tokenHash: deadId },
  });
  assert.equal(unboundRevoked.generate('alice', deadId, deadToken).code, 'DEVICE_REVOKED');

  const blind = createApiKeyDesk({ dataDir: dir, random: () => 'blind-00123456789abcdef' });
  assert.equal(blind.generate('alice', deviceId, token).code, 'OWNERSHIP_UNAVAILABLE');
  const throwing = createApiKeyDesk({
    dataDir: dir,
    random: () => 'throw-00123456789abcdef',
    lookupDevice: () => { throw new Error('secret ' + token); },
  });
  const hidden = throwing.generate('alice', deviceId, token);
  assert.equal(hidden.code, 'OWNERSHIP_UNAVAILABLE');
  assert.equal(JSON.stringify(hidden).includes(token), false);
  const raw = fs.existsSync(path.join(dir, 'self-api-keys.json')) ? fs.readFileSync(path.join(dir, 'self-api-keys.json'), 'utf8') : '';
  assert.equal(raw.includes(token), false);
  assert.equal(raw.includes('secret'), false);
});

test('a lookup that echoes the requested device id does not prove the token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-api-echo-'));
  const requested = 'device-alice-1';
  const desk = createApiKeyDesk({
    dataDir: dir,
    random: () => 'echo-secret-0123456789abcdef',
    lookupDevice: () => ({
      lookup: true,
      bound: true,
      revoked: false,
      owner: 'alice',
      deviceId: requested,
      tokenHash: requested,
    }),
  });
  const made = desk.generate('alice', requested, token);
  assert.equal(made.ok, false);
  assert.equal(made.code, 'TOKEN_MISMATCH');
  assert.equal(JSON.stringify(made).includes('echo-secret'), false);
  assert.equal(fs.existsSync(path.join(dir, 'self-api-keys.json')), false);
});

test('proof prefers the caller when the same device hash sits on two accounts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-api-prefer-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
  const T = Date.parse('2027-06-01T10:00:00+08:00');
  lic.ensureAccount('bob', T, {});
  lic.ensureAccount('alice', T, {});
  const aliceBuy = lic.grantPurchase('alice', 'd1', 'paid', T, { orderId: 'ord-api-pref-a' });
  const bobBuy = lic.grantPurchase('bob', 'd1', 'paid', T, { orderId: 'ord-api-pref-b' });
  assert.equal(lic.bindKey('alice', aliceBuy.key.str, token, 'pc', T).ok, true);
  const st = lic.state();
  const bobKey = Object.values(st.keys).find((k) => k.username === 'bob' && k.str === bobBuy.key.str);
  bobKey.lifecycle = 'activated';
  bobKey.activatedAt = T;
  bobKey.expiresBaseMs = T + 30 * 24 * 3600 * 1000;
  bobKey.slots.pc = [deviceId];
  assert.equal(lic.proveApiDevice('alice', deviceId, token, T).owner, 'alice');
  assert.equal(lic.proveApiDevice('bob', deviceId, token, T).owner, 'bob');
  const desk = createApiKeyDesk({
    lookupDevice: (account, id, presented) => lic.proveApiDevice(account, id, presented, T),
    random: () => 'prefer-0123456789abcdef',
  });
  const made = desk.generate('alice', deviceId, token);
  assert.equal(made.ok, true);
  assert.equal(made.account, 'alice');
  assert.equal(made.containsSecret, false);
  assert.equal(made.manual.includes(made.secret), false);
  assert.equal(made.manual.includes(token), false);
});

test('license proof follows the hashed device code in the current account slots', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-api-lic-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
  const T = Date.parse('2027-06-01T10:00:00+08:00');
  lic.ensureAccount('alice', T, {});
  lic.ensureAccount('bob', T, {});
  const bought = lic.grantPurchase('alice', 'd1', 'paid', T, { orderId: 'ord-api-own-1' });
  const bound = lic.bindKey('alice', bought.key.str, token, 'pc', T);
  assert.equal(bound.ok, true, bound.code || bound.msg);
  const mine = lic.proveApiDevice('alice', deviceId, token, T);
  assert.equal(mine.lookup, true);
  assert.equal(mine.bound, true);
  assert.equal(mine.owner, 'alice');
  assert.equal(mine.revoked, false);
  assert.equal(mine.deviceId, deviceId);
  assert.equal(mine.tokenHash, sha(token));
  assert.equal(JSON.stringify(mine).includes(token), false);
  const theirs = lic.proveApiDevice('bob', deviceId, token, T);
  assert.equal(theirs.bound, true);
  assert.equal(theirs.owner, 'alice');
  const missingToken = 'not-bound-token-99';
  const missing = lic.proveApiDevice('alice', sha(missingToken), missingToken, T);
  assert.equal(missing.bound, false);
  assert.equal(missing.revoked, false);
  lic.applyBan({ targetType: 'device', target: deviceId, code: 'B6', permanent: true, actor: 'test', evidence: 'api-desk-neg' }, T);
  assert.equal(lic.proveApiDevice('alice', deviceId, token, T).revoked, true);
  const desk = createApiKeyDesk({
    lookupDevice: (account, id, presented) => lic.proveApiDevice(account, id, presented, T),
    random: () => 'linked-0123456789abcdef',
  });
  assert.equal(desk.generate('alice', deviceId, token).code, 'DEVICE_REVOKED');
  assert.equal(desk.generate('bob', deviceId, token).code, 'DEVICE_REVOKED');
});

test('quota hot path: one account slot set equals ownsFastDeviceHash, rejects foreign slots and device bans', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-api-fastslots-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
  const T = Date.parse('2027-06-01T10:00:00+08:00');
  lic.ensureAccount('alice', T, {});
  lic.ensureAccount('bob', T, {});
  const bought = lic.grantPurchase('alice', 'd1', 'paid', T, { orderId: 'ord-api-fastslots' });
  assert.equal(lic.bindKey('alice', bought.key.str, token, 'pc', T).ok, true);
  const set = lic.fastDeviceHashSet('alice', T);
  assert.equal(set.has(deviceId), true);
  assert.equal(lic.ownsFastDeviceHash('alice', deviceId, T), true);
  assert.equal(set.has(sha('not-bound-token')), false);
  assert.equal(lic.ownsFastDeviceHash('bob', deviceId, T), false);
  assert.equal(lic.fastDeviceHashSet('bob', T).has(deviceId), false);
  lic.applyBan({ targetType: 'device', target: deviceId, code: 'B6', permanent: true, actor: 'test', evidence: 'fast-slot-ban' }, T);
  assert.equal(lic.fastDeviceHashSet('alice', T).has(deviceId), false);
  assert.equal(lic.ownsFastDeviceHash('alice', deviceId, T), false);
});

test('the three routes are mounted with a device proof and do not log the secret', () => {
  const server = fs.readFileSync(path.join(__dirname, '../server/ext/server.js'), 'utf8');
  assert.equal(server.includes('api-key-desk'), true);
  assert.equal(server.includes('proveApiDevice'), true);
  assert.equal(server.includes('deviceToken'), true);
  assert.equal(server.includes('/license/api/self-api-key/generate'), true);
  assert.equal(server.includes('/license/api/self-api-key/manual'), true);
  assert.equal(server.includes('/license/api/self-api-key/revoke'), true);
  assert.equal(server.includes('apiKeyDesk.parseDeviceRequest(body)'), true);
  assert.equal(server.includes('commands: out.commands'), true);
  const at = server.indexOf('/license/api/self-api-key/');
  const block = server.slice(at, at + 1800);
  assert.equal(block.includes('console.log'), false);
  assert.equal(block.includes('log({'), false);
  assert.equal(block.includes('deviceToken'), true);
});
