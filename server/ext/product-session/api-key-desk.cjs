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

function manualFor(row) {
  return [
    'QFRemote API 专属说明书',
    '账号：' + row.account,
    '设备：' + row.deviceId,
    '密钥编号：' + row.id,
    '这份说明书只对上面这一对账号和设备有效。换账号或换设备要重新生成。',
    '秘密不在说明书里。生成响应里只出现一次。把那一次的秘密和本说明书一起交给要连接的程序。不要把秘密发到帮助页。',
    '路由已挂在扩展服务。调用必须带当前登录会话。现网是否已经部署，以父线在东京验真为准。',
    'POST /license/api/self-api-key/generate',
    'GET /license/api/self-api-key/manual?id=' + row.id,
    'POST /license/api/self-api-key/revoke',
    'POST /license/api/self-api-key/settings：master 与 items 设置；openAll 全开。默认全部开启。',
    'POST /license/api/self-api-key/replace：换钥响应只显示一次新密钥；设备和用户设置保留。',
    'GET /license/api/self-api-key/status：查看设置与已存额度；无权威额度表时不编造额度。',
    '命令：' + Object.keys(COMMAND_ITEM).sort().join(', '),
  ].join('\n');
}

const { defaults, normalize, ITEMS, COMMAND_ITEM } = require('../permission-settings');

function describeQuotaSource(quotaTotal) {
  return Number.isFinite(quotaTotal) && quotaTotal >= 0
    ? { quotaSource: 'STORED', quotaTotal }
    : { quotaSource: 'NO_TABLE', quotaTotal: null };
}

function createApiKeyDesk({ now = () => Date.now(), random = () => randomBytes(16).toString('hex'), dataDir = null, lookupDevice = null } = {}) {
  const file = dataDir ? path.join(dataDir, 'self-api-keys.json') : null;
  let rows = new Map();
  if (file) {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const row of parsed && Array.isArray(parsed.rows) ? parsed.rows : []) {
      if (!row || typeof row.account !== 'string' || typeof row.id !== 'string' || typeof row.hash !== 'string') continue;
      rows.set(row.account + '\n' + row.id, {
        id: row.id, account: row.account, deviceId: row.deviceId || '', hash: row.hash,
        revoked: row.revoked === true, at: Number(row.at) || 0,
        settings: normalize(row.settings),
        quotaTotal: describeQuotaSource(row.quotaTotal).quotaTotal,
        quotaUsed: Number.isFinite(row.quotaUsed) && row.quotaUsed >= 0 ? row.quotaUsed : 0,
        migratedFrom: typeof row.migratedFrom === 'string' ? row.migratedFrom : '',
      });
    }
  }
  function commit(next) {
    if (file) {
      const tmp = file + '.tmp';
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(tmp, JSON.stringify({ rows: [...next.values()] }), { mode: 0o640 });
        fs.renameSync(tmp, file);
      } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} return false; }
    }
    rows = next;
    return true;
  }
  const accountOf = (user) => typeof user === 'string' ? user.trim().toLowerCase() : '';
  const live = (account, id) => { const row = rows.get(account + '\n' + id); return row && !row.revoked ? row : null; };
  function issue(account, deviceId, old) {
    const id = String(random()).replace(/[^a-z0-9]/gi, '').slice(0, 16);
    const secret = String(random());
    if (id.length < 8 || secret.length < 8 || rows.has(account + '\n' + id)) return { ok: false, code: 'VALIDATION' };
    const row = { id, account, deviceId, hash: hashSecret(secret), revoked: false, at: now(),
      settings: old ? normalize(old.settings) : defaults(), quotaTotal: old ? old.quotaTotal : null,
      quotaUsed: 0, migratedFrom: old ? old.id : '' };
    const next = new Map(rows);
    for (const [key, existing] of next) {
      if (existing.account === account && existing.deviceId === deviceId && !existing.revoked) next.set(key, { ...existing, revoked: true });
    }
    next.set(account + '\n' + id, row);
    if (!commit(next)) return { ok: false, code: 'KEY_IO' };
    return { ok: true, id, secret, account, deviceId, shownOnce: true, manual: manualFor(row),
      containsSecret: false, settings: normalize(row.settings), quotaTotal: row.quotaTotal, quotaUsed: 0, migratedFrom: row.migratedFrom };
  }
  return {
    generate(user, deviceId, token) {
      const account = accountOf(user);
      if (!account) return { ok: false, code: 'VALIDATION' };
      if (typeof deviceId !== 'string' || !DEVICE_RE.test(deviceId) || !tokenShapeOk(token)) return { ok: false, code: 'BAD_DEVICE' };
      if (typeof lookupDevice !== 'function') return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' };
      let device;
      try { device = lookupDevice(account, deviceId, token); }
      catch (e) { return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' }; }
      const grant = decideApiDeviceGrant({ account, deviceId, token, device });
      return grant.ok ? issue(grant.account, grant.deviceId) : { ok: false, code: grant.code };
    },
    list(user) {
      const account = accountOf(user);
      return { ok: true, account, items: [...rows.values()].filter(r => r.account === account).map(r => ({
        id: r.id, deviceId: r.deviceId, revoked: r.revoked, at: r.at, settings: normalize(r.settings),
        quotaTotal: r.quotaTotal, quotaUsed: r.quotaUsed, migratedFrom: r.migratedFrom,
      })) };
    },
    downloadManual(user, id) {
      const row = live(accountOf(user), id);
      return row ? { ok: true, manual: manualFor(row), deviceId: row.deviceId, containsSecret: false }
        : { ok: false, code: 'NOT_FOUND' };
    },
    revoke(user, id) {
      const account = accountOf(user), row = live(account, id);
      if (!row) return { ok: false, code: 'NOT_FOUND' };
      const next = new Map(rows); next.set(account + '\n' + id, { ...row, revoked: true });
      return commit(next) ? { ok: true, revoked: true } : { ok: false, code: 'KEY_IO' };
    },
    verify(user, id, secret) {
      const row = live(accountOf(user), id);
      if (!row || typeof secret !== 'string' || !secret) return { ok: false, code: 'NOT_FOUND' };
      const got = Buffer.from(hashSecret(secret)), want = Buffer.from(row.hash);
      if (got.length !== want.length || !require('node:crypto').timingSafeEqual(got, want)) return { ok: false, code: 'NOT_FOUND' };
      return { ok: true, account: row.account, deviceId: row.deviceId, id: row.id };
    },
    setSettings(user, id, patch) {
      const account = accountOf(user), row = live(account, id);
      if (!row) return { ok: false, code: 'NOT_FOUND' };
      const settings = normalize(row.settings);
      if (patch && typeof patch.master === 'boolean') settings.master = patch.master;
      for (const item of ITEMS) if (patch && patch.items && typeof patch.items[item] === 'boolean') settings.items[item] = patch.items[item];
      const next = new Map(rows); next.set(account + '\n' + id, { ...row, settings });
      return commit(next) ? { ok: true, id, settings, boundTo: 'key', ...describeQuotaSource(row.quotaTotal), quotaUsed: row.quotaUsed }
        : { ok: false, code: 'KEY_IO' };
    },
    openAll(user, id) { return this.setSettings(user, id, defaults()); },
    replaceKey(user, id) {
      const row = live(accountOf(user), id);
      if (!row) return { ok: false, code: 'NOT_FOUND' };
      const out = issue(row.account, row.deviceId, row);
      return out.ok ? { ...out, replaced: id, switched: true } : out;
    },
  };
}

module.exports = { createApiKeyDesk, manualFor, DEVICE_RE, decideApiDeviceGrant, describeQuotaSource };
