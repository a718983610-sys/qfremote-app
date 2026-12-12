// BridgeAdapter — REAL adapter, QUALIFICATION HOLD.
//
// Implements the same four-method interface as SyntheticAdapter
// (see docs/ADAPTER-CONTRACT.md: connect / isConnected / disconnect /
// execute), so the gateway can be wired against it and interface
// conformance can be verified. It MUST NOT be used for real control:
//
//   - qualified is hard-coded false. There is no flag, environment
//     variable, configuration value or code path in this integration
//     line that can flip it to true.
//   - Every operation that could touch a real device refuses with
//     REAL_ADAPTER_NOT_QUALIFIED (503) before any network, Bridge,
//     OS or host access is attempted. This module imports nothing
//     capable of network or process access.
//   - No Bridge URL, host, port, credential or session handle is
//     stored anywhere in this module.
//
// Qualification still missing (each requires a separate, authorised
// qualification effort; none is claimed here):
//   Q-HEALTH   — actual Bridge health / liveness evidence
//   Q-PROTOCOL — actual Bridge protocol conformance
//   Q-NATIVE   — native control qualification (UIPI / UAC secure
//                desktop, real elevation, real reboot, recovery)
//
// Until all three are granted, any attempt to dispatch a real effect
// through this adapter is refused, and the refusal is observable in
// tests (see tests/integration-p29.mjs).
import { GatewayError } from './storage.mjs';

export const REAL_ADAPTER_NOT_QUALIFIED = 'REAL_ADAPTER_NOT_QUALIFIED';

export const MISSING_QUALIFICATIONS = Object.freeze([
  { id: 'Q-HEALTH', name: 'actual Bridge health evidence', status: 'NOT_QUALIFIED' },
  { id: 'Q-PROTOCOL', name: 'actual Bridge protocol conformance', status: 'NOT_QUALIFIED' },
  { id: 'Q-NATIVE', name: 'native control qualification (UIPI/UAC/elevation/reboot)', status: 'NOT_QUALIFIED' },
]);

function refused() {
  return new GatewayError(REAL_ADAPTER_NOT_QUALIFIED, 503, {
    qualified: false,
    missingQualifications: MISSING_QUALIFICATIONS.map(q => q.id),
  });
}

export class BridgeAdapter {
  constructor() {
    // Hard gate: never true in this integration line.
    this.qualified = false;
    this.devices = new Map();
    this.connections = new Map();
    // Real effects are never produced: this stays 0 by construction.
    this.effects = [];
    // Real connection attempts are never made: this stays 0.
    // Refused attempts are counted separately as evidence.
    this.connectAttempts = 0;
    this.refusedAttempts = 0;
    this.disconnects = 0;
  }

  addDevice(id) {
    // Registration only records an identifier; it opens no channel
    // and proves nothing about reachability or health.
    this.devices.set(id, { id, qualified: false });
  }

  // No live connection can exist while the adapter is unqualified.
  isConnected(handle) {
    return false;
  }

  async connect(deviceId, { signal } = {}) {
    this.refusedAttempts++;
    if (signal?.aborted) throw new GatewayError('CANCELLED', 409);
    throw refused();
  }

  async disconnect(handle) {
    // Idempotent release; safe to call on handles that were never
    // connected because no connection was ever established.
    if (handle) this.connections.delete(handle.id);
    this.disconnects++;
  }

  async execute(handle, action, args, { signal } = {}) {
    this.refusedAttempts++;
    if (signal?.aborted) throw new GatewayError('CANCELLED', 409);
    throw refused();
  }
}
