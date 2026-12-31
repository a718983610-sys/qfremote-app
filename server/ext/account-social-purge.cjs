'use strict';

const http = require('node:http');
const https = require('node:https');
const { configuredSecrets, validOperation, sameOperation, secretsConfigured } = require('./account-delete-gate.cjs');

// The existing services are local. Do not send the deletion keys to arbitrary
// URLs or follow redirects. HTTPS uses the service's trusted CA.
function postPurge(base, route, op, keys = {}) {
  const fail = { ok: false, code: 'SOCIAL_IO' };
  if (!secretsConfigured(keys) || !validOperation(op)) return Promise.resolve(fail);
  const { internal, deletion } = configuredSecrets(keys);
  return new Promise(resolve => {
    try {
      const u = new URL(route, base);
      if (u.hostname !== '127.0.0.1' || !['https:', 'http:'].includes(u.protocol)) return resolve(fail);
      const bytes = Buffer.from(JSON.stringify(op));
      const req = (u.protocol === 'https:' ? https : http).request(u, {
        method: 'POST', headers: { 'content-type': 'application/json', 'content-length': bytes.length,
          'x-qf-internal-secret': internal, 'x-qf-delete-secret': deletion },
        signal: AbortSignal.timeout(5000),
      }, res => {
        let raw = '';
        res.on('data', chunk => { raw += chunk; if (raw.length > 8192) res.destroy(); });
        res.on('error', () => resolve(fail));
        res.on('aborted', () => resolve(fail));
        res.on('end', () => {
          try { resolve(res.statusCode === 200 ? JSON.parse(raw) : fail); }
          catch { resolve(fail); }
        });
      });
      req.on('error', () => resolve(fail));
      req.end(bytes);
    } catch { resolve(fail); }
  });
}

function createDeleteSocialStep({ enabled, postFriends, postForum } = {}) {
  async function purge(username, ctx) {
    if (!purge.available()) return { ok: false, code: 'NOT_ARMED', noEffect: true };
    const op = Object.freeze({ username, subject: ctx?.subject, operationId: ctx?.operationId,
      idempotencyKey: ctx?.idempotencyKey });
    if (!validOperation(op)) return { ok: false, code: 'SUBJECT_UNAVAILABLE', noEffect: true };
    for (const [service, send] of [['friends', postFriends], ['forum', postForum]]) {
      let proof;
      try { proof = await send(op); } catch { /* remote result uncertain */ }
      if (!sameOperation(op, proof) || proof.service !== service) {
        return { ok: false, code: service === 'friends' ? 'FRIENDS_INCOMPLETE' : 'FORUM_INCOMPLETE' };
      }
    }
    return { ok: true };
  }
  purge.available = () => typeof enabled === 'function' && enabled() === true &&
    typeof postFriends === 'function' && typeof postForum === 'function';
  // Both receivers revalidate the fenced registration on every attempt.
  // Their local purges remove owned records without adding entitlements.
  purge.idempotent = true;
  return purge;
}

module.exports = { createDeleteSocialStep, postPurge };
