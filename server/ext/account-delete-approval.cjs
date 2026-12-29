'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Reviewed code, never a value supplied by the sweep's caller or environment.
// No release has been approved. Keep the pin out of the hashed payload.
const approvedSha256 = null;
const files = [
  'server.js', 'account-selfservice-core.js', 'account-deletion-journal.cjs',
  'account-delete-steps.cjs', 'session-revoke-eval.cjs',
  'account-social-purge.cjs', 'account-delete-gate.cjs', 'account-feedback.cjs',
  'license-core.js', 'profile-core.js', 'files-core.js', 'product-session/api-key-desk.cjs',
  'lea/lea-core.js', '../loginshim/server.js', '../register/server.js',
  '../friends/server.js', '../friends/chat/chat-server.js', '../friends/support/support-store.js',
  '../forum/server.js',
];

function hashBundle(read = file => fs.readFileSync(path.resolve(__dirname, file))) {
  const manifest = files.map(file => [file, createHash('sha256').update(read(file)).digest('hex')]);
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

function checkApproval(env, pin = approvedSha256, read) {
  if (env.QFEXT_ACCOUNT_DELETE_EXECUTE !== '1') return { ok: false, code: 'DELETE_DISABLED' };
  if (typeof pin !== 'string' || !/^[0-9a-f]{64}$/.test(pin)) return { ok: false, code: 'DELETE_NOT_APPROVED' };
  try {
    if (env.QFEXT_ACCOUNT_DELETE_SHA256 === pin && hashBundle(read) === pin) return { ok: true };
  } catch { /* an unreadable bundle cannot be matched to an approval */ }
  return { ok: false, code: 'DELETE_DIGEST_MISMATCH' };
}

module.exports = { checkApproval, hashBundle };
