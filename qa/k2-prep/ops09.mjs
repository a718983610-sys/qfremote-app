// OPS-09 contract (K2.md item 5): API credential itself is the permission -
// no interactive confirmation; every request re-authorizes the credential
// and appends an audit entry. Revoked/expired/scope-missing deny.
export class Ops09Authorizer {
  constructor({ credentials, now = () => Date.now() }) {
    this.credentials = credentials; this.now = now; this.audit = [];
  }
  authorize(credId, scope) {
    const c = this.credentials.get(credId);
    let decision;
    if (!c) decision = { ok: false, reason: 'UNKNOWN_CREDENTIAL' };
    else if (c.revoked) decision = { ok: false, reason: 'REVOKED' };
    else if (c.expiresAt && c.expiresAt <= this.now()) decision = { ok: false, reason: 'EXPIRED' };
    else if (!c.scopes.includes(scope)) decision = { ok: false, reason: 'SCOPE_MISSING' };
    else decision = { ok: true, interactiveConfirm: false };
    this.audit.push({ credId, scope, at: this.now(), ...decision });
    return decision;
  }
}
