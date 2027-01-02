'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Reviewed code, never a value supplied by the sweep's caller or environment.
// Batch-4 bundle = full deletion execution set (26 in-tree + 6 production-
// layout paths that fail closed when unreadable; in the integration tree
// those 6 now resolve to the social/register/loginshim files in-tree).
// Batch 4 added the wired skeleton modules theme-purge / freeze-purge /
// ledger-closed-issuer / history-unlink (default-off / injected-port only).
// The unwired local-JSON legacy module is not an execution file and is
// deliberately absent. 2027-01-02 gate5 steps wiring added the ext
// authority + composition modules and wired the G3 license-close
// skeleton behind an injected fixture port, so all three are now
// execution files. Adding/removing an
// execution file requires updating this list and re-approving the pin.
// No release has been approved. Keep the pin out of the hashed payload.
const approvedSha256 = null;
const files = [
  'server.js', 'account-selfservice-core.js', 'account-selfservice-page.js',
  'account-deletion-journal.cjs', 'account-delete-steps.cjs',
  'account-delete-approval.cjs', 'deletion-wiring.cjs', 'mount-candidates.cjs',
  'session-revoke-eval.cjs', 'account-social-purge.cjs', 'account-delete-gate.cjs',
  'account-feedback.cjs', 'account-feedback-http.cjs', 'feedback/feedback-core.js',
  'feedback/http-relay-8451-adapter.js', 'license-core.js', 'profile-core.js',
  'files-core.js', 'theme-core.js', 'theme-ai-core.js',
  'theme-purge.cjs', 'freeze-purge.cjs', 'ledger-closed-issuer.cjs',
  'history-unlink.cjs', 'ext-account-authority.cjs',
  'deletion-steps-wiring.cjs', 'g3-license-close.cjs',
  'product-session/api-key-desk.cjs', 'lea/lea-core.js',
  '../loginshim/server.js', '../register/server.js',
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
