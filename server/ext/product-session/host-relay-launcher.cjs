'use strict';
// Server-side host assembly (round13): wires the round12 relay into
// a launcher-shaped composition the touch assembly can consume as
// its host transport (round10 host-injector transport.request
// contract, zero change), plus the pin-presentation gate entry the
// LEA session layer calls when a host presents its enrollment
// bundle. This is the "launcher side" round12 left unwired.
//
// Env-gated like round10: nothing provisioned -> null (today's
// behaviour); partial/invalid -> throw at startup.
//
// Relay assembly, all together:
//   QFR_HOST_RELAY_TCP_PORT   candidate TCP binding listen port
//   QFR_HOST_RELAY_LEA_DEVICE_ID  the one device this relay serves
//   QFR_TOUCH_HOST_PINS_FILE  round10 pins file {leaDeviceId: spki}
//   QFR_HOST_RELAY_TCP_HOST   optional bind host (default 127.0.0.1;
//                             the candidate TCP binding has no auth
//                             of its own -- production binding is
//                             the authenticated LEA/bridge session,
//                             still residual; do not expose this
//                             port beyond a trusted leg)
// Single-device is a candidate-binding limit: the forwarder waits
// for the relay hello, so a bare TCP accept cannot tell devices
// apart. Multi-device routing arrives with the real LEA session
// binding, where the session already names the device.
//
// The pins file is re-read on every channel attach and request: a
// pin presented after startup (first enrollment) or swapped by
// rotation takes effect without a server restart. No pin ->
// requests fail closed and channel attaches are refused (the
// forwarder backs off and retries), never a guessed key. A changed
// pin rebuilds the relay (rotation is cut-over, round11: old grants
// die with the old key).
//
// Pin gate assembly, all together:
//   QFR_TOUCH_HOST_PINS_FILE  same pins file pin-admin writes
//   QFR_HOST_LEA_LEDGER_FILE  JSON {leaDeviceId: spkiB64url} of LEA
//                             credential public keys (re-read per
//                             presentation), or inject
//                             deps.ledgerLookup from the real LEA
//                             device ledger (residual wiring).
const fs = require('node:fs');
const net = require('node:net');
const { createHostFrameRelay } = require('./host-frame-relay.cjs');
const { createTcpRelayChannel } = require('./relay-wire.cjs');
const { createPinTransportGate } = require('./pin-transport-auth.cjs');
const pinAdmin = require('./pin-admin.cjs');

const deviceOk = id => typeof id === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id);
const isAbs = p => typeof p === 'string' &&
  (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p));

function checkProvisionedFile(file, label) {
  if (!isAbs(file)) throw new Error(label + ' must be absolute');
  const stat = fs.statSync(file);
  if (!stat.isFile() || (stat.mode & 0o022) !== 0) {
    throw new Error(label + ' must be a regular non-writable file');
  }
}
function readJsonObject(file, label) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(label + ' must be a JSON object');
  }
  return raw;
}

const RELAY_KEYS = ['QFR_HOST_RELAY_TCP_PORT',
  'QFR_HOST_RELAY_LEA_DEVICE_ID', 'QFR_TOUCH_HOST_PINS_FILE'];

function createHostRelayAssembly(deps = {}) {
  const env = deps.env || {};
  const present = RELAY_KEYS.filter(k => env[k]);
  if (!present.length && !env.QFR_HOST_RELAY_TCP_HOST) return null;
  const missing = RELAY_KEYS.filter(k => !env[k]);
  if (missing.length) {
    throw new Error(RELAY_KEYS.join(', ') +
      ' must be set together (missing ' + missing.join(', ') + ')');
  }
  if (!/^\d+$/.test(env.QFR_HOST_RELAY_TCP_PORT) ||
      +env.QFR_HOST_RELAY_TCP_PORT < 1 ||
      +env.QFR_HOST_RELAY_TCP_PORT > 65535) {
    throw new Error('QFR_HOST_RELAY_TCP_PORT must be a port');
  }
  const leaDeviceId = env.QFR_HOST_RELAY_LEA_DEVICE_ID;
  if (!deviceOk(leaDeviceId)) {
    throw new Error('QFR_HOST_RELAY_LEA_DEVICE_ID is not a device id');
  }
  const pinsFile = env.QFR_TOUCH_HOST_PINS_FILE;
  if (!isAbs(pinsFile)) {
    throw new Error('QFR_TOUCH_HOST_PINS_FILE must be absolute');
  }
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const port = +env.QFR_HOST_RELAY_TCP_PORT;
  const host = env.QFR_HOST_RELAY_TCP_HOST || '127.0.0.1';

  let relay = null;
  let relayHostKey = null;
  let server = null;
  const stats = { attaches: 0, refusedNoPin: 0, pinChanges: 0 };

  // Current pinned host key for this device, or null (fail closed).
  function pinnedHostKey() {
    let pins;
    try { pins = readJsonObject(pinsFile, 'host pins'); }
    catch { return null; }
    const parsed = pinAdmin.parseSpki(pins[leaDeviceId]);
    return parsed ? parsed.hostKey : null;
  }
  function currentRelay() {
    const key = pinnedHostKey();
    if (!key) return null;
    if (relay && relayHostKey !== key) {
      log({ ev: 'host-relay-pin-changed', leaDeviceId });
      stats.pinChanges++;
      relay.close();
      relay = null;
    }
    if (!relay) {
      relay = createHostFrameRelay({ leaDeviceId,
        pinnedHostKey: key });
      relayHostKey = key;
      if (!relay) throw new Error('host relay refused assembly');
    }
    return relay;
  }

  return Object.freeze({
    leaDeviceId,
    pinnedHostKey,
    // round10 host-injector transport contract.
    transport: Object.freeze({
      async request(frame) {
        const r = currentRelay();
        if (!r) {
          throw new Error('host pin not registered for ' + leaDeviceId);
        }
        return r.request(frame);
      },
    }),
    async start() {
      if (server) throw new Error('host relay assembly already started');
      server = net.createServer(socket => {
        const r = currentRelay();
        if (!r) {
          stats.refusedNoPin++;
          log({ ev: 'host-relay-attach-refused-no-pin', leaDeviceId });
          socket.destroy();
          return;
        }
        stats.attaches++;
        r.attachChannel(createTcpRelayChannel(socket));
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
      });
      log({ ev: 'host-relay-listening', host, port, leaDeviceId,
        pinned: !!pinnedHostKey() });
      return Object.freeze({ host, port });
    },
    async stop() {
      if (relay) { relay.close(); relay = null; relayHostKey = null; }
      if (server) {
        const s = server;
        server = null;
        await new Promise(resolve => s.close(resolve));
      }
    },
    status() {
      return Object.freeze({ leaDeviceId, host, port,
        pinnedHostKey: pinnedHostKey(),
        connected: relay ? relay.connected() : false,
        relayStats: relay ? relay.stats() : null,
        ...stats });
    },
  });
}

const GATE_KEYS = ['QFR_TOUCH_HOST_PINS_FILE',
  'QFR_HOST_LEA_LEDGER_FILE'];

function createPinGateAssembly(deps = {}) {
  const env = deps.env || {};
  const pinsFile = env.QFR_TOUCH_HOST_PINS_FILE || null;
  const ledgerFile = env.QFR_HOST_LEA_LEDGER_FILE || null;
  if (!pinsFile && !ledgerFile && !deps.ledgerLookup) return null;
  if (!pinsFile) {
    throw new Error('QFR_TOUCH_HOST_PINS_FILE is required with ' +
      'the pin gate');
  }
  if (!ledgerFile && !deps.ledgerLookup) {
    throw new Error('QFR_HOST_LEA_LEDGER_FILE or an injected ' +
      'ledgerLookup (LEA device ledger) is required');
  }
  if (!isAbs(pinsFile)) {
    throw new Error('QFR_TOUCH_HOST_PINS_FILE must be absolute');
  }
  let ledgerLookup = deps.ledgerLookup;
  if (!ledgerLookup) {
    checkProvisionedFile(ledgerFile, 'LEA ledger file');
    // Re-read per presentation: a newly bound device can enroll
    // without a server restart.
    ledgerLookup = deviceId => {
      const ledger = readJsonObject(ledgerFile, 'LEA ledger');
      const spki = ledger[deviceId];
      return typeof spki === 'string' && spki ? spki : null;
    };
  }
  const gate = createPinTransportGate({
    pinAdmin: deps.pinAdmin || pinAdmin, pinsFile, ledgerLookup,
  });
  if (!gate) throw new Error('pin transport gate refused assembly');
  return Object.freeze({
    // Called by the LEA session layer with the authenticated
    // session's device id (never a client-claimed id).
    present: ({ sessionDeviceId, bundle, transport }) =>
      gate.present({ sessionDeviceId, bundle, transport }),
    stats: () => gate.stats(),
  });
}

module.exports = { createHostRelayAssembly, createPinGateAssembly,
  RELAY_KEYS, GATE_KEYS };
