// EntitlementGate — P29 x PE1 four-state seam.
//
// Ruling QFR-300-BATCH4-IMPLEMENTATION-AUTHORIZATION-20261207-001 §6.3:
// P29 consumes the PE1 unified entitlement authority as four states:
//
//   ALLOW       — device, credential, session and operation conditions
//                 all satisfied; continue.
//   DENY        — explicitly refused.
//   UNKNOWN     — do NOT issue a new protected operation.
//   UNAVAILABLE — do NOT default to allow; return the real reason.
//
// Rules enforced here, by construction:
//   1. The only authority this module consults is the injected
//      `authorize` function (the PE1 seam). It never reads the
//      synthetic credential fixture's local booleans
//      (membershipAllowed / securityState). Those booleans exist
//      only inside the synthetic test fixture and the credential
//      registry's own L1 validation; they are not an entitlement
//      authority and are never consulted on the real path.
//   2. No PE1 wired  -> UNAVAILABLE (PE1_NOT_WIRED), never allow.
//   3. authorize throws, returns an unknown decision, or returns
//      no decision -> UNAVAILABLE / UNKNOWN, never allow.
//   4. There is no fallback that retries with the old authority
//      when PE1 refuses. A refusal is terminal for that request;
//      switching the running mode is a separate, authorised
//      operation, not a per-request fallback.
//
// The injected `authorize` is a function (ctx) => { decision, reason }
// (synchronous or async). Until a real PE1 engine is wired in, callers
// pass no authorize function and every protected operation is
// UNAVAILABLE. Wiring a real PE1 is a separate qualification step.
import { GatewayError } from './storage.mjs';

export const ENTITLEMENT_DECISIONS = Object.freeze(['ALLOW', 'DENY', 'UNKNOWN', 'UNAVAILABLE']);

export class EntitlementGate {
  constructor({ authorize } = {}) {
    this.authorize = typeof authorize === 'function' ? authorize : null;
    this.wired = this.authorize !== null;
  }

  async decide(ctx) {
    if (!this.authorize) {
      return { decision: 'UNAVAILABLE', reason: 'PE1_NOT_WIRED' };
    }
    let out;
    try {
      out = await this.authorize(ctx);
    } catch (error) {
      return { decision: 'UNAVAILABLE', reason: 'PE1_AUTHORIZE_FAILED', detail: error?.code || 'AUTHORIZE_ERROR' };
    }
    if (!out || !ENTITLEMENT_DECISIONS.includes(out.decision)) {
      return { decision: 'UNKNOWN', reason: 'PE1_UNKNOWN_DECISION' };
    }
    return { decision: out.decision, reason: out.reason || 'PE1_DECISION' };
  }

  // Guard for a new protected operation. Returns the ALLOW decision;
  // throws for every other state. UNKNOWN never issues a new
  // protected operation; UNAVAILABLE never defaults to allow.
  async guardProtectedOperation(ctx) {
    const d = await this.decide(ctx);
    if (d.decision === 'ALLOW') return d;
    const code = d.decision === 'DENY'
      ? 'ENTITLEMENT_DENIED'
      : d.decision === 'UNKNOWN'
        ? 'ENTITLEMENT_UNKNOWN'
        : 'ENTITLEMENT_UNAVAILABLE';
    throw new GatewayError(code, 403, { entitlementDecision: d.decision, entitlementReason: d.reason });
  }
}
