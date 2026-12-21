'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {generateKeyPairSync, createHash} = require('node:crypto');
const {createNativeLoginIssuer} = require('./native-login-issuer.cjs');
const {signedLease} = require('./native-wire.cjs');

function fixture() {
  const issuerKeys = generateKeyPairSync('ed25519');
  const proofKeys = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
  const proofSpki = proofKeys.publicKey.export({type: 'spki', format: 'der'});
  let clock = 1_800_000_000;
  const issuer = createNativeLoginIssuer({
    issuer: 'qf-native-idp', deployment: 'qf-prod-1',
    origin: 'https://app.qfremote.top', gateway: 'qf-gateway-1',
    webAssetSha256: 'a'.repeat(64),
    signingKey: issuerKeys.privateKey,
    verifyPassword: async (u, p) => u === 'alice001' && p === 'correct horse',
    evaluateAccount: async (u) => ({allow: u === 'alice001'}),
    now: () => clock,
  });
  return {issuer, issuerKeys, proofSpki, advance: (s) => { clock += s; },
    now: () => clock};
}

test('issued ticket verifies through the existing native wire and registry', async () => {
  const f = fixture();
  const issued = await f.issuer.issue({
    username: 'Alice001', password: 'correct horse',
    proofKey: f.proofSpki.toString('base64url'), application: 'android',
  });
  const lease = signedLease('QFRNative1 ' + issued.compactTicket, {
    issuer: 'qf-native-idp', deployment: 'qf-prod-1',
    origin: 'https://app.qfremote.top', publicKey: f.issuerKeys.publicKey,
  }, f.now());
  assert.equal(lease.claims.application, 'android');
  assert.equal(lease.claims.channel, 'software');
  assert.ok(lease.claims.expires_at_unix - lease.claims.issued_at_unix <= 90);
  const live = f.issuer.readNativeSession(lease.claims.session_hash);
  assert.equal(live.token_id, lease.claims.token_id);
  assert.equal(live.account_id, lease.claims.account_id);
  assert.equal(live.login_id, lease.claims.login_id);
  assert.equal(live.proof_key_sha256,
    createHash('sha256').update(f.proofSpki).digest('hex'));
  // Revocation and expiry both close the live record (gateway fails closed).
  assert.equal(f.issuer.revoke(lease.claims.login_id), 1);
  assert.equal(f.issuer.readNativeSession(lease.claims.session_hash), null);
});

test('wrong password, banned account and bad proof key share one rejection', async () => {
  const f = fixture();
  const base = {username: 'alice001', password: 'correct horse',
    proofKey: f.proofSpki.toString('base64url'), application: 'android'};
  await assert.rejects(f.issuer.issue({...base, password: 'nope'}),
    (e) => e.code === 'NATIVE_LOGIN_REJECTED');
  await assert.rejects(f.issuer.issue({...base, username: 'mallory'}),
    (e) => e.code === 'NATIVE_LOGIN_REJECTED');
  await assert.rejects(f.issuer.issue({...base, proofKey: 'AAAA'}),
    (e) => e.code === 'NATIVE_LOGIN_REJECTED');
  await assert.rejects(f.issuer.issue({...base, application: 'web'}),
    (e) => e.code === 'NATIVE_LOGIN_REJECTED');
});

test('marker is canonical, hashable and carries the pinned issuer key', () => {
  const f = fixture();
  const marker = f.issuer.marker();
  const row = JSON.parse(marker.bytes.toString('utf8'));
  assert.equal(row.schema, 'qfr.product-session.v1');
  assert.equal(row.gateway, 'qf-gateway-1');
  assert.equal(row.authority, 'qf-native-idp');
  assert.equal(marker.sha256,
    createHash('sha256').update(marker.bytes).digest('hex'));
  assert.equal(marker.issuerPublicKeySpkiB64url,
    f.issuerKeys.publicKey.export({type: 'spki', format: 'der'})
      .toString('base64url'));
});

test('sessions expire and generations increase per account', async () => {
  const f = fixture();
  const input = {username: 'alice001', password: 'correct horse',
    proofKey: f.proofSpki.toString('base64url'), application: 'android'};
  const first = await f.issuer.issue(input);
  const second = await f.issuer.issue(input);
  const claims = (t) => JSON.parse(
    Buffer.from(t.split('.')[0], 'base64url').toString('utf8'));
  assert.equal(claims(second.compactTicket).login_generation,
    claims(first.compactTicket).login_generation + 1);
  f.advance(91);
  assert.equal(
    f.issuer.readNativeSession(claims(first.compactTicket).session_hash), null);
});
