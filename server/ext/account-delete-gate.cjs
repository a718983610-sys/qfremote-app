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
  return s.internal.length > 0 && s.deletion.length > 0;
}

function same(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length || left.length === 0) return false;
  return crypto.timingSafeEqual(left, right);
}

function decideDualKey(headers, opts) {
  const s = configuredSecrets(opts);
  if (!s.internal || !s.deletion) return { ok: false, status: 403, code: 'NOT_ARMED' };
  const h = headers || {};
  const a = String(h['x-qf-internal-secret'] || '');
  const b = String(h['x-qf-delete-secret'] || '');
  if (!same(a, s.internal) || !same(b, s.deletion)) return { ok: false, status: 403, code: 'DUAL_KEY' };
  return { ok: true };
}

module.exports = { decideDualKey, secretsConfigured, configuredSecrets };
