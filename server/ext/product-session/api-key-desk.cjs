'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

// Self-service API key desk. Mounted at /license/api/self-api-key/ on
// server/ext/server.js. A key is issued only after lookupDevice proves the
// device token belongs to this account. The secret is returned once. The
// manual names that account and device only. Disk stores the hash, never
// the secret or the device token.
const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{7,96}$/;

function hashSecret(secret) {
  return createHash('sha256').update(String(secret)).digest('hex');
}

function tokenShapeOk(token) {
  return typeof token === 'string' && token.length >= 8 && token.length <= 256 && !/[\u0000\r\n]/.test(token);
}

function decideApiDeviceGrant({ account, deviceId, token, device } = {}) {
  if (typeof account !== 'string' || !account.trim()) return { ok: false, code: 'VALIDATION' };
  if (typeof deviceId !== 'string' || !DEVICE_RE.test(deviceId)) return { ok: false, code: 'BAD_DEVICE' };
  if (!tokenShapeOk(token)) return { ok: false, code: 'BAD_DEVICE' };
  if (!device || device.lookup !== true) return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' };
  if (device.revoked === true) return { ok: false, code: 'DEVICE_REVOKED' };
  if (device.bound !== true) return { ok: false, code: 'UNBOUND' };
  const owner = typeof device.owner === 'string' ? device.owner.trim().toLowerCase() : '';
  const me = account.trim().toLowerCase();
  if (!owner || owner !== me) return { ok: false, code: 'NOT_OWNED' };
  const presented = hashSecret(token);
  const confirmed = typeof device.deviceId === 'string' ? device.deviceId : '';
  const tokenHash = typeof device.tokenHash === 'string' ? device.tokenHash : '';
  // The desk hashes the presented token itself. A lookup that echoes the
  // requested id is not proof, unless that id is the token hash.
  if (confirmed !== presented || tokenHash !== presented || deviceId !== presented) {
    return { ok: false, code: 'TOKEN_MISMATCH' };
  }
  return { ok: true, account: me, deviceId: presented };
}

const { decideOwnedGrant } = require('./direct-use.cjs');
const { COMMAND_ITEM } = require('../permission-settings');
const { buildManual } = require('../../webapp/entry-contract.js');

function commandList() {
  return Object.keys(COMMAND_ITEM).sort();
}

function manualFor(row, secret) {
  const built = buildManual({
    account: row.account,
    deviceId: row.deviceId,
    id: row.id,
    commands: commandList(),
    secret: secret || '',
  });
  return built.manual;
}

function createApiKeyDesk({ now = () => Date.now(), random = () => randomBytes(16).toString('hex'), dataDir = null, lookupDevice = null } = {}) {
  const file = dataDir ? path.join(dataDir, 'self-api-keys.json') : null;
  const rows = new Map();
  function load() {
    if (!file) return;
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return; throw e; }
    if (!parsed || !Array.isArray(parsed.rows)) return;
    for (const row of parsed.rows) {
      if (!row || typeof row.account !== 'string' || typeof row.id !== 'string' || typeof row.hash !== 'string') continue;
      rows.set(row.account + '\n' + row.id, {
        id: row.id,
        account: row.account,
        deviceId: typeof row.deviceId === 'string' ? row.deviceId : '',
        hash: row.hash,
        revoked: row.revoked === true,
        at: Number(row.at) || 0,
      });
    }
  }
  function persist() {
    if (!file) return;
    const payload = {
      rows: [...rows.values()].map((row) => ({
        id: row.id,
        account: row.account,
        deviceId: row.deviceId,
        hash: row.hash,
        revoked: row.revoked === true,
        at: row.at,
      })),
    };
    const body = JSON.stringify(payload);
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, body, { mode: 0o640 });
    fs.renameSync(tmp, file);
  }
  function issueRow(account, deviceId) {
    for (const row of rows.values()) {
      if (row.account === account && row.deviceId === deviceId && row.revoked !== true) row.revoked = true;
    }
    const id = String(random()).replace(/[^a-z0-9]/gi, '').slice(0, 16);
    const secret = String(random());
    if (id.length < 8 || secret.length < 8) return { ok: false, code: 'VALIDATION' };
    const row = { id, account, deviceId, hash: hashSecret(secret), revoked: false, at: now() };
    rows.set(account + '\n' + id, row);
    persist();
    const manual = manualFor(row, secret);
    return {
      ok: true,
      id,
      secret,
      deviceId,
      account,
      shownOnce: true,
      manual,
      containsSecret: manual.includes(secret),
    };
  }
  load();
  return {
    generate(user, deviceId, token) {
      if (typeof user !== 'string' || !user.trim()) return { ok: false, code: 'VALIDATION' };
      if (typeof deviceId !== 'string' || !DEVICE_RE.test(deviceId)) return { ok: false, code: 'BAD_DEVICE' };
      if (!tokenShapeOk(token)) return { ok: false, code: 'BAD_DEVICE' };
      if (typeof lookupDevice !== 'function') return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' };
      const account = user.trim().toLowerCase();
      let device = null;
      try { device = lookupDevice(account, deviceId, token); }
      catch (e) { return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' }; }
      const grant = decideApiDeviceGrant({ account, deviceId, token, device });
      if (!grant.ok) return { ok: false, code: grant.code };
      const issued = issueRow(grant.account, grant.deviceId);
      if (!issued.ok) return issued;
      return Object.assign({}, issued, { containsSecret: issued.manual.includes(issued.secret) || issued.manual.includes(token) });
    },
    generateOwned(user, deviceId, ownedIds) {
      const grant = decideOwnedGrant({ account: user, deviceId, ownedIds });
      if (!grant.ok) return { ok: false, code: grant.code, devices: grant.devices, reason: grant.reason };
      return issueRow(grant.account, grant.deviceId);
    },
    downloadManual(user, id) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = rows.get(account + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      const manual = manualFor(row);
      return { ok: true, manual, deviceId: row.deviceId, containsSecret: manual.includes(row.hash) };
    },
    revoke(user, id) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = rows.get(account + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      row.revoked = true;
      persist();
      return { ok: true, revoked: true };
    },
    revokeAccount(user) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      if (!account) return { ok: false, code: 'VALIDATION' };
      let n = 0;
      for (const row of rows.values()) {
        if (row.account === account && row.revoked !== true) { row.revoked = true; n++; }
      }
      if (n) persist();
      return { ok: true, revoked: n };
    },
    verify(user, id, secret) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = rows.get(account + '\n' + id);
      if (!row || row.revoked || typeof secret !== 'string' || !secret) return { ok: false, code: 'NOT_FOUND' };
      const got = Buffer.from(hashSecret(secret));
      const want = Buffer.from(row.hash);
      if (got.length !== want.length || !require('node:crypto').timingSafeEqual(got, want)) return { ok: false, code: 'NOT_FOUND' };
      return { ok: true, account: row.account, deviceId: row.deviceId, id: row.id };
    },
  };
}

module.exports = { createApiKeyDesk, manualFor, DEVICE_RE, decideApiDeviceGrant };
