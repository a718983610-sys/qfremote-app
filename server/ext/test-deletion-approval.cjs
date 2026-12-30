'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function sweep(env) {
  const body = fs.readFileSync(require.resolve('./server.js'), 'utf8')
    .match(/async function accountDeletionSweep\(\) \{[\s\S]*?\n\}/)[0];
  let calls = 0;
  const result = await vm.runInNewContext('(' + body + ')()', {
    process: { env }, require, log: () => {},
    accountSelfService: { executeDue: () => { calls++; return []; } },
    accountDeletionSteps: () => ({}),
  });
  return { calls, result };
}

test('the real sweep never runs by default or on a flag alone', async () => {
  assert.equal((await sweep({})).calls, 0);
  const flag = await sweep({ QFEXT_ACCOUNT_DELETE_EXECUTE: '1' });
  assert.equal(flag.calls, 0);
  assert.equal(flag.result.code, 'DELETE_NOT_APPROVED');
});

test('environment values cannot approve themselves', async () => {
  const r = await sweep({ QFEXT_ACCOUNT_DELETE_EXECUTE: '1',
    QFEXT_ACCOUNT_DELETE_SHA256: 'c'.repeat(64), QFEXT_ACCOUNT_DELETE_APPROVED: '1' });
  assert.equal(r.calls, 0);
  assert.equal(r.result.ok, false);
});

test('independent approval, requested digest and bytes must all agree', () => {
  const { checkApproval, hashBundle } = require('./account-delete-approval.cjs');
  const read = file => Buffer.from('fixture:' + file);
  const pin = hashBundle(read);
  const env = { QFEXT_ACCOUNT_DELETE_EXECUTE: '1', QFEXT_ACCOUNT_DELETE_SHA256: pin };
  assert.match(pin, /^[a-f0-9]{64}$/);
  assert.equal(checkApproval(env, pin, read).ok, true);
  assert.equal(checkApproval({ ...env, QFEXT_ACCOUNT_DELETE_EXECUTE: 'true' }, pin, read).ok, false);
  for (const bad of [null, '', pin.slice(0, 63), 'a'.repeat(64), true]) {
    assert.equal(checkApproval(env, bad, read).ok, false);
    assert.equal(checkApproval({ ...env, QFEXT_ACCOUNT_DELETE_SHA256: bad }, pin, read).ok, false);
  }
  for (const file of ['server.js', 'account-selfservice-core.js', 'license-core.js', '../friends/chat/chat-server.js']) {
    const changed = path => path === file ? Buffer.from('changed') : read(path);
    assert.equal(checkApproval(env, pin, changed).ok, false, file);
  }
  assert.equal(checkApproval(env, pin, () => { throw new Error('missing'); }).ok, false);
});
