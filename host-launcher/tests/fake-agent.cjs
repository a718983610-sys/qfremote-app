#!/usr/bin/env node
'use strict';
// Fake host agent for launcher unit tests: same CLI flags and wire
// shapes as the round11 exe (enroll/rotate bundles with real P-256
// proofs, NDJSON consent/inject with grant gate), no popup/DPAPI/
// SendInput. The Wine e2e covers the real exe; this covers the
// launcher chain fast and deterministically.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--rotate-key') args.rotate = true;
  else if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i];
}
const canon = x => Array.isArray(x)
  ? '[' + x.map(canon).join(',') + ']' : JSON.stringify(x);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function loadOrMint(keyFile) {
  if (fs.existsSync(keyFile)) {
    const jwk = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    return crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  }
  const { privateKey } = crypto.generateKeyPairSync('ec',
    { namedCurve: 'P-256' });
  fs.writeFileSync(keyFile, JSON.stringify(
    privateKey.export({ format: 'jwk' })), { mode: 0o600 });
  return privateKey;
}
function describe(priv) {
  const pub = crypto.createPublicKey(priv);
  const spki = pub.export({ format: 'der', type: 'spki' })
    .toString('base64url');
  const jwk = pub.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]),
    Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { spki, hostKey: sha(point) };
}
const sign = (priv, bytes) => crypto.sign('sha256', bytes,
  { key: priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');

const device = args['lea-device'];
if (args.rotate) {
  const oldPriv = loadOrMint(args['key-file']);
  const oldD = describe(oldPriv);
  const { privateKey: newPriv } = crypto.generateKeyPairSync('ec',
    { namedCurve: 'P-256' });
  const newD = describe(newPriv);
  const at = Date.now();
  const bytes = Buffer.from('qfr.host-pin-rotate/1\n' + canon(
    [device, oldD.spki, newD.spki, newD.hostKey, at]), 'utf8');
  fs.writeFileSync(args['key-file'], JSON.stringify(
    newPriv.export({ format: 'jwk' })), { mode: 0o600 });
  fs.writeFileSync(args['enroll-out'], JSON.stringify({
    schema: 'qfr.host-pin-rotate/1', leaDeviceId: device,
    oldSpki: oldD.spki, newSpki: newD.spki, newHostKey: newD.hostKey,
    createdAt: at, oldProof: sign(oldPriv, bytes),
    newProof: sign(newPriv, bytes),
  }) + '\n');
  process.exit(0);
}

const priv = loadOrMint(args['key-file']);
const { spki, hostKey } = describe(priv);
const at = Date.now();
fs.writeFileSync(args['enroll-out'], JSON.stringify({
  schema: 'qfr.host-pin-enroll/1', leaDeviceId: device, spki, hostKey,
  createdAt: at,
  proof: sign(priv, Buffer.from('qfr.host-pin-enroll/1\n' + canon(
    [device, spki, hostKey, at]), 'utf8')),
}) + '\n');

const grants = new Map();  // binding|scope -> expiresAt
const scopeFor = a => a === 'copy' ? 'clipboard:read-host'
  : a === 'paste' ? 'clipboard:write-host' : 'input';
const bindingKey = b => [b.account, b.device, b.session, b.revision]
  .join('|');

const server = net.createServer(sock => {
  let buffer = '';
  sock.on('data', chunk => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const frame = JSON.parse(line);
      let reply;
      if (frame.kind === 'consent') {
        const c = frame.challenge;
        if (c.hostKey !== hostKey || c.expiresAt <= Date.now()) {
          reply = { kind: 'error', id: frame.id,
            code: 'HOST_KEY_MISMATCH' };
        } else {
          const decision = process.env.FAKE_AGENT_DECISION || 'allow';
          const bytes = Buffer.from(
            'qfr.host-control-consent/1\n' + canon([c.account,
              c.device, c.session, c.revision, c.hostKey, c.scope,
              c.nonce, c.expiresAt, decision]), 'utf8');
          if (decision === 'allow') {
            grants.set(bindingKey(c) + '|' + c.scope,
              Date.now() + 120000);
          }
          reply = { kind: 'consent-decision', id: frame.id, decision,
            signature: sign(priv, bytes) };
        }
      } else if (frame.kind === 'inject') {
        const key = bindingKey(frame.binding) + '|' +
          scopeFor(frame.action);
        const exp = grants.get(key);
        reply = exp && exp > Date.now()
          ? { kind: 'receipt', id: frame.id, applied: true,
              editable: false, text: null }
          : { kind: 'receipt', id: frame.id, applied: false,
              editable: false, text: null,
              code: 'HOST_NO_LIVE_GRANT' };
      } else {
        reply = { kind: 'error', id: frame.id, code: 'HOST_BAD_FRAME' };
      }
      sock.write(JSON.stringify(reply) + '\n');
    }
  });
  sock.on('error', () => {});
});
server.listen(+args['listen-tcp'], '127.0.0.1', () => {
  console.log('fake agent listening hostKey=' + hostKey);
});
