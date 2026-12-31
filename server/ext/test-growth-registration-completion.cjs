'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { createLicenseCore } = require('./license-core');
const at = Date.parse('2026-12-01T00:00:00Z');
async function complete(lic, body, now = at, growth = null, lookupInviter) {
  try { return require('./registration-completion.cjs').completeRegistration(body, { lic, now, growth, lookupInviter }); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    const source = fs.readFileSync(require.resolve('./server'), 'utf8');
    const start = source.indexOf("      if (req.method === 'POST' && p === '/internal/license/register-success') {");
    const end = source.indexOf("      if (req.method === 'POST' && p === '/internal/license/issue')", start);
    let result;
    const call = vm.runInNewContext('(async function(){' + source.slice(start, end) + '})', {
      req: { method: 'POST' }, p: '/internal/license/register-success', body, now, lic, growthLedger: growth,
      res: {}, log() {}, sendJson: (res, status, value) => { result = { status, body: value }; },
    });
    await call(); return result;
  }
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-reg-completion-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lic = createLicenseCore({ dir, allowEmptyState: true, mirrorFile: path.join(dir, 'mirror'), registrationServerIPs: [], clock: () => at });
  const body = { username: 'alice123', deviceHash: 'device-A', ip: '8.8.8.8' };
  return { dir, lic, body };
}
test('duplicate completion preserves the original registration time and grants the trial once', async t => {
  const { lic, body } = fixture(t);
  assert.equal((await complete(lic, body)).body.ok, true);
  const before = JSON.stringify(lic.state()), keys = lic.accountKeys('alice123').length;
  assert.equal((await complete(lic, body, at + 7200000)).body.ok, true);
  assert.equal(JSON.stringify(lic.state()), before);
  assert.equal(lic.accountKeys('alice123').length, keys);
});
test('a completion cannot overwrite another account device or public-IP ledger row', async t => {
  for (const same of ['device', 'ip']) {
    const { lic, body } = fixture(t);
    lic.registerSuccess('bob12345', 'device-B', '1.1.1.1', at);
    const before = fs.readFileSync(lic._file, 'utf8');
    const attempted = { ...body, ...(same === 'device' ? { deviceHash: 'device-B' } : { ip: '1.1.1.1' }) };
    assert.equal((await complete(lic, attempted)).body.ok, false);
    assert.equal(fs.readFileSync(lic._file, 'utf8'), before);
  }
});
test('legacy or inconsistent account state is held without guessing a new registration or trial', async t => {
  const { lic, body } = fixture(t);
  lic.ensureAccount('alice123', at - 1000, {}); lic.save();
  const before = fs.readFileSync(lic._file, 'utf8');
  assert.equal((await complete(lic, body)).body.ok, false);
  assert.equal(fs.readFileSync(lic._file, 'utf8'), before);
});
test('missing invitation service is an honest partial result after confirmed license registration', async t => {
  const { lic, body } = fixture(t);
  const result = await complete(lic, { ...body, inviteCode: 'CODE0001' });
  assert.equal(result.body.ok, false);
  assert.equal(result.body.registrationComplete, true);
  assert.equal(result.body.invite.code, 'GROWTH_UNAVAILABLE');
  assert.equal(lic.accountKeys('alice123').length, 1);
});
function growthFixture() {
  let calls = 0, payload;
  const codes = { CODE0001: { owner: 'inviter12', ownerSubject: 'test-registration-of-inviter' } };
  return { service: {
    availabilityError: () => null, activity: () => ({ state: 'open' }), _store: () => ({ codes }),
    bindInvite: input => { calls++; payload = input; return { ok: true, status: 'bound' }; },
  }, calls: () => calls, payload: () => payload };
}
test('invitation binding uses original registration time and is never extended by a callback retry', async t => {
  const { lic, body } = fixture(t);
  await complete(lic, body);
  const g = growthFixture();
  const result = await complete(lic, { ...body, inviteCode: 'CODE0001' }, at + 3600000, g.service,
    () => ({ ok: true, exists: true, subject: 'test-registration-of-inviter' }));
  assert.equal(result.body.ok, true);
  assert.equal(g.payload().registeredAt, at);
});
test('self invitations, deleted inviters and unknown identity generations do not reach the reward service', async t => {
  const self = fixture(t), own = growthFixture();
  own.service._store().codes.CODE0001.owner = 'alice123';
  assert.equal((await complete(self.lic, { ...self.body, inviteCode: 'CODE0001' }, at, own.service,
    () => ({ ok: true, exists: true, subject: 'test-registration-of-inviter' }))).body.ok, false);
  assert.equal(own.calls(), 0);
  for (const lookup of [
    () => ({ ok: true, exists: false }), () => ({ ok: true, exists: true }),
    () => ({ ok: true, exists: true, subject: 'replacement-registration' }), () => { throw new Error('account subsystem unavailable'); },
  ]) {
    const { lic, body } = fixture(t), g = growthFixture();
    const result = await complete(lic, { ...body, inviteCode: 'CODE0001' }, at, g.service, lookup);
    assert.equal(result.body.ok, false);
    assert.equal(g.calls(), 0);
  }
});
test('binding failure or exception is not converted into a successful complete registration chain', async t => {
  for (const binder of [() => ({ ok: false, code: 'BIND_PENDING' }), () => { throw new Error('disk failure'); }]) {
    const { lic, body } = fixture(t), g = growthFixture();
    g.service.bindInvite = binder;
    const result = await complete(lic, { ...body, inviteCode: 'CODE0001' }, at, g.service,
      () => ({ ok: true, exists: true, subject: 'test-registration-of-inviter' }));
    assert.equal(result.body.ok, false);
    assert.equal(result.body.registrationComplete, true);
    assert.equal(result.body.pending, true);
  }
});
test('an already registered account cannot use completion retries to attach someone else new device/IP history', async t => {
  const { lic, body } = fixture(t);
  await complete(lic, body);
  const before = fs.readFileSync(lic._file, 'utf8');
  assert.equal((await complete(lic, { ...body, deviceHash: 'new-device', ip: '9.9.9.9' })).body.ok, false);
  assert.equal(fs.readFileSync(lic._file, 'utf8'), before);
});
