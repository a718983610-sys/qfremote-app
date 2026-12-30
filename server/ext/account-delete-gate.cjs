'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

function readTrim(file) {
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) { return ''; }
}

function configuredSecrets(opts) {
  const o = opts || {};
  const internal = o.internalSecret != null
    ? String(o.internalSecret)
    : (process.env.QFLIC_INTERNAL_SECRET || readTrim(o.internalFile || process.env.QFLIC_SECRET_FILE || ''));
  const deletion = o.deleteSecret != null
    ? String(o.deleteSecret)
    : (process.env.QFEXT_DELETE_SECRET || readTrim(o.deleteFile || process.env.QFEXT_DELETE_SECRET_FILE || ''));
  return { internal, deletion };
}

function secretsConfigured(opts) {
  const s = configuredSecrets(opts);
  return s.internal.trim().length > 0 && s.deletion.trim().length > 0 && s.internal !== s.deletion;
}

function same(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length || left.length === 0) return false;
  return crypto.timingSafeEqual(left, right);
}

function decideDualKey(headers, opts) {
  const s = configuredSecrets(opts);
  if (!secretsConfigured({ internalSecret: s.internal, deleteSecret: s.deletion })) return { ok: false, status: 403, code: 'NOT_ARMED' };
  const h = headers || {};
  const a = String(h['x-qf-internal-secret'] || '');
  const b = String(h['x-qf-delete-secret'] || '');
  if (!same(a, s.internal) || !same(b, s.deletion)) return { ok: false, status: 403, code: 'DUAL_KEY' };
  return { ok: true };
}

function validOperation(op) {
  return typeof op?.username === 'string' && /^[a-z0-9@._+-]{1,80}$/.test(op.username) &&
    typeof op.subject === 'string' && op.subject.trim() && op.subject.length <= 256 &&
    typeof op.operationId === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(op.operationId) &&
    op.idempotencyKey === op.operationId + '/delete-social';
}

function sameOperation(op, proof) {
  return validOperation(op) && proof?.ok === true && !proof.error &&
    ['username', 'subject', 'operationId', 'idempotencyKey'].every(k => op[k] === proof[k]);
}

function approvedRelease() {
  try { return require('./account-delete-approval.cjs').checkApproval(process.env).ok; }
  catch { return false; }
}

// The two transport keys alone do not attest a disabled registration.
// verifyOperation must be supplied by the trusted account authority, never
// from a request body. Without it there is no live destructive receiver.
const active = new Set();
async function receive(req, { service, readBody, purge, keys, approved = approvedRelease, verifyOperation }) {
  const fail = (status, code) => ({ status, body: { ok: false, code } });
  const gate = decideDualKey(req.headers, keys);
  if (!gate.ok) return fail(gate.status, gate.code);
  if (approved() !== true) return fail(403, 'DELETE_NOT_APPROVED');
  if (typeof verifyOperation !== 'function') return fail(503, 'SUBJECT_UNAVAILABLE');
  try {
    const { username, subject, operationId, idempotencyKey } = await readBody(req);
    const op = Object.freeze({ username, subject, operationId, idempotencyKey });
    if (!validOperation(op)) return fail(400, 'VALIDATION');
    const lockKey = service + '/' + username;
    if (active.has(lockKey)) return fail(409, 'PURGE_BUSY');
    active.add(lockKey);
    try {
      const proof = await verifyOperation(op);
      if (!sameOperation(op, proof) || proof.fenced !== true) return fail(409, 'SUBJECT_CHANGED');
      const out = await purge(username);
      if (out?.ok !== true || out.error) return fail(out?.code === 'DB_NOT_READY' ? 503 : 409, out?.code || 'PURGE_FAILED');
      return { status: 200, body: { ok: true, service, ...op } };
    } finally { active.delete(lockKey); }
  } catch { return fail(503, 'PURGE_UNAVAILABLE'); }
}

module.exports = { decideDualKey, secretsConfigured, configuredSecrets, receive, validOperation, sameOperation };
