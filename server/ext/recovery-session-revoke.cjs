'use strict';
const fs = require('node:fs'), path = require('node:path');
const { buildInvalidationReceipt } = require('./account-selfservice-core');
// Batch-4 receipt unification: password-change revocation (growth F09)
// is judged by the same evaluator as account deletion (F03) —
// allRevoked + confirmed webPush + sane revokedCount, one口径.
const { evaluateSessionRevocation } = require('./session-revoke-eval.cjs');
const map = v => !!v && typeof v === 'object' && !Array.isArray(v);
function read(file, memory) {
  try { const out = JSON.parse(fs.readFileSync(file, 'utf8')); if (!map(out)) throw new Error('invalid store'); return out; }
  catch (e) {
    if (e.code !== 'ENOENT' || Object.keys(memory).length) throw e;
    try { fs.lstatSync(file); throw new Error('unreadable store'); } catch (probe) { if (probe.code !== 'ENOENT') throw probe; }
    if (fs.readdirSync(path.dirname(file)).some(n => n.startsWith(path.basename(file) + '.tmp') ||
      n.startsWith(path.basename(file) + '.recovery-tmp'))) throw new Error('unfinished write');
    return {};
  }
}
function write(file, value) {
  const fd = fs.openSync(file + '.recovery-tmp', fs.constants.O_CREAT | fs.constants.O_TRUNC |
    fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(file + '.recovery-tmp', file);
  const dir = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}
async function revokeRecoverySessions(username, ports) {
  const failed = code => ({ ok: false, allRevoked: false, code });
  const user = String(username || '').trim().toLowerCase();
  if (!user || typeof ports?.closeWeb !== 'function' || typeof ports.closeNative !== 'function') {
    return failed('RECOVERY_REVOKE_UNAVAILABLE');
  }
  const mine = r => typeof r?.user === 'string' && r.user.trim().toLowerCase() === user;
  let next, revoked, xids, extIds;
  try {
    next = read(ports.sessionsFile, ports.sessions());
    revoked = read(ports.revokedFile, ports.revoked());
    const memoryRevoked = ports.revoked();
    if (!map(memoryRevoked) || !Object.values(memoryRevoked).every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new Error('invalid revocation memory');
    }
    for (const [id, until] of Object.entries(memoryRevoked)) revoked[id] = Math.max(revoked[id] || 0, until);
    if (!Object.values(next).every(r => map(r) && typeof r.user === 'string' && r.user.trim()) ||
        !Object.values(revoked).every(n => Number.isSafeInteger(n) && n > 0) ||
        !Number.isSafeInteger(ports.ttl) || ports.ttl <= 0) throw new Error('invalid session evidence');
    xids = [...ports.cache].filter(([, r]) => mine(r)).map(([id]) => id);
    extIds = Object.entries(next).filter(([, r]) => mine(r)).map(([id]) => id);
    for (const id of xids) revoked[id] = Date.now() + ports.ttl;
    for (const id of extIds) delete next[id];
    // Commit revocation evidence before forgetting ownership in memory.
    write(ports.revokedFile, revoked);
    write(ports.sessionsFile, next);
    ports.publish(next, revoked);
    for (const id of xids) ports.cache.delete(id);
    for (const [id, row] of ports.sso) if (mine(row)) ports.sso.delete(id);
  } catch { return failed('RECOVERY_SESSION_STORAGE_UNAVAILABLE'); }
  try {
    const native = await ports.closeNative(user);
    if (!Number.isSafeInteger(native) || native < 0) return failed('RECOVERY_NATIVE_PENDING');
    const webPush = await ports.closeWeb(user);
    const receipt = buildInvalidationReceipt({ xidIds: xids, extIds, webPush });
    if (evaluateSessionRevocation(receipt).ok !== true) return failed('RECOVERY_WEB_PENDING');
    const social = await ports.closeSocial?.(user);
    if (social?.ok !== true || social.allRevoked !== true) return failed('RECOVERY_SOCIAL_PENDING');
    return { ok: true, allRevoked: true, revokedCount: receipt.revokedCount, webPush: receipt.webPush };
  } catch { return failed('RECOVERY_REMOTE_PENDING'); }
}
module.exports = { revokeRecoverySessions };
