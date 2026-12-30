'use strict';
// Host pin registration / rotation / revocation candidate (round11).
//
// The round10 launcher loads QFR_TOUCH_HOST_PINS_FILE as JSON
// {leaDeviceId: spkiB64url} and fails closed for unpinned devices, but
// nothing provisioned that file. This tool is the provisioning side:
//
//   node pin-admin.cjs register --pins pins.json --bundle enroll.json
//   node pin-admin.cjs rotate   --pins pins.json --bundle rotation.json
//   node pin-admin.cjs revoke   --pins pins.json --device <id>
//                               --confirm-device <id> --reason <text>
//   node pin-admin.cjs list     --pins pins.json
//
// Bundles are produced by the host agent (qfr-host-agent.exe
// --enroll-out / --rotate-key) and carry proof-of-possession: the host
// P-256 key signs the enrollment/rotation statement, so a bundle
// cannot pin a key the presenter does not hold. Rotation additionally
// requires the OLD key's signature over the new key, so a stolen
// enrollment path alone cannot silently swap a device's pin.
// Register refuses to overwrite an existing pin (rotate instead).
//
// What this tool deliberately does NOT do: authenticate that the
// bundle presenter owns the account/device. The bundle must arrive
// over the already-authenticated device-binding channel (LEA
// enrollment); accepting bundles from an unauthenticated upload would
// let anyone pin their key to someone else's device. That transport
// wiring is the registered residual in CONTRACT.md.
//
// Writes are atomic (tmp + rename, mode 0600) in the exact launcher
// format; every mutation appends a hash-chained audit record to
// <pins>.audit.jsonl. Revocation removes the pin: the next touch
// open fails closed. A grant already issued lives at most 120 s.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, createPublicKey, verify } = require('node:crypto');

const sha = buf => createHash('sha256').update(buf).digest('hex');
// canon() of local-authority-wire.cjs for string/int/array shapes.
const canon = x => Array.isArray(x)
  ? '[' + x.map(canon).join(',') + ']' : JSON.stringify(x);

function enrollBytes(b) {
  return Buffer.from('qfr.host-pin-enroll/1\n' + canon(
    [b.leaDeviceId, b.spki, b.hostKey, b.createdAt]), 'utf8');
}
function rotateBytes(b) {
  return Buffer.from('qfr.host-pin-rotate/1\n' + canon(
    [b.leaDeviceId, b.oldSpki, b.newSpki, b.newHostKey, b.createdAt]),
    'utf8');
}
function parseSpki(spki) {
  if (typeof spki !== 'string' || !/^[A-Za-z0-9_-]+$/.test(spki)) return null;
  try {
    const der = Buffer.from(spki, 'base64url');
    if (der.toString('base64url') !== spki) return null;
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ec') return null;
    const jwk = key.export({ format: 'jwk' });
    if (jwk.crv !== 'P-256') return null;
    const point = Buffer.concat([Buffer.from([4]),
      Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
    return { key, hostKey: sha(point) };
  } catch { return null; }
}
function verifyProof(spki, bytes, proof) {
  const parsed = parseSpki(spki);
  if (!parsed || typeof proof !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(proof)) return false;
  const sig = Buffer.from(proof, 'base64url');
  return sig.length === 64 && sig.toString('base64url') === proof &&
    verify('sha256', bytes, { key: parsed.key, dsaEncoding: 'ieee-p1363' },
           sig);
}
const deviceOk = id => typeof id === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id);
const freshEnough = (createdAt, now) =>
  Number.isSafeInteger(createdAt) && createdAt <= now + 60000 &&
  createdAt >= now - 7 * 24 * 3600 * 1000;  // bundle not stale/replayed old

function loadPins(file) {
  if (!fs.existsSync(file)) return {};
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('pins file must be a JSON object');
  }
  return raw;
}
function writePinsAtomic(file, pins) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(pins, null, 2) + '\n',
                   { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}
function audit(file, record) {
  const auditFile = file + '.audit.jsonl';
  let prev = '0'.repeat(64);
  if (fs.existsSync(auditFile)) {
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n')
      .filter(Boolean);
    if (lines.length) prev = JSON.parse(lines[lines.length - 1]).hash;
  }
  const body = { ...record, prev };
  const hash = sha(Buffer.from(canon([
    body.at, body.op, body.leaDeviceId, body.oldHostKey || '',
    body.newHostKey || '', body.reason || '', prev]), 'utf8'));
  fs.appendFileSync(auditFile,
    JSON.stringify({ ...body, hash }) + '\n', { mode: 0o600 });
  return hash;
}

function register(file, bundle, now = Date.now()) {
  if (!bundle || bundle.schema !== 'qfr.host-pin-enroll/1' ||
      !deviceOk(bundle.leaDeviceId) || !freshEnough(bundle.createdAt, now)) {
    throw new Error('invalid enrollment bundle');
  }
  const parsed = parseSpki(bundle.spki);
  if (!parsed || parsed.hostKey !== bundle.hostKey) {
    throw new Error('enrollment hostKey does not match spki');
  }
  if (!verifyProof(bundle.spki, enrollBytes(bundle), bundle.proof)) {
    throw new Error('enrollment proof-of-possession invalid');
  }
  const pins = loadPins(file);
  if (Object.hasOwn(pins, bundle.leaDeviceId)) {
    throw new Error('device already pinned; use rotate');
  }
  pins[bundle.leaDeviceId] = bundle.spki;
  writePinsAtomic(file, pins);
  audit(file, { at: now, op: 'register', leaDeviceId: bundle.leaDeviceId,
                newHostKey: bundle.hostKey });
  return { leaDeviceId: bundle.leaDeviceId, hostKey: bundle.hostKey };
}
function rotate(file, bundle, now = Date.now()) {
  if (!bundle || bundle.schema !== 'qfr.host-pin-rotate/1' ||
      !deviceOk(bundle.leaDeviceId) || !freshEnough(bundle.createdAt, now)) {
    throw new Error('invalid rotation bundle');
  }
  const pins = loadPins(file);
  if (pins[bundle.leaDeviceId] !== bundle.oldSpki) {
    throw new Error('rotation oldSpki is not the current pin');
  }
  const parsed = parseSpki(bundle.newSpki);
  if (!parsed || parsed.hostKey !== bundle.newHostKey) {
    throw new Error('rotation newHostKey does not match newSpki');
  }
  if (bundle.newSpki === bundle.oldSpki) {
    throw new Error('rotation must change the key');
  }
  const bytes = rotateBytes(bundle);
  if (!verifyProof(bundle.oldSpki, bytes, bundle.oldProof)) {
    throw new Error('rotation old-key proof invalid');
  }
  if (!verifyProof(bundle.newSpki, bytes, bundle.newProof)) {
    throw new Error('rotation new-key proof invalid');
  }
  const oldHostKey = parseSpki(bundle.oldSpki).hostKey;
  pins[bundle.leaDeviceId] = bundle.newSpki;
  writePinsAtomic(file, pins);
  audit(file, { at: now, op: 'rotate', leaDeviceId: bundle.leaDeviceId,
                oldHostKey, newHostKey: bundle.newHostKey });
  return { leaDeviceId: bundle.leaDeviceId, oldHostKey,
           hostKey: bundle.newHostKey };
}
function revoke(file, deviceId, confirmDevice, reason, now = Date.now()) {
  if (!deviceOk(deviceId) || confirmDevice !== deviceId) {
    throw new Error('revoke requires --confirm-device matching --device');
  }
  if (typeof reason !== 'string' || !reason.trim()) {
    throw new Error('revoke requires a reason');
  }
  const pins = loadPins(file);
  if (!Object.hasOwn(pins, deviceId)) throw new Error('device not pinned');
  const oldHostKey = parseSpki(pins[deviceId])?.hostKey || '';
  delete pins[deviceId];
  writePinsAtomic(file, pins);
  audit(file, { at: now, op: 'revoke', leaDeviceId: deviceId, oldHostKey,
                reason: reason.trim() });
  return { leaDeviceId: deviceId, oldHostKey };
}
function list(file) {
  const pins = loadPins(file);
  return Object.entries(pins).map(([leaDeviceId, spki]) => ({
    leaDeviceId, hostKey: parseSpki(spki)?.hostKey || null,
    valid: !!parseSpki(spki),
  }));
}

if (require.main === module) {
  const [op, ...rest] = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--')) throw new Error('bad args');
    args[rest[i].slice(2)] = rest[i + 1];
  }
  if (!args.pins) throw new Error('--pins required');
  const pinsPath = path.resolve(args.pins);
  let out;
  if (op === 'register' || op === 'rotate') {
    const bundle = JSON.parse(fs.readFileSync(args.bundle, 'utf8'));
    out = op === 'register' ? register(pinsPath, bundle)
                            : rotate(pinsPath, bundle);
  } else if (op === 'revoke') {
    out = revoke(pinsPath, args.device, args['confirm-device'], args.reason);
  } else if (op === 'list') {
    out = list(pinsPath);
  } else {
    throw new Error('op must be register|rotate|revoke|list');
  }
  console.log(JSON.stringify(out));
}
module.exports = { register, rotate, revoke, list, enrollBytes,
                   rotateBytes, parseSpki };
