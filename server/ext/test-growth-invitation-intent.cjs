'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto');
const { Readable } = require('node:stream'), register = require('../register/server');
async function run(inviteCode, receipt, fault) {
  const text = fs.readFileSync(require.resolve('../register/server'), 'utf8')
    .match(/  async function handleRegister\(req, res\) \{[\s\S]*?\n  \}/)[0];
  let result, payload, claim, creates = 0; const records = [];
  const createAccount = async () => { creates++; return { ok: true }; };
  createAccount.reservations = {
    claim: data => { claim = data; return { ok: true, id: 'test-operation' }; },
    created: () => ({ ok: true }), release: () => ({ ok: true }),
  };
  const call = vm.runInNewContext('(' + text + ')', { ...register, crypto, Date, Buffer, console,
    createAccount, state: { devices: {}, ipWindows: {} }, L6_MSG: 'exists', log() {}, saveState() {},
    clientIp: () => '8.8.8.8', parseCookies: () => ({ qfr_did: 'A' }), deviceKeyOf: () => 'A', shortHash: String,
    accountsFile: 'receipts', fs: { appendFileSync(file, line) {
      if (fault) throw new Error('disk unavailable'); records.push(JSON.parse(line));
    } },
    licInternal: async (route, data) => {
      if (route.endsWith('register-check')) return { ok: true, allow: true };
      payload = data; return receipt;
    },
    sendJson: (res, status, out) => { result = { status, out }; },
  });
  const data = { username: 'alice123', password: 'Local1234', password2: 'Local1234' };
  if (inviteCode !== undefined) data.inviteCode = inviteCode;
  const req = Readable.from([JSON.stringify(data)]);
  await call(req, {});
  return { ...result, payload, claim, records, creates };
}
test('registration forwards and durably retains the supplied invitation code without guessing identity', async () => {
  const x = await run(' code0001 ', { ok: true, registrationComplete: true, registeredAt: 123, invite: { ok: true, status: 'bound' } });
  assert.equal(x.payload.inviteCode, 'CODE0001');
  if (x.claim) assert.equal(x.claim.inviteCode, 'CODE0001');
  assert.equal(x.records[0].invitation.code, 'CODE0001');
  assert.equal(x.records[0].invitation.registeredAt, 123);
  assert.equal(x.records[0].invitation.pending, false);
  assert.equal(x.out.ok, true);
});
test('old or incomplete license replies cannot silently discard a requested invitation', async () => {
  for (const receipt of [{ ok: true, invite: null },
    { ok: false, registrationComplete: true, registeredAt: 123, pending: true, invite: { ok: false, code: 'GROWTH_UNAVAILABLE' } }]) {
    const x = await run('CODE0001', receipt);
    assert.equal(x.out.ok, false);
    assert.equal(x.out.accountCreated, true);
    assert.equal(x.out.registrationComplete, true);
    assert.equal(x.out.invite.ok, false);
    assert.equal(x.status, 503);
    assert.equal(x.records[0].invitation.code, 'CODE0001');
    assert.equal(x.records[0].invitation.pending, true);
  }
});
test('a known declined invitation is reported honestly and its receipt is retained', async () => {
  const x = await run('CODE0001', { ok: false, registrationComplete: true, registeredAt: 123,
    pending: false, invite: { ok: false, code: 'SELF_INVITE' } });
  assert.equal(x.out.ok, false); assert.equal(x.out.pending, false);
  assert.equal(x.out.invite.code, 'SELF_INVITE');
  assert.equal(x.records[0].invitation.pending, false);
});
test('malformed invitation transport is rejected before account creation', async () => {
  for (const code of [{ email: 'someone@example.com' }, 'X'.repeat(129)]) {
    const x = await run(code, { ok: true });
    assert.equal(x.out.ok, false); assert.equal(x.creates, 0);
  }
});
test('ordinary registration has no invitation dependency', async () => {
  const x = await run(undefined, { ok: true });
  assert.equal(x.out.ok, true);
  assert.equal(x.records[0].invitation, undefined);
});
