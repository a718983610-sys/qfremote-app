'use strict';
// Enrollment-bundle transport authentication (round12, round11
// residual 2).
//
// round11's pin-admin verifies proof-of-possession (the host key
// signs its own enrollment statement; rotation needs old+new dual
// proof) but deliberately does not authenticate the presenter:
// accepting bundles from an unauthenticated upload would let anyone
// pin their key to someone else's device. This module is the
// missing transport leg. A bundle is accepted only inside an
// already-authenticated LEA device session AND carrying a
// channel-binding signature from that device's LEA credential key:
//
//   transport = { leaDeviceId, nonce, expiresAt, signature }
//   signature = P-256/SHA-256 sign over
//     'qfr.host-pin-transport/1\n' + canon(
//       [leaDeviceId, sha256(bundleJson), nonce, expiresAt])
//
// Server-side checks, all fail-closed:
//  - transport.leaDeviceId === the authenticated session's device
//    === bundle.leaDeviceId (a bundle for another device presented
//    in this session is refused, however valid its proofs);
//  - the LEA credential public key comes from the device ledger
//    (injected lookup; no ledger entry, no acceptance);
//  - expiresAt within a 5-minute window, nonce single-use
//    (replay cache), signature verifies;
//  - only then pin-admin register/rotate runs its own checks
//    (proof-of-possession; rotation old+new dual proof -- three
//    signatures total for a rotation: old host key, new host key,
//    LEA channel key).
// The LEA credential key is distinct from the host consent key:
// compromising the enrollment path alone cannot forge consent, and
// rotating the host key does not need a new LEA credential.
const { createHash, createPublicKey, verify, randomUUID } =
  require('node:crypto');

const sha = buf => createHash('sha256').update(buf).digest('hex');
const canon = x => Array.isArray(x)
  ? '[' + x.map(canon).join(',') + ']' : JSON.stringify(x);
const WINDOW_MS = 5 * 60 * 1000;

function bundleHash(bundle) {
  return sha(Buffer.from(JSON.stringify(bundle), 'utf8'));
}
function transportBytes(leaDeviceId, hash, nonce, expiresAt) {
  return Buffer.from('qfr.host-pin-transport/1\n' + canon(
    [leaDeviceId, hash, nonce, expiresAt]), 'utf8');
}
// Host side: build the transport envelope. signFn(bytes) returns a
// base64url P-1363 signature from the LEA credential key (kept in
// the LEA client's key store; this module never sees the private
// key).
function buildTransport({ leaDeviceId, bundle, signFn, now = Date.now }) {
  const nonce = randomUUID();
  const expiresAt = now() + WINDOW_MS;
  const signature = signFn(transportBytes(
    leaDeviceId, bundleHash(bundle), nonce, expiresAt));
  return { leaDeviceId, nonce, expiresAt, signature };
}

function createPinTransportGate({ pinAdmin, pinsFile, ledgerLookup,
                                  now = Date.now } = {}) {
  if (!pinAdmin || typeof pinAdmin.register !== 'function' ||
      typeof pinAdmin.rotate !== 'function' || !pinsFile ||
      typeof ledgerLookup !== 'function') return null;
  const seenNonces = new Map(); // nonce -> expiresAt
  const stats = { accepted: 0, refused: 0 };
  function refuse(reason) {
    stats.refused++;
    throw new Error('pin transport refused: ' + reason);
  }
  // sessionDeviceId: device id of the already-authenticated LEA
  // session presenting the bundle. Callers must not pass a
  // client-claimed id here.
  function present({ sessionDeviceId, bundle, transport }) {
    const t = now();
    for (const [nonce, exp] of seenNonces) {
      if (exp <= t) seenNonces.delete(nonce);
    }
    if (!bundle || typeof bundle !== 'object' ||
        !transport || typeof transport !== 'object') {
      refuse('malformed presentation');
    }
    if (typeof sessionDeviceId !== 'string' || !sessionDeviceId ||
        transport.leaDeviceId !== sessionDeviceId ||
        bundle.leaDeviceId !== sessionDeviceId) {
      refuse('device mismatch');
    }
    if (!Number.isSafeInteger(transport.expiresAt) ||
        transport.expiresAt <= t ||
        transport.expiresAt > t + WINDOW_MS + 60000) {
      refuse('transport window');
    }
    if (typeof transport.nonce !== 'string' || !transport.nonce ||
        seenNonces.has(transport.nonce)) {
      refuse('nonce replay');
    }
    const spki = ledgerLookup(sessionDeviceId);
    if (typeof spki !== 'string' || !spki) refuse('no ledger credential');
    let key;
    try {
      key = createPublicKey({ key: Buffer.from(spki, 'base64url'),
        format: 'der', type: 'spki' });
    } catch { refuse('ledger credential unparsable'); }
    const sig = typeof transport.signature === 'string' &&
      /^[A-Za-z0-9_-]{86}$/.test(transport.signature)
      ? Buffer.from(transport.signature, 'base64url') : null;
    if (!sig || sig.length !== 64 || !verify('sha256',
        transportBytes(sessionDeviceId, bundleHash(bundle),
                       transport.nonce, transport.expiresAt),
        { key, dsaEncoding: 'ieee-p1363' }, sig)) {
      refuse('channel signature invalid');
    }
    seenNonces.set(transport.nonce, transport.expiresAt);
    // Transport authenticated; pin-admin still verifies
    // proof-of-possession (and dual proof on rotation).
    let out;
    if (bundle.schema === 'qfr.host-pin-enroll/1') {
      out = pinAdmin.register(pinsFile, bundle, t);
    } else if (bundle.schema === 'qfr.host-pin-rotate/1') {
      out = pinAdmin.rotate(pinsFile, bundle, t);
    } else refuse('unknown bundle schema');
    stats.accepted++;
    return out;
  }
  return Object.freeze({ present,
    stats: () => Object.freeze({ ...stats }) });
}

module.exports = { buildTransport, createPinTransportGate,
  transportBytes, bundleHash, WINDOW_MS };
