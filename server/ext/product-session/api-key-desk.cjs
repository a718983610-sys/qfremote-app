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
const { COMMAND_ITEM, defaults: defaultSettings, normalize: normalizeSettings, ITEMS } = require('../permission-settings');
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

function resolvePlanQuota(table, plan) {
  if (table == null) return { ok: true, quotaTotal: null, reason: 'NO_TABLE' };
  if (typeof table !== 'object' || Array.isArray(table)) return { ok: false, code: 'BAD_TABLE' };
  if (!Object.prototype.hasOwnProperty.call(table, plan)) return { ok: true, quotaTotal: null, reason: 'PLAN_ABSENT' };
  const n = Number(table[plan]);
  if (!Number.isFinite(n) || n < 0) return { ok: false, code: 'BAD_TABLE' };
  return { ok: true, quotaTotal: n, reason: 'TABLE' };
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
        settings: normalizeSettings(row.settings),
        quotaTotal: Number.isFinite(row.quotaTotal) ? row.quotaTotal : null,
        quotaUsed: Number.isFinite(row.quotaUsed) && row.quotaUsed >= 0 ? row.quotaUsed : 0,
        stopped: row.stopped === 'expired' || row.stopped === 'quota' || row.stopped === 'replaced' ? row.stopped : '',
        pro: { active: !!(row.pro && row.pro.active === true) },
        migratedFrom: typeof row.migratedFrom === 'string' ? row.migratedFrom : '',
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
        settings: row.settings,
        quotaTotal: row.quotaTotal,
        quotaUsed: row.quotaUsed,
        stopped: row.stopped,
        pro: row.pro,
        migratedFrom: row.migratedFrom,
      })),
    };
    const body = JSON.stringify(payload);
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, body, { mode: 0o640 });
    fs.renameSync(tmp, file);
  }
  function issueRow(account, deviceId, extra) {
    extra = extra || {};
    for (const row of rows.values()) {
      if (row.account === account && row.deviceId === deviceId && row.revoked !== true) row.revoked = true;
    }
    const id = String(random()).replace(/[^a-z0-9]/gi, '').slice(0, 16);
    const secret = String(random());
    if (id.length < 8 || secret.length < 8) return { ok: false, code: 'VALIDATION' };
    let quotaTotal = Number.isFinite(extra.quotaTotal) ? extra.quotaTotal : null;
    if (extra.plan != null) {
      const q = resolvePlanQuota(extra.planQuotaTable, String(extra.plan));
      if (!q.ok) return q;
      quotaTotal = q.quotaTotal;
    }
    const row = {
      id,
      account,
      deviceId,
      hash: hashSecret(secret),
      revoked: false,
      at: now(),
      settings: extra.settings ? normalizeSettings(extra.settings) : defaultSettings(),
      quotaTotal,
      quotaUsed: 0,
      stopped: '',
      pro: { active: !!(extra.pro && extra.pro.active === true) },
      migratedFrom: typeof extra.migratedFrom === 'string' ? extra.migratedFrom : '',
    };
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
      settings: row.settings,
      pro: row.pro,
      quotaTotal: row.quotaTotal,
      quotaUsed: 0,
      migratedFrom: row.migratedFrom,
    };
  }
  function liveRow(account, id) {
    return rows.get(account + '\n' + id) || null;
  }
  load();
  return {
    generate(user, deviceId, token, opts) {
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
      const issued = issueRow(grant.account, grant.deviceId, opts);
      if (!issued.ok) return issued;
      return Object.assign({}, issued, { containsSecret: issued.manual.includes(issued.secret) || issued.manual.includes(token) });
    },
    generateOwned(user, deviceId, ownedIds, opts) {
      const grant = decideOwnedGrant({ account: user, deviceId, ownedIds });
      if (!grant.ok) return { ok: false, code: grant.code, devices: grant.devices, reason: grant.reason };
      return issueRow(grant.account, grant.deviceId, opts);
    },
    list(user) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const items = [];
      for (const row of rows.values()) {
        if (row.account !== account) continue;
        items.push({
          id: row.id,
          deviceId: row.deviceId,
          revoked: row.revoked === true,
          stopped: row.stopped || '',
          quotaUsed: row.quotaUsed || 0,
          quotaTotal: row.quotaTotal,
          settings: row.settings,
          pro: row.pro,
          at: row.at,
        });
      }
      return { ok: true, account, items };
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
    setSettings(user, id, patch) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      const cur = normalizeSettings(row.settings);
      const next = { master: cur.master, items: Object.assign({}, cur.items) };
      if (patch && patch.openAll === true) {
        const opened = defaultSettings();
        next.master = opened.master;
        next.items = opened.items;
      } else if (patch && typeof patch === 'object') {
        if (typeof patch.master === 'boolean') next.master = patch.master;
        if (patch.items && typeof patch.items === 'object') {
          for (const k of ITEMS) if (typeof patch.items[k] === 'boolean') next.items[k] = patch.items[k];
        }
      }
      row.settings = next;
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'quotaTotal')) {
        if (patch.quotaTotal === null) row.quotaTotal = null;
        else if (Number.isFinite(Number(patch.quotaTotal)) && Number(patch.quotaTotal) >= 0) row.quotaTotal = Number(patch.quotaTotal);
        if (row.stopped === 'quota' && (row.quotaTotal == null || row.quotaUsed < row.quotaTotal)) row.stopped = '';
      }
      persist();
      return { ok: true, id: row.id, settings: row.settings, boundTo: 'key' };
    },
    openAll(user, id) {
      return this.setSettings(user, id, { openAll: true });
    },
    stopKey(user, id, why) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      row.stopped = why === 'quota' ? 'quota' : 'expired';
      persist();
      return { ok: true, id: row.id, stopped: row.stopped, switchKey: true };
    },
    replaceKey(user, id) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      if (!row) return { ok: false, code: 'NOT_FOUND' };
      if (row.revoked && row.stopped === 'replaced') return { ok: false, code: 'NOT_FOUND' };
      if (row.revoked && row.stopped !== 'expired' && row.stopped !== 'quota') return { ok: false, code: 'NOT_FOUND' };
      const carried = {
        settings: normalizeSettings(row.settings),
        quotaTotal: row.quotaTotal,
        pro: row.pro,
        migratedFrom: row.id,
      };
      row.revoked = true;
      row.stopped = 'replaced';
      const issued = issueRow(account, row.deviceId, carried);
      if (!issued.ok) return issued;
      return Object.assign({}, issued, { replaced: id, switched: true });
    },
    aiUse(user, id, secret, cost) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      const verified = this.verify(user, id, secret);
      if (!verified.ok || !row) {
        return { ok: false, code: 'KEY_STOPPED', switchKey: true, reason: '旧密钥已失效。请换上新密钥和新说明书。' };
      }
      if (row.stopped === 'expired' || row.stopped === 'quota') {
        return {
          ok: false,
          code: row.stopped === 'quota' ? 'QUOTA' : 'KEY_EXPIRED',
          switchKey: true,
          reason: '旧密钥已停用。把新密钥和新说明书交给 AI，关闭旧密钥后重连，额度按新密钥重算。',
        };
      }
      const n = Number.isFinite(cost) && cost > 0 ? cost : 1;
      if (row.quotaTotal != null && row.quotaUsed + n > row.quotaTotal) {
        row.stopped = 'quota';
        persist();
        return { ok: false, code: 'QUOTA', switchKey: true, reason: '额度用完。请换新密钥，额度按新密钥重算。旧密钥立即停用。' };
      }
      row.quotaUsed += n;
      persist();
      return { ok: true, quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal, deviceId: row.deviceId, settings: row.settings, pro: row.pro };
    },
  };
}

// 设置口回包的额度标注：密钥上已存上限就如实报 STORED；没有上限且没有权威额度表才报 NO_TABLE。
function describeQuotaSource(quotaTotal) {
  if (Number.isFinite(quotaTotal)) return { quotaSource: 'STORED', quotaTotal };
  return { quotaSource: 'NO_TABLE', quotaTotal: null };
}

module.exports = { createApiKeyDesk, manualFor, DEVICE_RE, decideApiDeviceGrant, resolvePlanQuota, describeQuotaSource };
