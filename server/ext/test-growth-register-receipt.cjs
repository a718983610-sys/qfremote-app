'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto');
const { Readable } = require('node:stream');
const register = require('../register/server');
const source = fs.readFileSync(require.resolve('../register/server'), 'utf8');
async function fixture(admin, licenseReceipt, fault) {
  let result, creates = 0;
  const name = admin ? 'handleAdminCreate' : 'handleRegister';
  const handleSource = source.match(new RegExp('  async function ' + name + '\\(req, res\\) \\{[\\s\\S]*?\\n  \\}'))[0];
  const sandbox = { ...register, crypto, Date, Buffer, console, L6_MSG: 'existing',
    state: { devices: {}, ipWindows: {} }, clientIp: () => '8.8.8.8', shortHash: () => 'short',
    deviceKeyOf: () => 'composite', parseCookies: () => ({ qfr_did: 'test-device' }), log() {},
    saveState() { if (fault === 'state') throw new Error('disk unavailable'); },
    licInternal: async route => route.endsWith('register-check') ? { ok: true, allow: true } : licenseReceipt,
    createAccount: async () => { creates++; return { ok: true }; },
    LIC_SECRET_FILE: 'test-secret', accountsFile: 'test-receipt', fs: {
      readFileSync: () => 'test-internal',
      appendFileSync() { if (fault === 'receipt') throw new Error('disk unavailable'); },
    },
    sendJson: (res, status, out) => { result = { status, out }; },
  };
  const handle = vm.runInNewContext('(' + handleSource + ')', sandbox);
  const req = Readable.from([Buffer.from(JSON.stringify({ username: 'alice123', password: 'Local1234',
    password2: 'Local1234', displayName: 'Alice', operator: 'test' }))]);
  req.headers = { 'x-qf-internal-secret': 'test-internal' };
  req.socket = { remoteAddress: '127.0.0.1' };
  await handle(req, {});
  return { ...result, creates };
}
for (const admin of [false, true]) {
  for (const receipt of [null, { ok: false }, { ok: 'yes' }]) {
    test('created account is reported as pending when license completion fails, admin=' + admin + ' receipt=' + JSON.stringify(receipt), async () => {
      const result = await fixture(admin, receipt);
      assert.equal(result.out.ok, false);
      assert.equal(result.out.accountCreated, true);
      assert.equal(result.out.pending, true);
      assert.equal(result.status, 503);
      assert.equal(result.creates, 1);
    });
  }
  test('failed receipt storage is not successful registration, admin=' + admin, async () => {
    const result = await fixture(admin, { ok: true }, 'receipt');
    assert.equal(result.out.ok, false);
    assert.equal(result.out.accountCreated, true);
    assert.equal(result.status, 503);
  });
  test('all confirmed stages preserve successful registration, admin=' + admin, async () => {
    const result = await fixture(admin, { ok: true });
    assert.equal(result.out.ok, true);
    assert.equal(result.creates, 1);
  });
}
