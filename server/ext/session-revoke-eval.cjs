'use strict';

const fs = require('node:fs');
const { isWebPushConfirmed } = require('./account-selfservice-core');

function evaluateSessionRevocation(receipt) {
  if (!receipt || receipt.ok === false || receipt.error || receipt.allRevoked !== true ||
      !isWebPushConfirmed(receipt.webPush) || !Number.isSafeInteger(receipt.revokedCount) ||
      receipt.revokedCount < 0) return { ok: false, code: 'SESSION_REVOKE' };
  return { ok: true, revokedCount: receipt.revokedCount };
}

function readRows(file) {
  let rows;
  try { rows = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    try { fs.lstatSync(file); } catch (probe) { if (probe.code === 'ENOENT') return {}; throw probe; }
    throw e;
  }
  if (!rows || typeof rows !== 'object' || Array.isArray(rows) ||
      !Object.values(rows).every(row => typeof row?.user === 'string' && Number.isFinite(row.exp))) {
    throw new Error('bad session data');
  }
  return rows;
}

function writeRows(file, rows) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(rows), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

// Deletion requires durable evidence. The usual best-effort logout helpers
// swallow write failures and forget the ids, so they cannot supply it here.
function revokeLocal({ username, sessions, sessionsFile, revokedXids, revokedFile,
  validateCache, ssoTokens, now, ttl }) {
  const mine = row => row?.user?.trim().toLowerCase() === username;
  const next = readRows(sessionsFile);
  const revoked = readRows(revokedFile);
  const xidIds = [];
  const extIds = new Set();
  for (const [id, row] of validateCache) {
    if (!mine(row)) continue;
    if (Object.hasOwn(revoked, id) && !mine(revoked[id])) throw new Error('xid owner changed');
    xidIds.push(id);
    revoked[id] = { user: username, at: now, exp: now + ttl };
  }
  for (const id of new Set([...Object.keys(next), ...Object.keys(sessions)])) {
    if (!mine(next[id]) && !mine(sessions[id])) continue;
    if ((next[id] && !mine(next[id])) || (sessions[id] && !mine(sessions[id]))) throw new Error('session owner changed');
    extIds.add(id);
    delete next[id];
  }
  // Commit before dropping the in-memory sources needed for a retry.
  if (xidIds.length) writeRows(revokedFile, revoked);
  for (const id of xidIds) {
    revokedXids[id] = revoked[id];
    validateCache.delete(id);
  }
  for (const [id, row] of ssoTokens) if (mine(row)) ssoTokens.delete(id);
  if (extIds.size) writeRows(sessionsFile, next);
  for (const id of extIds) delete sessions[id];
  return { xidIds, extIds: [...extIds] };
}

module.exports = { evaluateSessionRevocation, revokeLocal };
