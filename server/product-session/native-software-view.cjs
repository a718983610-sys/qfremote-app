'use strict';

// Provisioned by the service only. Clients choose one authorized opaque
// device, never a signer, trust root, executable, network address or role.
const fs = require('node:fs');
const path = require('node:path');
const {createPrivateKey, createPublicKey, randomBytes, sign} = require('node:crypto');
const {sha, checkHash, checkId, positive, requireTrue} = require('./local-authority-wire.cjs');
const {createSoftwareReadonlyProcessTransport} = require('./readonly-worker.cjs');

function protectedBytes(file, secret) {
  requireTrue(typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    requireTrue(stat.isFile() && stat.size > 0 && stat.size <= (secret ? 4096 : 1024 * 1024) &&
      (stat.mode & (secret ? 0o077 : 0o022)) === 0);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

const u32 = n => {const b = Buffer.alloc(4); b.writeUInt32BE(n); return b;};
const u64 = n => {const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b;};
function text(value) {
  checkId(value);
  const b = Buffer.from(value, 'ascii');
  return Buffer.concat([u32(b.length), b]);
}

function createProvisionedSoftwareView(config, loginPublicKey) {
  const {signingKeyFile, signerSha256, keyId, workerPath, workerSha256, serverAddress,
    caPolicyPath, caPolicySha256, leafPin} = config;
  checkId(keyId);
  for (const pin of [signerSha256, workerSha256, caPolicySha256, leafPin]) checkHash(pin);
  requireTrue(new Set([signingKeyFile, caPolicyPath, workerPath]).size === 3);
  const checkPolicy = () => requireTrue(sha(protectedBytes(caPolicyPath, false)) === caPolicySha256);
  checkPolicy();
  const pem = protectedBytes(signingKeyFile, true);
  let key;
  try { key = createPrivateKey(pem); } finally { pem.fill(0); }
  const spki = {format:'der', type:'spki'};
  requireTrue(key.asymmetricKeyType === 'ed25519' &&
    sha(createPublicKey(key).export(spki)) === signerSha256 &&
    loginPublicKey.type === 'public' && sha(loginPublicKey.export(spki)) !== signerSha256);
  return createSoftwareReadonlyProcessTransport({
    signerSha256, workerPath, workerSha256, serverAddress, caPolicyPath, leafPin,
    authorizeSoftwareView(identity, access, context) {
      requireTrue(!context.signal.aborted && context.channel === 'software' &&
        identity.channel === 'software' && identity.account_id === access.account_id &&
        identity.login_id === access.login_id && identity.login_generation === access.login_generation &&
        Array.isArray(access.capabilities) && access.capabilities.length === 1 &&
        access.capabilities[0] === 'ViewDesktop');
      for (const value of [identity.login_generation, access.binding_revision,
        context.mappingRevision, context.directoryRevision, context.licenseRevision,
        context.revocationSequence, access.session_expires_at]) positive(value);
      checkPolicy();
      const start = Math.floor(Date.now() / 1000);
      const end = Math.min(start + 20, access.session_expires_at);
      requireTrue(end > start);
      // QFCore Software v1 only. Internal token never appears in an HTTP reply.
      // One opaque login, one device and one capability (ViewDesktop = 1).
      const message = Buffer.concat([Buffer.from('QFCORE-SOFTWARE-VIEW-TOKEN-v1'), text(keyId),
        text('ro_' + randomBytes(24).toString('hex')), text(identity.account_id),
        text(identity.login_id), u64(start), u64(end), u32(1), text(access.device_id),
        u32(1), Buffer.from([0, 1])]);
      return Buffer.concat([message, sign(null, message, key)]).toString('hex');
    },
  });
}

module.exports = {createProvisionedSoftwareView};
