'use strict';
// Candidate composition glue (round7): supplies everything round6
// touch5-assembly.cjs still needed from a deployer, except the genuinely
// host-side pieces (injector, consent prompt/sign, device-scope resolution,
// live-login handle), which remain injected and fail closed when absent.
//
//   const assembly = createTouchSessionAssembly({
//     resolveDeviceScope,   // native gateway permission + host key pin
//     createConsentOwner,   // host-control-consent.createHostControlConsent
//     consentDriverFor,     // (owner, binding) -> round6 consent driver
//     upstreamPermits,      // account/device authorization re-check
//     onRetire,             // retire view+touch on consent close
//     hostInput,            // round6 touch5-host-input (real injector)
//     permits, isTrusted,   // receipt matcher policy (server.js L2332)
//     authenticate,         // touch-authenticate.cjs result
//   });
//   const server = createExtServer(undefined, nativeGatewayConfig,
//     assembly?.ports, nativeLoginAssembly);
//   const touchRoute = assembly?.attachRoute(server);
//   // in dispatchExt, before the generic qfcore namespace:
//   if (touchRoute && await touchRoute.handleHttp(req, res)) return;
//
// ports.sessionAuthority / ports.hostOwnerFor are the authority candidate
// itself, so requireHostControl inside server.js and the route's open/close
// share one session table. Any missing dependency -> null assembly ->
// ports undefined -> exactly today's view-only behaviour.
const { createTouchSessionAuthority } = require('./touch-session-authority.cjs');
const { createTouchSessionRoute } = require('./touch-session-route.cjs');

function createTouchSessionAssembly(deps = {}) {
  const {
    resolveDeviceScope, createConsentOwner, consentDriverFor,
    upstreamPermits, onRetire, hostInput, permits, isTrusted, authenticate,
    now, mintSession, consentGuard,
  } = deps;
  if (!hostInput || typeof hostInput.apply !== 'function' ||
      typeof permits !== 'function' || typeof isTrusted !== 'function' ||
      typeof authenticate !== 'function') return null;
  const authority = createTouchSessionAuthority({
    resolveDeviceScope, createConsentOwner, consentDriverFor,
    upstreamPermits, onRetire, now, mintSession, consentGuard,
  });
  if (!authority) return null;
  const ports = Object.freeze({
    sessionAuthority: authority,
    hostInput,
    hostOwnerFor: handle => authority.hostOwnerFor(handle),
    permits,
    isTrusted,
  });
  return Object.freeze({
    ports,
    authority,
    attachRoute(server) {
      if (!server || typeof server.createTouchSession !== 'function') {
        return null;
      }
      return createTouchSessionRoute({
        authenticate,
        authority,
        createTouchSession: server.createTouchSession,
      });
    },
  });
}

module.exports = { createTouchSessionAssembly };
