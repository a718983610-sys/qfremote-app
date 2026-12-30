'use strict';
// Candidate host consent driver: the missing caller for
// host-control-consent.cjs prepare/accept. The consent module only verifies;
// somebody on the host must (a) show the prompt to the host user and
// (b) sign the decision with the host P-256 key. Both are injected:
//
//   prompt(challenge)          -> 'allow' | 'deny' | 'revoke' (user's tap)
//   sign(challenge, decision)  -> base64url P-1363 signature over
//                                 hostDecisionBytes(challenge, decision)
//   owner                      -> createHostControlConsent(...) owner
//
// Fail-closed: any missing piece, unknown decision, signing failure or
// rejected accept returns null and grants nothing. There is deliberately
// no default-allow, no remembered consent and no auto-approve timer here;
// the 120 s grant lifetime lives in host-control-consent.cjs itself.
const CHOICES = new Set(['allow', 'deny', 'revoke']);
const SCOPES = new Set(['input', 'clipboard:read-host', 'clipboard:write-host']);

function createHostConsentDriver({ owner, prompt, sign } = {}) {
  const ready = !!owner && typeof owner.prepare === 'function' &&
    typeof owner.accept === 'function' &&
    typeof prompt === 'function' && typeof sign === 'function';
  return Object.freeze({
    available: ready,
    async request(scope) {
      if (!ready || !SCOPES.has(scope)) return null;
      try {
        const challenge = owner.prepare(scope);
        if (!challenge) return null;
        const decision = await prompt(challenge);
        if (!CHOICES.has(decision)) return null;
        const signature = await sign(challenge, decision);
        if (typeof signature !== 'string' || !signature) return null;
        return owner.accept(challenge, decision, signature) || null;
      } catch {
        return null;
      }
    },
  });
}

module.exports = { createHostConsentDriver };
