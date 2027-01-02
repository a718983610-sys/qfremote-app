'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideKeepalive, decideHeldResume, evaluateKeepaliveHeaders, evaluateKeepaliveResume, HELD_RESUME_BACKOFF_MS } = require('./web-keepalive-policy.cjs');

const live = { connected: true, deviceId: 'device-a', authAlive: true, deviceInDirectory: true, userStopped: false };

test('background, app switch, idle, and network recovery reconnect the same device', () => {
  for (const event of ['background', 'app-switch', 'idle', 'network-recovery']) {
    const decision = decideKeepalive(live, event);
    assert.equal(decision.action, 'resume-same');
    assert.equal(decision.deviceId, 'device-a');
    assert.equal(decision.autoReconnect, true);
    assert.equal(decision.relogin, false);
    assert.equal(decision.reselect, false);
    assert.equal(decision.switchDevice, false);
  }
});

test('an old 90 second age does not disconnect a still-authorized device', () => {
  const decision = decideKeepalive({ ...live, ageMs: 90000 }, 'idle');
  assert.equal(decision.action, 'resume-same');
  assert.equal(decision.deviceId, 'device-a');
});

test('explicit disconnect does not reconnect on a later network recovery', () => {
  const stopped = decideKeepalive(live, 'user-disconnect');
  assert.equal(stopped.action, 'stay-disconnected');
  assert.equal(stopped.autoReconnect, false);
  const later = decideKeepalive({ ...live, userStopped: true }, 'network-recovery');
  assert.equal(later.action, 'stay-disconnected');
  assert.equal(later.autoReconnect, false);
  assert.equal(later.deviceId, 'device-a');
});

test('revocation stops and does not keep the view clickable', () => {
  const revoked = decideKeepalive(live, 'auth-revoked');
  assert.equal(revoked.action, 'stop-to-list');
  assert.equal(revoked.autoReconnect, false);
  assert.equal(revoked.deviceId, '');
  const click = decideKeepalive({ ...live, authAlive: false }, 'network-recovery');
  assert.equal(click.action, 'stop-to-list');
  assert.equal(click.autoReconnect, false);
});

test('a missing device is not replaced by another authorized device', () => {
  const missing = decideKeepalive({ ...live, deviceInDirectory: false }, 'network-recovery');
  assert.equal(missing.action, 'stop-to-list');
  assert.equal(missing.deviceId, '');
  assert.equal(missing.switchDevice, false);
  assert.notEqual(missing.deviceId, 'device-b');
});

test('authorization expiry stops and does not reconnect', () => {
  const expired = decideKeepalive(live, 'auth-expired');
  assert.equal(expired.action, 'stop-to-list');
  assert.equal(expired.reason, 'auth-expired');
  assert.equal(expired.autoReconnect, false);
  const later = decideKeepalive({ ...live, authExpired: true }, 'network-recovery');
  assert.equal(later.action, 'stop-to-list');
  assert.equal(later.autoReconnect, false);
});

test('keepalive stays read-only even if a caller claims control was granted', () => {
  const decision = decideKeepalive({ ...live, controlGranted: true }, 'network-recovery');
  assert.equal(decision.action, 'resume-same');
  assert.equal(decision.readOnly, true);
  assert.equal(decision.controllable, false);
});

test('an offline held resume limits delay and keeps the same device until user stops', () => {
  assert.deepEqual([...HELD_RESUME_BACKOFF_MS], [350, 750, 1500, 3000, 6000, 10000]);
  const delays = [];
  let attempts = 0;
  for (let i = 0; i < 5; i += 1) {
    const wait = decideHeldResume({ ...live, deviceOnline: false, attempts });
    assert.equal(wait.action, 'wait-backoff');
    assert.equal(wait.retry, true);
    assert.equal(wait.controllable, false);
    delays.push(wait.delayMs);
    attempts = wait.attempts;
  }
  assert.deepEqual(delays, [350, 750, 1500, 3000, 6000]);
  for (const n of [5,20,1000]) {
    const retry = decideHeldResume({...live, deviceOnline:false, attempts:n});
    assert.equal(retry.delayMs,10000);
    assert.equal(retry.retry,true);
    assert.equal(retry.deviceId,live.deviceId);
    assert.equal(decideHeldResume({...live,deviceOnline:true,attempts:n}).action,'resume-same');
    assert.equal(decideHeldResume({...live,userStopped:true,attempts:n}).retry,false);
  }
});

test('held resume does not retry after disconnect, revocation, or expiry', () => {
  assert.equal(decideHeldResume({ ...live, userStopped: true, deviceOnline: false }).action, 'stay-disconnected');
  assert.equal(decideHeldResume({ ...live, authAlive: false, deviceOnline: true }).reason, 'auth-revoked');
  assert.equal(decideHeldResume({ ...live, authExpired: true, deviceOnline: true }).reason, 'auth-expired');
});

test('gateway header evaluation rejects disconnect and does not grant control', () => {
  const headers = (event) => ({
    'x-qfr-keepalive-event': [event],
    'x-qfr-keepalive-device': ['device-a'],
  });
  assert.equal(evaluateKeepaliveHeaders({}).apply, false);
  const resume = evaluateKeepaliveHeaders(headers('network-recovery'));
  assert.equal(resume.allow, true);
  assert.equal(resume.decision.controllable, false);
  assert.equal(evaluateKeepaliveHeaders(headers('user-disconnect')).allow, false);
  assert.equal(evaluateKeepaliveHeaders(headers('auth-revoked')).allow, false);
  assert.equal(evaluateKeepaliveHeaders(headers('auth-expired')).allow, false);
  assert.equal(evaluateKeepaliveHeaders(headers('device-offline')).allow, false);
  const forged = evaluateKeepaliveHeaders({
    'x-qfr-keepalive-event': ['network-recovery'],
    'x-qfr-keepalive-device': ['device-a'],
    'x-qfr-keepalive-control': ['allow'],
  });
  assert.equal(forged.allow, true);
  assert.equal(forged.decision.controllable, false);
  assert.equal(forged.decision.controlChannel, 'builtin');
});

test('a duck-typed permits() does not make a resume controllable', () => {
  const fake = { permits: () => true };
  const decision = decideKeepalive(live, 'network-recovery', { owner: fake, binding: { account: 'a' } });
  assert.equal(decision.action, 'resume-same');
  assert.equal(decision.controllable, false);
  assert.equal(decision.readOnly, true);
  assert.equal(decision.controlChannel, 'builtin');
});

test('signed host consent controls only the same device, and does not replay', () => {
  const { generateKeyPairSync, sign, createHash } = require('node:crypto');
  const { createHostControlConsent, hostDecisionBytes } = require('./host-control-consent.cjs');
  const host = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = host.publicKey.export({ format: 'jwk' });
  const hostKey = createHash('sha256').update(Buffer.concat([
    Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url'),
  ])).digest('hex');
  let clock = 100000;
  function consentFor(device) {
    const binding = { account: 'pilot-a', device, session: 'session-1', revision: 'rev-1', hostKey };
    const owner = createHostControlConsent({
      hostPublicKey: host.publicKey,
      binding,
      current: () => binding,
      retireView: () => {},
      now: () => clock,
    });
    const challenge = owner.prepare('input');
    const signature = sign('sha256', hostDecisionBytes(challenge, 'allow'), { key: host.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    assert.ok(owner.accept(challenge, 'allow', signature));
    return { owner, binding };
  }
  const same = consentFor('device-a');
  const other = consentFor('device-b');
  const notReady = decideKeepalive(live, 'network-recovery', { ...same, inputReady: false, staleInput: [{ id: 1 }] });
  assert.equal(notReady.action, 'resume-same');
  assert.equal(notReady.deviceId, 'device-a');
  assert.equal(notReady.autoReconnect, true);
  assert.equal(notReady.controllable, true);
  assert.equal(notReady.controlChannel, 'host-consent');
  assert.equal(notReady.replayed, 0);
  assert.equal(notReady.staleInput, 'dropped');
  assert.equal(notReady.droppedInput, 1);
  const bare = decideKeepalive(live, 'network-recovery', same);
  assert.equal(bare.controllable, true);
  assert.equal(bare.deviceId, 'device-a');
  const foreign = decideKeepalive(live, 'network-recovery', { ...other, inputReady: true, staleInput: [{ id: 1 }, { id: 2 }] });
  assert.equal(foreign.action, 'resume-same');
  assert.equal(foreign.deviceId, 'device-a');
  assert.equal(foreign.controllable, false);
  assert.equal(foreign.controlChannel, 'builtin');
  assert.equal(foreign.replayed, 0);
  assert.equal(foreign.droppedInput, 2);
  const granted = decideKeepalive(live, 'network-recovery', { ...same, inputReady: true, staleInput: [{ id: 9 }] });
  assert.equal(granted.action, 'resume-same');
  assert.equal(granted.controllable, true);
  assert.equal(granted.readOnly, false);
  assert.equal(granted.controlChannel, 'host-consent');
  assert.equal(granted.deviceId, 'device-a');
  assert.equal(granted.replayed, 0);
  assert.equal(granted.droppedInput, 1);
  assert.equal(granted.autoReconnect, true);
  const stopped = decideKeepalive(live, 'user-disconnect', { ...same, inputReady: true, staleInput: [{ id: 3 }] });
  assert.equal(stopped.action, 'stay-disconnected');
  assert.equal(stopped.autoReconnect, false);
  assert.equal(stopped.controllable, false);
  assert.equal(stopped.replayed, 0);
  const laterStopped = decideKeepalive({ ...live, userStopped: true }, 'network-recovery', { ...same, inputReady: true });
  assert.equal(laterStopped.action, 'stay-disconnected');
  assert.equal(laterStopped.autoReconnect, false);
  const held = decideHeldResume({ ...live, deviceOnline: true }, { ...same, inputReady: true, staleInput: [{ id: 4 }] });
  assert.equal(held.action, 'resume-same');
  assert.equal(held.controllable, true);
  assert.equal(held.replayed, 0);
  assert.equal(decideHeldResume({ ...live, deviceOnline: true }, { ...other, inputReady: true }).controllable, false);
  same.owner.invalidate();
  const revoked = decideKeepalive(live, 'network-recovery', { ...same, inputReady: true });
  assert.equal(revoked.controllable, false);
  assert.equal(revoked.controlChannel, 'builtin');
  const expiredOwner = consentFor('device-a');
  clock = 100000 + 120000;
  const expired = decideKeepalive(live, 'network-recovery', { ...expiredOwner, inputReady: true });
  assert.equal(expired.action, 'resume-same');
  assert.equal(expired.deviceId, 'device-a');
  assert.equal(expired.controllable, false);
  assert.equal(expired.autoReconnect, true);
  clock = 100000 + 120000;
  const fresh = consentFor('device-a');
  const otherNow = consentFor('device-b');
  const headers = {
    'x-qfr-keepalive-event': ['network-recovery'],
    'x-qfr-keepalive-device': ['device-a'],
    'x-qfr-keepalive-control': ['allow'],
  };
  const fromHeader = evaluateKeepaliveResume(headers, null);
  assert.equal(fromHeader.allow, true);
  assert.equal(fromHeader.decision.controllable, false);
  assert.equal(fromHeader.controlFromHeader, false);
  const fromServer = evaluateKeepaliveResume(headers, () => fresh);
  assert.equal(fromServer.allow, true);
  assert.equal(fromServer.decision.controllable, true);
  assert.equal(fromServer.decision.deviceId, 'device-a');
  assert.equal(fromServer.decision.replayed, 0);
  const foreignHeader = evaluateKeepaliveResume(headers, () => otherNow);
  assert.equal(foreignHeader.allow, true);
  assert.equal(foreignHeader.decision.controllable, false);
  assert.equal(foreignHeader.decision.deviceId, 'device-a');
  const stoppedHeader = evaluateKeepaliveResume({
    'x-qfr-keepalive-event': ['user-disconnect'],
    'x-qfr-keepalive-device': ['device-a'],
  }, () => fresh);
  assert.equal(stoppedHeader.allow, false);
  assert.equal(stoppedHeader.decision.autoReconnect, false);
  const expiredHeader = evaluateKeepaliveResume(headers, () => expiredOwner);
  assert.equal(expiredHeader.decision.controllable, false);
  assert.equal(expiredHeader.decision.autoReconnect, true);
});
