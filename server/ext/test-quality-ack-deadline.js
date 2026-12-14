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

const measured = { rttMs: 90, lossPct: 0.2, jitterMs: 10, lossSamples: 120 };
const backlog = { ...measured, pendingFrames: 40 };

// Same ordering as /session/probe. Neither a missing value nor a break in
// observations is evidence for another policy or a new client receipt.
function observe(q, probe, at, queue = null) {
  const decision = q.ingestProbe(probe, at);
  const pressure = q.backpressure(probe, queue, at);
  return { decision, pressure };
}

test('null, empty and non-number metrics cannot fill the healthy window or create an ACK', () => {
  for (const field of ['rttMs', 'lossPct', 'jitterMs']) {
    for (const value of [null, false, '', '0', [], [0], {}, NaN, Infinity]) {
      const q = createQualitySession();
      for (let i = 0; i <= 5; i++) {
        const { decision } = observe(q, { ...measured, [field]: value }, T + i * 4000);
        assert.equal(decision.reason, 'probe-incomplete', field + ': ' + JSON.stringify(value));
      }
      assert.deepEqual(q.ewma(), { rttMs: null, lossPct: null, jitterMs: null });
      assert.equal(q.requestUpgrade(T + 20000).code, 'NO_HEALTH_WINDOW');
      assert.deepEqual(q.pendingAcks(), []);
    }
  }
});

test('a real zero measurement remains valid and hidden-page cadence still allows an upgrade', () => {
  const q = createQualitySession();
  const zero = { ...measured, rttMs: 0, lossPct: 0, jitterMs: 0, pendingFrames: 0 };
  for (let i = 0; i <= 4; i++) observe(q, zero, T + i * 5000);
  assert.deepEqual(q.ewma(), { rttMs: 0, lossPct: 0, jitterMs: 0 });
  const d = q.requestUpgrade(T + 20000);
  assert.equal(d.ok, true);
  assert.equal(q.ack(d.decisionId, d.mustAckByMs).encoderApplied, null);
});

test('incomplete probes cannot repeat old pressure, assert corruption or bridge two streaks', () => {
  const q = createQualitySession();
  for (let i = 0; i < 3; i++) {
    assert.equal(observe(q, backlog, T + i * 1000).pressure.level, i === 2 ? 'L1' : null);
  }
  const lost = observe(q, {}, T + 3000);
  assert.equal(lost.decision.reason, 'probe-incomplete');
  assert.equal(lost.pressure.level, null);
  const missing = { pendingFrames: 80, frameCorrupt: true };
  assert.equal(observe(q, missing, T + 3300).pressure.level, null);
  assert.equal(observe(q, missing, T + 3400, { queueBytes: 600000 }).pressure.level, 'L1');
  for (let i = 0; i < 3; i++) {
    assert.equal(observe(q, backlog, T + 4000 + i * 1000).pressure.level, i === 2 ? 'L1' : null);
  }
});

test('stringified optional metrics and corruption flags are not media observations', () => {
  const q = createQualitySession();
  for (let i = 0; i < 3; i++) {
    const result = observe(q, { ...measured, pendingFrames: '90', decodeLagMs: '701' }, T + i * 1000);
    assert.equal(result.decision.decision, null);
    assert.equal(result.pressure.level, null);
  }
  for (const frameCorrupt of ['false', 'true', 1, [], {}]) {
    const result = observe(q, { ...backlog, frameCorrupt }, T + 3000, { queueBytes: 600000 });
    assert.equal(result.pressure.level, 'L2');
  }
  assert.equal(observe(q, { ...backlog, frameCorrupt: true }, T + 4000).pressure.level, 'L3');
  assert.deepEqual(q.pendingAcks(), []);
});

test('after a sampling gap old backlog and severe samples do not make a new policy', () => {
  const q = createQualitySession({ initialTier: 'clear' });
  observe(q, backlog, T);
  observe(q, backlog, T + 5000);
  assert.equal(observe(q, backlog, T + 10000).pressure.level, 'L1');
  assert.equal(q.backpressure(backlog, null, T + 17501).level, null);
  assert.equal(observe(q, backlog, T + 18000).pressure.level, null);
  observe(q, severe, T + 19000);
  assert.equal(observe(q, severe, T + 27000).decision.decision, null);
  assert.deepEqual(q.pendingAcks(), []);
  const d = observe(q, severe, T + 28000).decision;
  assert.equal(d.decision, 'downgrade-to');
  observe(q, {}, T + 29000);
  assert.deepEqual(q.pendingAcks(), [d.decisionId]);
  assert.equal(q.ack(d.decisionId, d.mustAckByMs).encoderApplied, null);
});

test('manual upgrade cannot use only old samples after a break in observations', () => {
  const q = createQualitySession();
  for (let i = 0; i < 5; i++) observe(q, measured, T + i * 1000);
  assert.equal(q.requestUpgrade(T + 12000).code, 'NO_HEALTH_WINDOW');
  assert.deepEqual(q.pendingAcks(), []);
});

test('five fresh samples inside one second are not a 20s healthy window', () => {
  const q = createQualitySession();
  for (let i = 0; i < 5; i++) observe(q, measured, T + i * 200);
  const refused = q.requestUpgrade(T + 800);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'NO_HEALTH_WINDOW');
  assert.deepEqual(q.pendingAcks(), []);
  assert.equal(q.tier(), 'balanced');
});

test('an unhealthy sample is reported before a short span is treated as an empty window', () => {
  const q = createQualitySession();
  for (let i = 0; i < 4; i++) observe(q, measured, T + i * 200);
  observe(q, { ...measured, rttMs: 400 }, T + 800);
  assert.equal(q.requestUpgrade(T + 800).code, 'NOT_HEALTHY');
  assert.deepEqual(q.pendingAcks(), []);
});

test('an evidence break clears smoothed telemetry instead of keeping the last measurement', () => {
  const q = createQualitySession();
  observe(q, measured, T);
  assert.deepEqual(q.ewma(), { rttMs: 90, lossPct: 0.2, jitterMs: 10 });
  observe(q, {}, T + 1000);
  assert.deepEqual(q.ewma(), { rttMs: null, lossPct: null, jitterMs: null });
  observe(q, measured, T + 8000);
  assert.deepEqual(q.ewma(), { rttMs: 90, lossPct: 0.2, jitterMs: 10 });
});

// Samples every 3s stay inside the existing 7.5s freshness gap.
const HEALTHY_STEPS = [0, 3000, 6000, 9000, 12000, 15000, 18000, 21000, 24000];

test('19999ms of continuous health does not upgrade and creates no pending receipt', () => {
  const q = createQualitySession();
  for (const dt of HEALTHY_STEPS.slice(0, 7)) observe(q, measured, T + dt);
  const refused = q.requestUpgrade(T + 19999);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'NO_HEALTH_WINDOW');
  assert.equal(q.tier(), 'balanced');
  assert.deepEqual(q.pendingAcks(), []);
});

test('exactly 20000ms of continuous health may upgrade without claiming encoder application', () => {
  const q = createQualitySession();
  for (const dt of [0, 4000, 8000, 12000, 16000, 20000]) observe(q, measured, T + dt);
  const d = q.requestUpgrade(T + 20000);
  assert.equal(d.ok, true);
  assert.equal(d.decision, 'upgrade-to');
  assert.equal(d.to, 'clear');
  assert.equal(q.ack(d.decisionId, d.mustAckByMs).encoderApplied, null);
});

test('continuous health longer than 20000ms upgrades when no sample lands on now-20000', () => {
  const q = createQualitySession();
  const requestAt = 25000;
  assert.equal(HEALTHY_STEPS.includes(requestAt - 20000), false);
  for (const dt of HEALTHY_STEPS) observe(q, measured, T + dt);
  const d = q.requestUpgrade(T + requestAt);
  assert.equal(d.ok, true);
  assert.equal(d.decision, 'upgrade-to');
  assert.equal(d.to, 'clear');
  assert.equal(q.tier(), 'clear');
  assert.equal(q.ack(d.decisionId, d.mustAckByMs).encoderApplied, null);
});

test('an unhealthy sample inside the window blocks upgrade and creates no pending receipt', () => {
  const q = createQualitySession();
  for (const dt of [0, 4000, 8000, 12000, 16000, 20000]) observe(q, measured, T + dt);
  observe(q, { ...measured, rttMs: 400 }, T + 24000);
  const refused = q.requestUpgrade(T + 24000);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'NOT_HEALTHY');
  assert.equal(q.tier(), 'balanced');
  assert.deepEqual(q.pendingAcks(), []);
});

test('a break in sampling or an expired last sample does not upgrade', () => {
  const q = createQualitySession();
  for (const dt of HEALTHY_STEPS) observe(q, measured, T + dt);
  const stale = q.requestUpgrade(T + 24000 + 7501);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'NO_HEALTH_WINDOW');
  assert.equal(q.tier(), 'balanced');
  assert.deepEqual(q.pendingAcks(), []);

  const broken = createQualitySession();
  observe(broken, measured, T);
  observe(broken, {}, T + 1000);
  for (let i = 0; i < 5; i++) observe(broken, measured, T + 8000 + i * 1000);
  const afterGap = broken.requestUpgrade(T + 12000);
  assert.equal(afterGap.ok, false);
  assert.equal(afterGap.code, 'NO_HEALTH_WINDOW');
  assert.deepEqual(broken.pendingAcks(), []);
});

test('health time from before a sampling gap is not reused after recovery', () => {
  const q = createQualitySession();
  for (const dt of HEALTHY_STEPS) observe(q, measured, T + dt);
  const resume = T + 24000 + 7501;
  for (const dt of [0, 2500, 5000, 7500, 10000]) observe(q, measured, resume + dt);
  const refused = q.requestUpgrade(resume + 10000);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'NO_HEALTH_WINDOW');
  assert.equal(q.tier(), 'balanced');
  assert.deepEqual(q.pendingAcks(), []);
  observe(q, measured, resume + 15000);
  observe(q, measured, resume + 20000);
  const again = q.requestUpgrade(resume + 20000);
  assert.equal(again.ok, true);
  assert.equal(again.decision, 'upgrade-to');
  assert.equal(q.ack(again.decisionId, again.mustAckByMs).encoderApplied, null);
});

test('a 7500ms sample gap keeps the healthy run; 7501ms starts it over', () => {
  const kept = createQualitySession();
  for (const dt of [0, 1000, 2000, 3000, 4000, 11500, 12500, 13500, 14500, 15500, 16500, 17500, 18500, 19500, 20500]) {
    observe(kept, measured, T + dt);
  }
  const keptUpgrade = kept.requestUpgrade(T + 20500);
  assert.equal(keptUpgrade.ok, true);
  assert.equal(kept.ack(keptUpgrade.decisionId, keptUpgrade.mustAckByMs).encoderApplied, null);

  const broken = createQualitySession();
  observe(broken, measured, T);
  observe(broken, measured, T + 7501);
  for (let i = 1; i <= 19; i++) observe(broken, measured, T + 7501 + i * 1000);
  const tooSoon = broken.requestUpgrade(T + 7501 + 19999);
  assert.equal(tooSoon.ok, false);
  assert.equal(tooSoon.code, 'NO_HEALTH_WINDOW');
  assert.deepEqual(broken.pendingAcks(), []);
  observe(broken, measured, T + 7501 + 20000);
  const later = broken.requestUpgrade(T + 7501 + 20000);
  assert.equal(later.ok, true);
  assert.equal(broken.ack(later.decisionId, later.mustAckByMs).encoderApplied, null);
});

test('a request 7500ms after the last sample can upgrade; 7501ms cannot', () => {
  const q = createQualitySession();
  for (let i = 0; i <= 20; i++) observe(q, measured, T + i * 1000);
  const onBound = q.requestUpgrade(T + 20000 + 7500);
  assert.equal(onBound.ok, true);
  assert.equal(q.ack(onBound.decisionId, onBound.mustAckByMs).encoderApplied, null);

  const late = createQualitySession();
  for (let i = 0; i <= 20; i++) observe(late, measured, T + i * 1000);
  const past = late.requestUpgrade(T + 20000 + 7501);
  assert.equal(past.ok, false);
  assert.equal(past.code, 'NO_HEALTH_WINDOW');
  assert.equal(late.tier(), 'balanced');
  assert.deepEqual(late.pendingAcks(), []);
});

test('a timestamp rollback does not count as a fresh 20s window', () => {
  const q = createQualitySession();
  for (const dt of [0, 4000, 8000, 12000, 16000, 20000]) observe(q, measured, T + dt);
  const rolledRequest = q.requestUpgrade(T + 19999);
  assert.equal(rolledRequest.ok, false);
  assert.equal(rolledRequest.code, 'NO_HEALTH_WINDOW');
  assert.deepEqual(q.pendingAcks(), []);

  const ingested = observe(q, measured, T + 19999);
  assert.equal(ingested.decision.decision, null);
  const reused = q.requestUpgrade(T + 19999 + 20000);
  assert.equal(reused.ok, false);
  assert.equal(reused.code, 'NO_HEALTH_WINDOW');
  assert.equal(q.tier(), 'balanced');
  assert.deepEqual(q.pendingAcks(), []);
});
