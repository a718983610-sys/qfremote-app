// Causal chain — P29 x GAP-D, layers 1-5 wired, layer 6 explicitly
// out of scope.
//
// Ruling QFR-300-BATCH4-IMPLEMENTATION-AUTHORIZATION-20261207-001 §6.4
// requires proof of the full causal chain:
//
//   L1  valid API credential — account, device, scope, revocation
//   L2  PE1 unified authorization — four-state decision
//   L3  P29 task / session orchestration — real deadlines, audit,
//       idempotency, cancellation
//   L4  BridgeAdapter — maps real sessions and the seven action
//       outcome classes
//   L5  GAP-D + U-6 — shared health authority, connection
//       cancellation, old/new session isolation
//   L6  actual Windows effect — real operation in a lawful desktop
//       with independent result proof
//
// This integration line wires L1-L5 with real code paths and a
// synthetic counterpart, plus negative-guard verification:
//   - L1 uses the real CredentialRegistry.validate code path.
//   - L2 uses the real EntitlementGate four-state seam.
//   - L3 uses the real Gateway (session, journal, audit) against the
//     SyntheticAdapter only. The dispatched effect is synthetic.
//   - L4 probes the BridgeAdapter for qualification only. The adapter
//     refuses every real connection/effect, so the mapping result is
//     BLOCKED_NOT_QUALIFIED and realEffects stays 0.
//   - L5 reports the shared health authority. Health is UNKNOWN
//     until a qualified adapter reports a live, verifiable
//     connection. This module NEVER fabricates HEALTHY, never
//     writes inputAvailable=true, and never marks a real effect
//     EFFECT_VERIFIED.
//   - L6 is recorded as NOT_QUALIFIED. Real Windows effect and the
//     real-protocol qualifications behind it are obtained separately
//     (Bridge staging / QFRLEA / native-control work) and are not
//     part of this line.
//
// Failure semantics: any layer that refuses throws before a later
// layer runs; no effect is dispatched on a refused chain.
import { GatewayError } from './storage.mjs';
import { EntitlementGate } from './pe1-adapter.mjs';

export const HEALTH_NOT_ESTABLISHED = Object.freeze({ status: 'UNKNOWN', reason: 'HEALTH_NOT_ESTABLISHED' });
export const REAL_WINDOWS_EFFECT_NOT_QUALIFIED = Object.freeze({
  status: 'NOT_QUALIFIED',
  reason: 'REAL_WINDOWS_EFFECT_REQUIRES_SEPARATE_QUALIFICATION',
});

// Layer 5 — shared health authority. Only a qualified adapter that
// reports a live, verifiable connection may move health away from
// UNKNOWN, and no such adapter exists in this integration line.
export function sharedHealthStatus(adapter) {
  if (adapter && adapter.qualified === true && typeof adapter.isConnected === 'function') {
    // Unreachable until qualification is granted; even then health
    // must be derived from a fresh, verifiable check, never written
    // in by hand. Kept UNKNOWN here by design.
    return { ...HEALTH_NOT_ESTABLISHED };
  }
  return { ...HEALTH_NOT_ESTABLISHED };
}

function entitlementError(decision) {
  const code = decision.decision === 'DENY'
    ? 'ENTITLEMENT_DENIED'
    : decision.decision === 'UNKNOWN'
      ? 'ENTITLEMENT_UNKNOWN'
      : 'ENTITLEMENT_UNAVAILABLE';
  return new GatewayError(code, 403, { entitlementDecision: decision.decision, entitlementReason: decision.reason });
}

export async function runControlChain({ gateway, entitlement, bridgeAdapter, token, deviceId, requestId, action, args }) {
  const layers = {};
  if (!gateway) throw new GatewayError('GATEWAY_UNAVAILABLE', 503);

  // L1 — credential validation (real code path, synthetic test credential).
  let ctx;
  try {
    ctx = gateway.registry.validate(token, deviceId);
    layers.L1 = { status: 'VALIDATED', credentialId: ctx.credentialId, subject: ctx.subject, deviceId: ctx.deviceId };
  } catch (error) {
    layers.L1 = { status: 'REJECTED', code: error.code || 'CREDENTIAL_INVALID' };
    throw error;
  }

  // L2 — PE1 four-state authorization. No ALLOW, no protected operation.
  const gate = entitlement instanceof EntitlementGate
    ? entitlement
    : new EntitlementGate(entitlement && typeof entitlement.authorize === 'function' ? { authorize: entitlement.authorize } : {});
  const decision = await gate.decide(ctx);
  layers.L2 = { status: decision.decision, reason: decision.reason };
  if (decision.decision !== 'ALLOW') throw entitlementError(decision);

  // L3 — task / session orchestration against the SYNTHETIC adapter only.
  const session = await gateway.connect(token, deviceId);
  const result = await gateway.action(token, session.sessionId, requestId, action, args);
  layers.L3 = {
    status: 'DISPATCHED_SYNTHETIC',
    sessionId: session.sessionId,
    state: result.state,
    synthetic: result.synthetic === true,
    duplicate: result.duplicate === true,
    replayed: false,
  };

  // L4 — BridgeAdapter mapping. The real adapter is probed for
  // qualification only; it refuses, so nothing real is mapped or
  // dispatched. realEffects is read from the adapter, never assumed.
  if (!bridgeAdapter) {
    layers.L4 = { status: 'BLOCKED_NOT_QUALIFIED', mapped: false, reason: 'REAL_ADAPTER_ABSENT', realEffects: 0 };
  } else {
    let mapping;
    try {
      await bridgeAdapter.connect(deviceId, {});
      mapping = { mapped: true, reason: 'UNEXPECTED_REAL_ADAPTER_CONNECT' };
    } catch (error) {
      mapping = { mapped: false, reason: error.code || 'REAL_ADAPTER_NOT_QUALIFIED' };
    }
    layers.L4 = {
      status: mapping.mapped ? 'MAPPED_UNEXPECTED' : 'BLOCKED_NOT_QUALIFIED',
      ...mapping,
      realEffects: Array.isArray(bridgeAdapter.effects) ? bridgeAdapter.effects.length : 0,
    };
  }

  // L5 — shared health authority (UNKNOWN until qualified evidence exists).
  layers.L5 = { ...sharedHealthStatus(bridgeAdapter) };

  // L6 — real Windows effect: NOT_QUALIFIED, separate qualification.
  layers.L6 = { ...REAL_WINDOWS_EFFECT_NOT_QUALIFIED };

  return { layers, syntheticResult: result, realEffectDispatched: false };
}
