'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createQualitySession } = require('./quality-core');

const T = 100000;
const severe = { rttMs: 900, lossPct: 21, lossSamples: 120, jitterMs: 60, decodeLagMs: 510 };
function pending() {
  const logs = [];
  const quality = createQualitySession({ initialTier: 'clear', log: (e) => logs.push(e) });
  quality.ingestProbe(severe, T);
  const d = quality.ingestProbe(severe, T + 1000);
  assert.equal(d.decision, 'downgrade-to');
  assert.equal(d.mustAckByMs, T + 6000);
  return { quality, d, logs };
}
test('ack after the declared deadline fails even when a probe has not swept the queue', () => {
  const { quality, d, logs } = pending();
  const ack = quality.ack(d.decisionId, d.mustAckByMs + 1);
  assert.deepEqual(ack, { ok: false, code: 'ACK_EXPIRED' });
  assert.deepEqual(quality.pendingAcks(), []);
  assert.equal(logs.filter((l) => l.ev === 'quality-ack-timeout').length, 1);
  assert.deepEqual(quality.ack(d.decisionId, d.mustAckByMs + 10), { ok: false, code: 'UNKNOWN_DECISION' });
});
test('receipt at the deadline is accepted but does not attest encoder application', () => {
  const { quality, d } = pending();
  assert.deepEqual(quality.sweepAcks(d.mustAckByMs), []);
  const ack = quality.ack(d.decisionId, d.mustAckByMs);
  assert.equal(ack.ok, true);
  assert.equal(ack.receiptType, 'client-ack');
  assert.equal(ack.encoderApplied, null);
  assert.equal(ack.tier, d.to);
  assert.equal(ack.rttMs, 5000);
});
test('sweeping an expired decision emits its timeout once and does not change the policy tier', () => {
  const { quality, d, logs } = pending();
  assert.deepEqual(quality.sweepAcks(d.mustAckByMs + 1), [d.decisionId]);
  assert.deepEqual(quality.sweepAcks(d.mustAckByMs + 2), []);
  assert.equal(quality.ack(d.decisionId, d.mustAckByMs + 2).ok, false);
  assert.equal(logs.filter((l) => l.ev === 'quality-ack-timeout').length, 1);
  assert.equal(quality.tier(), d.to);
});
test('old receipt cannot consume a newer downgrade that is still pending', () => {
  const { quality, d } = pending();
  const fresh = quality.ingestProbe(severe, d.mustAckByMs);
  assert.equal(fresh.decision, 'downgrade-to');
  assert.notEqual(fresh.decisionId, d.decisionId);
  assert.equal(quality.ack(d.decisionId, d.mustAckByMs + 1).code, 'ACK_EXPIRED');
  assert.deepEqual(quality.pendingAcks(), [fresh.decisionId]);
  const receipt = quality.ack(fresh.decisionId, d.mustAckByMs + 1);
  assert.equal(receipt.tier, fresh.to);
  assert.equal(receipt.encoderApplied, null);
});
test('manual upgrade uses the same on-time client receipt contract', () => {
  const q = createQualitySession();
  const healthy = { rttMs: 100, lossPct: 0.2, lossSamples: 120, jitterMs: 10, decodeLagMs: 30 };
  for (let i = 0; i <= 5; i++) q.ingestProbe(healthy, T + i * 4000);
  const d = q.requestUpgrade(T + 20000);
  assert.equal(d.ok, true);
  const receipt = q.ack(d.decisionId, d.mustAckByMs - 1);
  assert.equal(receipt.kind, 'upgrade');
  assert.equal(receipt.receiptType, 'client-ack');
  assert.equal(receipt.encoderApplied, null);
});
