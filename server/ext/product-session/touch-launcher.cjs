'use strict';
// Launcher composition (round10): builds the whole touch assembly --
// provider supply + upstream permits + identity authenticate + host
// injector + authority/route -- from provisioned deployment inputs, so
// server.js only has to mount ports + route. Env-gated exactly like the
// native login assembly: nothing provisioned -> null (today's view-only
// behaviour, byte for byte); partial/invalid provisioning -> throw, so
// a misdeployment fails loudly at startup instead of silently serving
// a half-open touch namespace. Enabling touch is this registered
// composition decision (TOUCH_PURPOSES passed explicitly), never a
// silent default.
//
// Provisioning (absolute paths; host leg is socket XOR relay):
//   QFR_TOUCH_HOST_SOCKET            Unix socket of the host agent
//                                    (consent prompt/sign + injection)
//   -- or the cross-machine relay leg (round12/13 candidate binding):
//   QFR_HOST_RELAY_TCP_PORT + QFR_HOST_RELAY_LEA_DEVICE_ID
//                                    (+ optional QFR_HOST_RELAY_TCP_HOST,
//                                    default loopback; the candidate TCP
//                                    binding has no auth of its own --
//                                    production binding is the
//                                    authenticated LEA/bridge session,
//                                    still residual, do not expose)
//   QFR_TOUCH_HOST_PINS_FILE         JSON {leaDeviceId: spkiB64url}
//                                    pinned host P-256 public keys;
//                                    a device with no pin fails closed
//   QFR_TOUCH_PERMISSION_SETTINGS_FILE
//                                    permission-settings store file;
//                                    absent file = nobody touched
//                                    settings yet (default all open),
//                                    present-but-broken = fail closed
// Plus the already-provisioned native assemblies (issuer + authority),
// LEA binding ledger and license core from server.js.
const fs = require('node:fs');
const { createPublicKey } = require('node:crypto');
const { createSignedAuthorityPorts } = require('./signed-authority-ports.cjs');
const { signedLease, verifyRequestForPath } = require('./native-wire.cjs');
const { createTouchAuthenticate, TOUCH_PURPOSES } =
  require('./touch-authenticate.cjs');
const { createTouchProvider } = require('./touch-provider.cjs');
const { createHostInjector, createSocketHostTransport } =
  require('./host-injector.cjs');
const { createHostInput } = require('./touch5-host-input.cjs');
const { createHostControlConsent } = require('./host-control-consent.cjs');
const { createTouchSessionAssembly } =
  require('./touch-session-assembly.cjs');
const { createHostRelayAssembly } = require('./host-relay-launcher.cjs');

const ENV_KEYS = ['QFR_TOUCH_HOST_SOCKET', 'QFR_TOUCH_HOST_PINS_FILE',
  'QFR_TOUCH_PERMISSION_SETTINGS_FILE'];
const RELAY_ENV_KEYS = ['QFR_HOST_RELAY_TCP_PORT',
  'QFR_HOST_RELAY_LEA_DEVICE_ID'];

function loadHostPins(file) {
  if (typeof file !== 'string' || !file.startsWith('/')) {
    throw new Error('touch host pins path must be absolute');
  }
  const stat = fs.statSync(file);
  if (!stat.isFile() || (stat.mode & 0o022) !== 0) {
    throw new Error('touch host pins must be a regular non-writable file');
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('touch host pins must be a JSON object');
  }
  const pins = new Map();
  for (const [deviceId, spki] of Object.entries(raw)) {
    if (typeof spki !== 'string' || !spki) {
      throw new Error('touch host pin for ' + deviceId + ' must be spki');
    }
    const key = createPublicKey({
      key: Buffer.from(spki, 'base64url'), format: 'der', type: 'spki',
    });
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ec' ||
        key.export({ format: 'jwk' }).crv !== 'P-256') {
      throw new Error('touch host pin for ' + deviceId + ' must be P-256');
    }
    pins.set(deviceId, Object.freeze({ hostPublicKey: key }));
  }
  return pins;
}

function createTouchLauncherAssembly(deps = {}) {
  const { env, nativeLoginAssembly, authorityAssembly, leaCore, lic,
    permissionSettings, transport, log } = deps;
  const provisioned = ENV_KEYS.map(k => env && env[k]);
  const relayProvisioned = RELAY_ENV_KEYS.map(k => env && env[k]);
  const relayMode = relayProvisioned.some(Boolean) ||
    Boolean(env && env.QFR_HOST_RELAY_TCP_HOST);
  if (!provisioned.some(Boolean) && !relayMode && !transport) return null;
  if (!transport && provisioned[0] && relayMode) {
    throw new Error('QFR_TOUCH_HOST_SOCKET and QFR_HOST_RELAY_* are ' +
      'mutually exclusive host legs; set exactly one');
  }
  if (!transport && !relayMode && !provisioned.every(Boolean)) {
    throw new Error(ENV_KEYS.join(', ') + ' must be set together');
  }
  if (!transport && relayMode &&
      !(provisioned[1] && provisioned[2])) {
    throw new Error('QFR_TOUCH_HOST_PINS_FILE and ' +
      'QFR_TOUCH_PERMISSION_SETTINGS_FILE must be set with ' +
      'QFR_HOST_RELAY_*');
  }
  if (!nativeLoginAssembly || !authorityAssembly ||
      !authorityAssembly.touchSupply || !leaCore ||
      typeof leaCore.getBinding !== 'function' || !lic ||
      typeof lic.evaluate !== 'function' ||
      !permissionSettings ||
      typeof permissionSettings.allows !== 'function' ||
      typeof permissionSettings.createStore !== 'function') {
    throw new Error('touch assembly requires native assemblies, LEA, ' +
      'license core and permission settings');
  }
  const [socketPath, pinsFile, settingsFile] = provisioned;
  const hostPins = loadHostPins(pinsFile);
  const settingsStore = permissionSettings.createStore(settingsFile);
  const gateway = nativeLoginAssembly.gatewayConfig({});
  const verifierConfig = authorityAssembly.gatewayRest().verifierConfig;
  const signed = createSignedAuthorityPorts(verifierConfig);
  if (!signed) throw new Error('touch assembly: signed authority refused');
  const provider = createTouchProvider({
    readNativeSession: gateway.readNativeSession,
    authorityPorts: signed.ports,
    pins: signed.pins,
    usernameForAccountId:
      authorityAssembly.touchSupply.usernameForAccountId,
    leaDeviceFor: authorityAssembly.touchSupply.leaDeviceFor,
    leaBinding: deviceId => leaCore.getBinding(deviceId),
    evaluate: (username, now, ctx) => lic.evaluate(username, now, ctx),
    getSettingsRaw: username => {
      // No store file yet = no user ever changed a switch: registered
      // default-all-open. A present file is read strictly; corruption
      // throws and upstreamPermits fails closed.
      if (!fs.existsSync(settingsFile)) return undefined;
      return settingsStore.get(username);
    },
    hostPinFor: leaDeviceId => hostPins.get(leaDeviceId) || null,
    allows: permissionSettings.allows,
  });
  if (!provider) throw new Error('touch assembly: provider refused');
  const authenticate = createTouchAuthenticate({
    signedLease, verifyRequestForPath,
    config: {
      origin: nativeLoginAssembly.config.origin,
      issuer: nativeLoginAssembly.config.issuer,
      deployment: nativeLoginAssembly.config.deployment,
      publicKey: nativeLoginAssembly.publicKey,
    },
    readHandle: provider.readHandle,
    purposes: TOUCH_PURPOSES,
  });
  if (!authenticate) throw new Error('touch assembly: authenticate refused');
  // Host leg: injected transport (tests / future LEA session binding)
  // wins; else the relay assembly (cross-machine candidate) or the
  // local Unix socket. Relay transport.request is the round10
  // host-injector contract unchanged; consent/inject frames only cross
  // for scopes a signed host allow covers (relay + host grant gate).
  let relayAssembly = null;
  let hostTransport = transport || null;
  if (!hostTransport && relayMode) {
    relayAssembly = createHostRelayAssembly({ env, log });
    if (!relayAssembly) {
      throw new Error('touch assembly: host relay refused');
    }
    hostTransport = relayAssembly.transport;
    // Listen without blocking assembly: until the forwarder attaches
    // (and a pin exists) every request fails closed, never applied.
    void relayAssembly.start().catch(err => {
      if (typeof log === 'function') {
        log({ ev: 'host-relay-listen-failed',
          err: String(err && err.message || err) });
      }
    });
  }
  if (!hostTransport) {
    hostTransport = createSocketHostTransport({ socketPath });
  }
  if (!hostTransport) throw new Error('touch assembly: host socket refused');
  const injector = createHostInjector({ transport: hostTransport });
  const hostInput = createHostInput({ injector });
  // Receipt-matcher ports (server.js beginTouchReceipt): permits is the
  // authority's own per-op verdict for the binding's live handle;
  // isTrusted only attests host-channel provenance of the receipt body.
  // Neither adds a判定门槛 beyond consent + upstream (see host-injector).
  let assembly = null;
  const permits = (scope, binding) => {
    if (!assembly || !binding) return false;
    for (const handle of provider.liveHandles()) {
      const current = assembly.authority.current(handle);
      if (current && current.account === binding.account &&
          current.device === binding.device &&
          current.session === binding.session &&
          current.revision === binding.revision) {
        return assembly.authority.permits(handle, scope, current) === true;
      }
    }
    return false;
  };
  assembly = createTouchSessionAssembly({
    resolveDeviceScope: provider.resolveDeviceScope,
    createConsentOwner: createHostControlConsent,
    consentDriverFor: injector.consentDriverFor,
    upstreamPermits: provider.upstreamPermits,
    // Consent close retires touch: lift any held button best-effort.
    // (View retirement stays with the native gateway session itself.)
    onRetire: binding => { void hostInput.releaseAll(binding); },
    hostInput,
    permits,
    isTrusted: receipt => injector.trustReceipt(receipt),
    authenticate,
  });
  if (!assembly) throw new Error('touch assembly: composition refused');
  if (typeof log === 'function') {
    log({ ev: 'touch-assembly-ready', hostPins: hostPins.size });
  }
  return Object.freeze({ ...assembly, provider, injector, relayAssembly });
}

module.exports = { createTouchLauncherAssembly, loadHostPins, ENV_KEYS,
  RELAY_ENV_KEYS };
