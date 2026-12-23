'use strict';

const { createHash, randomBytes } = require('node:crypto');

// Self-service API key desk. Not mounted on server/ext/server.js.
// generate shows the secret once. download returns a manual and not the secret.
// revoke makes later downloads fail. Nothing here talks to a live mailbox or provider.
function hashSecret(secret) {
  return createHash('sha256').update(String(secret)).digest('hex');
}

function manualFor(id) {
  return [
    'QFRemote API 专属说明书',
    '状态：未接到生产入口。不要对现网执行。',
    '密钥编号：' + id,
    '生成：登录后的客户端或网页里点「生成 API 密钥」。秘密只显示一次。',
    '下载：点「下载专属说明书」。说明书不含秘密。',
    '撤销：点「撤销这把密钥」。撤销后下载和调用都停止。',
    '给 AI 桥接时只交这份说明书，不交秘密，也不发到帮助页。',
    '命令清单（尚未挂路由）：',
    'POST /license/api/self-api-key/generate',
    'GET /license/api/self-api-key/manual',
    'POST /license/api/self-api-key/revoke',
  ].join('\n');
}

function createApiKeyDesk({ now = () => Date.now(), random = () => randomBytes(16).toString('hex') } = {}) {
  const rows = new Map();
  return {
    generate(user) {
      if (typeof user !== 'string' || !user.trim()) return { ok: false, code: 'VALIDATION' };
      const id = random().slice(0, 16);
      const secret = random();
      rows.set(user + '\n' + id, { id, hash: hashSecret(secret), revoked: false, at: now() });
      return { ok: true, id, secret, shownOnce: true };
    },
    downloadManual(user, id) {
      const row = rows.get(user + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      const manual = manualFor(id);
      return { ok: true, manual, containsSecret: manual.includes('秘密值') === false && !manual.includes(row.hash) };
    },
    revoke(user, id) {
      const row = rows.get(user + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      row.revoked = true;
      return { ok: true, revoked: true };
    },
  };
}

module.exports = { createApiKeyDesk, manualFor };
