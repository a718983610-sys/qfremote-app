'use strict';
// Candidate composition glue for server.js. Today the launcher passes
// `undefined` for touchReceiptPorts (server.js L2436) so neither the receipt
// matcher nor the broker is ever created, and no route is mounted.
//
// Two phases, because createExtServer builds createTouchSession from the
// ports and the route then needs that factory:
//   const assembly = createTouchAssembly({ sessionAuthority, hostInput,
//     hostOwnerFor, permits, isTrusted, authenticate });
//   const server = createExtServer(undefined, nativeGatewayConfig,
//     assembly?.ports, nativeLoginAssembly);
//   const touchRoute = assembly?.attachRoute(server);
//   // in dispatchExt, before the generic qfcore namespace:
//   if (touchRoute && await touchRoute.handleHttp(req, res)) return;
//
// Any missing dependency -> null assembly -> ports undefined -> exactly
// today's view-only behaviour. Nothing here reads env, files or credentials;
// provisioning sessionAuthority/hostInput/authenticate is the deployer's job
// and remains a registered gap until a real host agent supplies them.
const { createTouchRoute } = require('./touch5-route.cjs');

function createTouchAssembly(deps = {}) {
  const { sessionAuthority, hostInput, hostOwnerFor, permits, isTrusted, authenticate } = deps;
  if (!sessionAuthority || typeof sessionAuthority.current !== 'function' ||
      typeof sessionAuthority.permits !== 'function' ||
      !hostInput || typeof hostInput.apply !== 'function' ||
      typeof hostOwnerFor !== 'function' ||
      typeof permits !== 'function' || typeof isTrusted !== 'function' ||
      typeof authenticate !== 'function') return null;
  const ports = Object.freeze({ sessionAuthority, hostInput, hostOwnerFor, permits, isTrusted });
  return Object.freeze({
    ports,
    attachRoute(server) {
      if (!server || typeof server.createTouchSession !== 'function') return null;
      return createTouchRoute({ authenticate, createTouchSession: server.createTouchSession });
    },
  });
}

module.exports = { createTouchAssembly };
