'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

// Self-service API key desk. Mounted at /license/api/self-api-key/ on
// server/ext/server.js. generate shows the secret once and builds a manual
// for that account and device. The manual and the on-disk row never contain
// the secret. revoke makes later downloads fail.
const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{7,96}$/;

function hashSecret(secret) {
  return createHash('sha256').update(String(secret)).digest('hex');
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
  ].join('\n');
}

function createApiKeyDesk({ now = () => Date.now(), random = () => randomBytes(16).toString('hex'), dataDir = null } = {}) {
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
  load();
  return {
    generate(user, deviceId) {
      if (typeof user !== 'string' || !user.trim()) return { ok: false, code: 'VALIDATION' };
      if (typeof deviceId !== 'string' || !DEVICE_RE.test(deviceId)) return { ok: false, code: 'BAD_DEVICE' };
      const account = user.trim().toLowerCase();
      for (const row of rows.values()) {
        if (row.account === account && row.deviceId === deviceId && row.revoked !== true) row.revoked = true;
      }
      const id = String(random()).replace(/[^a-z0-9]/gi, '').slice(0, 16);
      const secret = String(random());
      if (id.length < 8 || secret.length < 8) return { ok: false, code: 'VALIDATION' };
      const row = { id, account, deviceId, hash: hashSecret(secret), revoked: false, at: now() };
      rows.set(account + '\n' + id, row);
      persist();
      const manual = manualFor(row);
      return {
        ok: true,
        id,
        secret,
        deviceId,
        account,
        shownOnce: true,
        manual,
        containsSecret: manual.includes(secret) || manual.includes(row.hash),
      };
    },
    downloadManual(user, id) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = rows.get(account + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      const manual = manualFor(row);
      return { ok: true, manual, containsSecret: manual.includes(row.hash) };
    },
    revoke(user, id) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = rows.get(account + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      row.revoked = true;
      persist();
      return { ok: true, revoked: true };
    },
  };
}

module.exports = { createApiKeyDesk, manualFor, DEVICE_RE };
