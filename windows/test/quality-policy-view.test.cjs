'use strict';
// Local receipt fixtures only; no desktop, network, encoder, device, or control channel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createQualityClient } = require('../qf-quality');
const sample = { rttMs: 80, lossPct: 0, jitterMs: 5 };
const extra = { encoderApplied: true, executionScope: 'host-applied', appliedParams: { maxFps: 60 } };
const decision = () => ({
  ...extra, decision: 'downgrade-to', decisionId: 'qd_1', from: 'balanced', to: 'smooth',
  hot: { targetKbps: 800, ...extra }, reconfig: { resolutionScale: 0.5, ...extra },
  needsIdr: false, mustAckByMs: 5000
});
const fixture = (response, overrides = {}) => createQualityClient({
  sessionId: 'local', baseUrl: 'https://fixture.invalid', nowMs: () => 1000,
  request: async (_method, url) => ({ status: 200, json: url.endsWith('/ack') ?
    { ok: true, tier: 'smooth', kind: 'downgrade', ...extra } : response }),
  ...overrides
});
function onlyPolicy(value) {
  assert.equal(value.encoderApplied, null);
  assert.equal(value.executionScope, 'policy-only');
  assert.equal(Object.hasOwn(value, 'appliedParams'), false);
}

test('probe and UI distinguish requested targets from readback at every nesting level', async () => {
  const d = decision();
  const bp = { ...extra, level: 'L1', action: 'reduce-fps' };
  const client = fixture({ ok: true, decision: d, backpressure: bp });
  const result = await client.submitProbe(sample);
  onlyPolicy(result.decision);
  onlyPolicy(result.backpressure);
  assert.deepEqual(result.decision.hot, { targetKbps: 800 });
  assert.deepEqual(result.decision.reconfig, { resolutionScale: 0.5 });
  assert.equal(result.decision.mustAckByMs, 5000);
  assert.equal(result.executed.ack.receiptType, 'client-ack');
  assert.equal(result.executed.ack.encoderApplied, null);
  const state = client.getUiState();
  onlyPolicy(state.lastBackpressure);
  assert.deepEqual(state.lastDecision.requestedChanges, {
    hot: { targetKbps: 800 }, reconfig: { resolutionScale: 0.5 }
  });
  assert.equal(d.hot.encoderApplied, true, 'do not mutate the wire representation');
  assert.equal(bp.encoderApplied, true);
});

test('response, snapshot and multiple readers never share mutable pressure state', async () => {
  const bp = { level: 'L2', action: 'reduce-resolution-bitrate' };
  const client = fixture({ ok: true, backpressure: bp });
  const result = await client.submitProbe(sample);
  bp.level = 'L3';
  assert.equal(result.backpressure.level, 'L2');
  result.backpressure.encoderApplied = true;
  const view = client.getUiState();
  onlyPolicy(view.lastBackpressure);
  view.lastBackpressure.level = null;
  assert.equal(client.getUiState().lastBackpressure.level, 'L2');
  client.unbind();
  assert.equal(client.getUiState().lastBackpressure, null);
});

for (const accepted of [true, false]) {
  test('manual upgrade reports a detached request, not host evidence; adapter accepts=' + accepted, async () => {
    const d = { ...decision(), ok: true, decision: 'upgrade-to', to: 'clear', hot: { targetKbps: 5000, ...extra } };
    const client = fixture(d, { applyParams: () => accepted });
    const result = await client.requestUpgrade();
    assert.equal(result.ok, accepted);
    onlyPolicy(result.decision);
    assert.deepEqual(result.decision.hot, { targetKbps: 5000 });
    d.hot.targetKbps = 1;
    assert.equal(result.decision.hot.targetKbps, 5000);
    if (accepted) {
      assert.equal(result.executionScope, 'adapter-accepted');
      assert.equal(result.encoderApplied, null);
    } else assert.equal(client.getUiState().lastDecision, null);
  });
}

test('hold and no-pressure recommendations remain non-actionable and no extra fields propagate', async () => {
  const client = fixture({ ok: true, decision: { ...extra, decision: null, reason: 'hold' },
    backpressure: { ...extra, level: null, action: null } });
  const result = await client.submitProbe(sample);
  onlyPolicy(result.decision);
  onlyPolicy(result.backpressure);
  assert.equal(result.decision.decision, null);
  assert.equal(result.decision.reason, 'hold');
  assert.equal(result.backpressure.level, null);
  assert.equal(result.executed, undefined);
  assert.equal(result.backpressureExecuted.kind, 'none');
});
