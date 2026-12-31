'use strict';

// This adapter does not repair or invent historical ownership. The frozen
// licensing core is called only for a new, unambiguous registration.
async function completeRegistration(input, { lic, now, growth, lookupInviter }) {
  const fail = (code, status = 503) => ({ status, body: { ok: false, code, pending: status === 503 } });
  const username = String(input.username || '').trim().toLowerCase();
  const device = String(input.deviceHash || '');
  const code = typeof input.inviteCode === 'string' ? input.inviteCode.trim().toUpperCase() : '';
  if (!/^[a-z0-9]{8,32}$/.test(username) || device.length > 256 ||
      !Number.isSafeInteger(now) || now <= 0 || (input.inviteCode != null &&
        (typeof input.inviteCode !== 'string' || input.inviteCode.length > 128))) return fail('VALIDATION', 400);
  let registeredAt;
  try {
    const ip = lic.registrationLedgerIP(input.ip);
    const state = lic.state(), ledger = state.regLedger;
    if (!ledger || !ledger.byDevice || !ledger.byIp) return fail('REGISTRATION_STATE_MISMATCH');
    const rows = [
      ...(device ? [ledger.byDevice[device]] : []),
      ...(ip ? Object.entries(ledger.byIp).filter(([key]) => lic.registrationLedgerIP(key) === ip).map(([, row]) => row) : []),
    ];
    if (rows.some(row => row && (typeof row.username !== 'string' || !Number.isSafeInteger(row.at)))) {
      return fail('REGISTRATION_STATE_MISMATCH');
    }
    if (rows.some(row => row && row.username !== username)) return fail('REGISTRATION_RESOURCE_CONFLICT', 409);
    const account = state.accounts[username];
    if (account) {
      const trialKey = state.keys[account.trialKeyId];
      if (account.legacy || !account.trial || !Number.isSafeInteger(account.trial.startAt) ||
          !trialKey || trialKey.username !== username || trialKey.plan !== 'trial') return fail('REGISTRATION_STATE_MISMATCH');
      if ((device && !ledger.byDevice[device]) || (ip && !rows.some(row => row && row.username === username))) {
        return fail('REGISTRATION_CALLBACK_CHANGED', 409);
      }
      registeredAt = account.trial.startAt;
    } else {
      if (rows.some(Boolean)) return fail('REGISTRATION_STATE_MISMATCH');
      lic.registerSuccess(username, device, ip, now);
      const committed = lic.state(), created = committed.accounts[username];
      const key = created && committed.keys[created.trialKeyId];
      if (!created?.trial || created.trial.startAt !== now || key?.username !== username || key.plan !== 'trial') {
        return fail('REGISTRATION_STATE_MISMATCH');
      }
      registeredAt = now;
    }
  } catch { return fail('REGISTRATION_LICENSE_UNAVAILABLE'); }

  const base = { registrationComplete: true, registeredAt };
  if (!code) return { status: 200, body: { ok: true, ...base, invite: null } };
  const partial = (code, pending = true) => ({ status: pending ? 503 : 409,
    body: { ok: false, ...base, pending, invite: { ok: false, code } } });
  // Published text says 2030-01-01, inclusive, Asia/Shanghai. No reward amounts
  // or module readiness are inferred from the calendar.
  if (now >= Date.parse('2030-01-02T00:00:00+08:00')) return partial('ACTIVITY_ENDED', false);
  if (!growth) return partial('GROWTH_UNAVAILABLE');
  try {
    if (growth.availabilityError()) return partial('GROWTH_UNAVAILABLE');
    if (growth.activity(now)?.state !== 'open') return partial('ACTIVITY_CLOSED', false);
    const rec = growth._store()?.codes?.[code];
    if (!rec) return partial('INVITE_CODE_UNKNOWN', false);
    const inviter = rec.official ? rec.beneficiary : rec.owner;
    if (!inviter || inviter === username) return partial('SELF_INVITE', false);
    // A username can be reused after deletion. Code issuance must bind a stable
    // registration subject and an authoritative account service must confirm it.
    const subject = rec.official ? rec.beneficiarySubject : rec.ownerSubject;
    const owner = typeof lookupInviter === 'function' ? await lookupInviter(inviter) : null;
    if (owner?.ok !== true) return partial('INVITER_LOOKUP_UNAVAILABLE');
    if (owner.exists === false) return partial('INVITER_DELETED', false);
    if (owner.exists !== true || typeof subject !== 'string' || !subject ||
        typeof owner.subject !== 'string' || !owner.subject) return partial('INVITER_IDENTITY_UNCONFIRMED');
    if (owner.subject !== subject) return partial('INVITER_GENERATION_CHANGED', false);
    const receipt = await growth.bindInvite({ invitee: username, code, registeredAt,
      inviterSubject: subject }, now);
    if (!receipt || receipt.ok !== true) return partial(receipt?.code || 'INVITATION_PENDING');
    return { status: 200, body: { ok: true, ...base, invite: receipt } };
  } catch { return partial('GROWTH_UNAVAILABLE'); }
}
module.exports = { completeRegistration };
