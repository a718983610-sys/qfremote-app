'use strict';
// Candidate authenticate(req, body, path) for touch-session-route.cjs:
// reuses the native gateway ticket + P-256 proof channel, extended to bind
// the proof to the touch path (native-wire-touch.patch: verifyRequestForPath
// + signedLease purposes). No bearer/cookie旁路 is invented here.
//
// Purpose ruling R8-02-PURPOSE-01 (round8, isolated candidate): scheme B.
// The login ticket is IDENTITY ONLY: issuer mints purpose='identity'
// (native-login-issuer-identity.patch), audience
// 'qfr.product-native.identity.v1' (native-wire-identity.patch). It is not
// a readonly ticket and not a control ticket; no second control-purpose
// ticket is minted. Authentication here only proves who the caller is.
// Control authorization is separate and dynamic, checked on every op by
// touch-session-authority.cjs permits(): host consent (signed allow per
// scope/session binding) AND upstreamPermits (API permission settings,
// default all open, user-switchable, bound to the credential/key state;
// see touch-upstream-permits.cjs). authenticate() returning a handle
// therefore NEVER grants input by itself.
//
// The factory default stays purposes=[] (fail-closed): deployment
// composition must pass TOUCH_PURPOSES explicitly, so enabling touch is a
// registered composition decision, never a silent default. Legacy
// purpose='readonly' and any purpose='control' ticket are both rejected
// here (tests prove it).
//
// readHandle(claims) is injected by the native gateway assembly: it must
// re-check the live login (the gateway's internal current() today) and
// return the same opaque handle object for that login across calls, or
// null. That handle identity is what authority/broker WeakMaps key on.
const IDENTITY_PURPOSE = 'identity';
const TOUCH_PURPOSES = Object.freeze([IDENTITY_PURPOSE]);
const TOUCH_PATHS = new Set([
  '/license/api/qfcore/touch/v1/open',
  '/license/api/qfcore/touch/v1/close',
  '/license/api/qfcore/touch/v1/begin',
  '/license/api/qfcore/touch/v1/finish',
  '/license/api/qfcore/touch/v1/status',
]);

function createTouchAuthenticate(deps = {}) {
  const {
    signedLease, verifyRequestForPath, config, readHandle,
    purposes = [], now = () => Math.floor(Date.now() / 1000),
  } = deps;
  if (typeof signedLease !== 'function' ||
      typeof verifyRequestForPath !== 'function' ||
      !config || typeof config !== 'object' ||
      typeof readHandle !== 'function' ||
      !Array.isArray(purposes) ||
      !purposes.every(p => typeof p === 'string' && p.length > 0) ||
      typeof now !== 'function') return null;
  const allowedPurposes = new Set(purposes);

  return async function authenticate(req, body, path) {
    try {
      if (allowedPurposes.size === 0 || !TOUCH_PATHS.has(path) ||
          !Buffer.isBuffer(body) || body.length === 0) return null;
      const headers = req?.headersDistinct;
      if (!headers || headers.authorization?.length !== 1 ||
          headers['x-qfr-native-proof']?.length !== 1) return null;
      const at = now();
      const lease = signedLease(headers.authorization[0], config, at,
        { purposes: allowedPurposes });
      if (!lease || !allowedPurposes.has(lease.claims?.purpose)) return null;
      verifyRequestForPath(headers['x-qfr-native-proof'][0], body, lease,
        config, at, path);
      const handle = await readHandle(lease.claims);
      return handle && typeof handle === 'object' ? handle : null;
    } catch {
      return null;
    }
  };
}

module.exports = {
  createTouchAuthenticate, TOUCH_PATHS, IDENTITY_PURPOSE, TOUCH_PURPOSES,
};
