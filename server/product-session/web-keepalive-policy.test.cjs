'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideKeepalive } = require('./web-keepalive-policy.cjs');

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
