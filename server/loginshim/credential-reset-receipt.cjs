'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const map = v => !!v && typeof v === 'object' && !Array.isArray(v);
const operation = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
function parseDocuments(text) {
  const docs = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (!map(row)) throw new Error('invalid NeDB record');
    if (typeof row._id === 'string' && row._id) {
      if (row.$$deleted === true) docs.delete(row._id);
      else if (row.$$deleted !== undefined) throw new Error('invalid NeDB tombstone');
      else docs.set(row._id, row);
    } else if (Object.keys(row).length === 1 && (
      (map(row.$$indexCreated) && typeof row.$$indexCreated.fieldName === 'string' && row.$$indexCreated.fieldName) ||
      (typeof row.$$indexRemoved === 'string' && row.$$indexRemoved))) {
      // NeDB index metadata is not an account document.
    } else throw new Error('unknown NeDB record');
  }
  return docs;
}
function revisionOf(user) {
  if (!map(user) || user.type !== 'user' || typeof user._id !== 'string' ||
      typeof user.salt !== 'string' || !user.salt || typeof user.hash !== 'string' || !user.hash) {
    throw new Error('credential record unavailable');
  }
  return createHash('sha256').update(JSON.stringify([user._id, user.creation ?? null, user.salt, user.hash])).digest('hex');
}
function readCredentialResetState(file, username, operationId) {
  const user = String(username || '').trim().toLowerCase();
  if (!user || /[\u0000-\u001f\u007f]/.test(user) || (operationId != null && !operation(operationId))) throw new Error('invalid request');
  const record = parseDocuments(fs.readFileSync(file, 'utf8')).get('user//' + user);
  const revision = revisionOf(record), receipt = record.qfrCredentialResetReceipt;
  return { ok: true, username: user, revision,
    ...(operationId == null ? {} : { operationId, applied: receipt?.operationId === operationId &&
      receipt.revision === revision && typeof receipt.previousRevision === 'string' &&
      /^[a-f0-9]{64}$/.test(receipt.previousRevision) && Number.isSafeInteger(receipt.at) && receipt.at > 0 }) };
}
module.exports = { parseDocuments, revisionOf, readCredentialResetState, validOperationId: operation };
