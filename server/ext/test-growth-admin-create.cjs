'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
async function run(receipt, options = {}) {
  const source = fs.readFileSync(require.resolve('./server'), 'utf8');
  const start = source.indexOf("      if (req.method === 'POST' && p === '/admin/api/users/create') {");
  const end = source.indexOf('      // 独立站长页', start);
  const block = source.slice(start, end);
  let repairs = 0, reads = 0, result;
  const account = options.noLicense ? undefined : { trial: { expiresMs: Date.now() + 86400000 }, trialKeyId: 'trial-key' };
  const state = { accounts: { alice123: account }, keys: { 'trial-key': { username: options.wrongOwner ? 'bob12345' : 'alice123', plan: 'trial' } } };
  const context = { Date, Promise, setTimeout, p: '/admin/api/users/create', auth: { user: 'test-owner' }, REG_INTERNAL_BASE: 'http://127.0.0.1:1',
    readJsonBody: async () => ({ username: 'Alice123', password: 'Local1234', displayName: 'Alice' }),
    postInternalJson: async () => receipt, log() {},
    lic: { state: () => state, registerSuccess: name => {
      repairs++; state.accounts[name] = { trial: { expiresMs: Date.now() + 86400000 }, trialKeyId: 'new-trial' };
    } },
    loadDb: () => { reads++; return new Map(); },
    findDbUser: () => options.absent ? null : { creation: Date.now() / 1000 + (options.future ? 3600 : -1) },
    sendJson: (res, status, out) => { result = { status, out }; },
  };
  const call = vm.runInNewContext('(async function(req,res){' + block + '})', context);
  await call({ method: 'POST' }, {});
  return { ...result, repairs, reads };
}
for (const future of [false, true]) {
  test('an unconfirmed create result cannot be promoted to success by account age, future=' + future, async () => {
    const x = await run(null, { noLicense: true, future });
    assert.equal(x.out.ok, false);
    assert.equal(x.out.pending, true);
    assert.equal(x.repairs, 0);
    assert.equal(x.reads, 0);
  });
}
test('a trusted partial creation receipt is passed through without regranting the trial', async () => {
  const x = await run({ ok: false, accountCreated: true, pending: true, code: 'REGISTRATION_LICENSE_PENDING' }, { noLicense: true });
  assert.equal(x.out.ok, false);
  assert.equal(x.out.accountCreated, true);
  assert.equal(x.repairs, 0);
});
test('a complete create receipt requires the requested account and a matching license trial owner', async () => {
  for (const options of [{ noLicense: true }, { wrongOwner: true }]) {
    const x = await run({ ok: true, username: 'alice123', licOk: true }, options);
    assert.equal(x.out.ok, false);
    assert.equal(x.repairs, 0);
  }
  const wrong = await run({ ok: true, username: 'bob12345', licOk: true });
  assert.equal(wrong.out.ok, false);
  for (const fields of [{ licOk: 'yes' }, { pending: true }, { accountCreated: false }]) {
    assert.equal((await run({ ok: true, username: 'alice123', licOk: true, ...fields })).out.ok, false);
  }
});
test('confirmed existing-business failures and a fully confirmed creation preserve their normal results', async () => {
  const failed = await run({ ok: false, code: 'USERNAME_TAKEN', msg: '已注册' });
  assert.equal(failed.out.ok, false);
  assert.equal(failed.out.code, 'USERNAME_TAKEN');
  const good = await run({ ok: true, username: 'alice123', licOk: true });
  assert.equal(good.out.ok, true);
  assert.equal(good.repairs, 0);
});
