'use strict';

const crypto = require('node:crypto');

// Bridge-side session key is issued only after LEA admission passes.
// parseHostReceipt accepts a receipt only when the signature matches.
// This is an isolation module: it does not talk to a real host.

function admit(input) {
  input = input || {};
  const account = String(input.account || '').trim().toLowerCase();
  const deviceId = String(input.deviceId || '').trim();
  if (!account || !deviceId) return { ok: false, code: 'ADMISSION' };
  if (input.credentialValid !== true) return { ok: false, code: 'ADMISSION' };
  if (input.revoked === true || input.expired === true) return { ok: false, code: 'ADMISSION' };
  if (input.leaAllowed !== true) return { ok: false, code: 'LEA_DENY' };
  return { ok: true, account, deviceId };
}

function issueSessionKey(admission, secret) {
  if (!admission || admission.ok !== true) return { ok: false, code: (admission && admission.code) || 'ADMISSION' };
  if (typeof secret !== 'string' || secret.length < 16) return { ok: false, code: 'NO_SECRET' };
  const sessionKey = crypto.createHmac('sha256', secret)
    .update(admission.account + '\n' + admission.deviceId + '\n' + 'lea-admit')
    .digest('hex');
  return { ok: true, sessionKey, account: admission.account, deviceId: admission.deviceId };
}

function canonical(body) {
  const keys = Object.keys(body).filter((k) => k !== 'sig').sort();
  return keys.map((k) => k + '=' + String(body[k])).join('\n');
}

function signReceipt(body, secret) {
  const sig = crypto.createHmac('sha256', secret).update(canonical(body)).digest('base64');
  return Object.assign({}, body, { sig });
}

function parseHostReceipt(raw, secret, expect) {
  expect = expect || {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, code: 'SHAPE' };
  if (typeof raw.sig !== 'string' || !raw.sig) return { ok: false, code: 'UNSIGNED' };
  if (typeof secret !== 'string' || secret.length < 16) return { ok: false, code: 'NO_SECRET' };
  const expectSig = crypto.createHmac('sha256', secret).update(canonical(raw)).digest('base64');
  const a = Buffer.from(raw.sig);
  const b = Buffer.from(expectSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, code: 'BAD_SIG' };
  if (expect.account && raw.account !== expect.account) return { ok: false, code: 'ACCOUNT' };
  if (expect.deviceId && raw.deviceId !== expect.deviceId) return { ok: false, code: 'DEVICE' };
  if (expect.sessionKey && raw.sessionKey !== expect.sessionKey) return { ok: false, code: 'SESSION' };
  if (raw.ok !== true && raw.ok !== 'true') return { ok: false, code: 'NOT_OK' };
  return { ok: true, receipt: { account: raw.account, deviceId: raw.deviceId, op: raw.op, sessionKey: raw.sessionKey } };
}

// One-line JSON pipe frame, same shape the LEA client prints. Non-blocking:
// enqueue returns immediately; drain runs on the next turn.
function createPipeBridge() {
  const q = [];
  let draining = false;
  return {
    encode(obj) {
      const line = JSON.stringify(obj);
      if (line.length > 65536) return { ok: false, code: 'TOO_BIG' };
      return { ok: true, frame: line + '\n' };
    },
    decode(frame) {
      const line = String(frame || '').replace(/\r?\n$/, '');
      if (!line) return { ok: false, code: 'EMPTY' };
      try { return { ok: true, msg: JSON.parse(line) }; }
      catch (e) { return { ok: false, code: 'BAD_JSON' }; }
    },
    enqueue(obj) {
      const enc = this.encode(obj);
      if (!enc.ok) return enc;
      q.push(enc.frame);
      return { ok: true, queued: q.length, blocked: false };
    },
    drain(handler) {
      if (draining) return { ok: true, skipped: true };
      draining = true;
      const batch = q.splice(0, q.length);
      setImmediate(() => {
        try { batch.forEach((frame) => handler(this.decode(frame))); }
        finally { draining = false; }
      });
      return { ok: true, scheduled: batch.length, blocked: false };
    }
  };
}

function issueAfterLeaAdmit(leaAdmit, identity, secret) {
  if (!leaAdmit || leaAdmit.ok !== true) return { ok: false, code: 'LEA_DENY' };
  const account = String((identity && identity.account) || '').trim().toLowerCase();
  const deviceId = String((identity && identity.deviceId) || '').trim();
  if (!account || !deviceId) return { ok: false, code: 'ADMISSION' };
  return issueSessionKey({ ok: true, account, deviceId }, secret);
}

function signManualDelivery(input, secret) {
  input = input || {};
  const account = String(input.account || '').trim().toLowerCase();
  const deviceId = String(input.deviceId || '').trim();
  const manual = String(input.manual || '');
  if (!account || !deviceId || !manual) return { ok: false, code: 'VALIDATION' };
  const shownOnce = input.shownOnce === true;
  const containsSecret = input.containsSecret === true;
  if (shownOnce && !containsSecret) return { ok: false, code: 'SECRET_ONCE' };
  if (!shownOnce && containsSecret) return { ok: false, code: 'SECRET_LEAK' };
  const manualSha256 = crypto.createHash('sha256').update(manual).digest('hex');
  return signReceipt({
    ok: true,
    account,
    deviceId,
    manualSha256,
    shownOnce: shownOnce ? '1' : '0',
    op: 'api-manual',
  }, secret);
}

module.exports = {
  admit, issueSessionKey, issueAfterLeaAdmit, signReceipt, parseHostReceipt,
  signManualDelivery, createPipeBridge, canonical,
};
