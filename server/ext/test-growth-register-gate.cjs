'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto');
const { Readable } = require('node:stream');
const register = require('../register/server');
const source = fs.readFileSync(require.resolve('../register/server'), 'utf8');
const body = source.match(/  async function handleRegister\(req, res\) \{[\s\S]*?\n  \}/)[0];
async function run(check) {
  let creates = 0, calls = [], result;
  const sandbox = { ...register, crypto, Date, L6_MSG: 'existing registration', console,
    state: { devices: {}, ipWindows: {} }, clientIp: () => '8.8.8.8',
    parseCookies: () => ({ qfr_did: 'local-test-device' }), deviceKeyOf: () => 'local-composite-device',
    shortHash: () => 'local-short', saveState() {}, log() {},
    licInternal: async (route, payload) => { calls.push([route, payload]); return route.endsWith('register-check') ? check : { ok: true }; },
    createAccount: async () => { creates++; return { ok: true }; },
    fs: { appendFileSync() {} }, accountsFile: 'unused-in-memory-fixture',
    sendJson: (res, status, out) => { result = { status, out }; },
  };
  const handle = vm.runInNewContext('(' + body + ')', sandbox);
  const req = Readable.from([JSON.stringify({ username: 'alice123', password: 'Local1234', password2: 'Local1234' })]);
  await handle(req, {});
  return { ...result, creates, calls };
}
for (const check of [null, { ok: false }, { ok: true }, { ok: true, allow: 'yes' }]) {
  test('registration cannot create an account when the registration authority is unavailable ' + JSON.stringify(check), async () => {
    const out = await run(check);
    assert.equal(out.status, 503);
    assert.equal(out.out.ok, false);
    assert.equal(out.creates, 0);
    assert.equal(out.calls.length, 1);
  });
}
test('unverified registration origin is an operational error, distinct from an existing-account rejection', async () => {
  const unavailable = await run({ ok: true, allow: false, reason: 'origin-unverified' });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.out.code, 'REGISTER_ORIGIN_UNAVAILABLE');
  const used = await run({ ok: true, allow: false, reason: 'device' });
  assert.equal(used.out.ok, false);
  assert.equal(used.creates, 0);
});
test('a verified registration gate preserves the existing successful create path', async () => {
  const out = await run({ ok: true, allow: true });
  assert.equal(out.out.ok, true);
  assert.equal(out.creates, 1);
});
