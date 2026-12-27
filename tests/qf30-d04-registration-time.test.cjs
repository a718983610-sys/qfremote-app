'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const register = require('../server/register/server.js');
const { createLicenseCore } = require('../server/ext/license-core.js');
const { originalRegistrationTime } = require('../server/ext/retry-registration-time.cjs');

test('D04 pending retry sends the original registration timestamp', async () => {
  const state = {};
  register.upsertProvisioningPending(state, { username: 'alice001', deviceHash: 'dh', ip: '127.0.0.1', via: 'self-reg' }, 1700000000000);
  let sent = null;
  const result = await register.retryProvisioningPending(state, async (p) => { sent = p; return { ok: true }; }, 1700000060000);
  assert.equal(result[0].ok, true);
  assert.equal(sent.username, 'alice001');
  assert.equal(sent.registeredAt, 1700000000000);
  assert.equal(state.provisioningPending.alice001, undefined);
});

test('D04 delayed retry uses original time and repeated success does not reissue/extend', () => {
  const orig = 1700000000000, retryAt = orig + 48 * 3600000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-d04-'));
  try {
    const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror', 'status.json'), allowEmptyState: true });
    lic.save();
    assert.equal(originalRegistrationTime(undefined, retryAt), retryAt);
    assert.equal(originalRegistrationTime(retryAt + 1, retryAt), retryAt);
    assert.equal(originalRegistrationTime('not-a-time', retryAt), retryAt);
    assert.equal(originalRegistrationTime(orig, retryAt), orig);
    const stamped = originalRegistrationTime(orig, retryAt);
    const account = lic.registerSuccess('alice001', 'dh', '', stamped);
    assert.equal(account.trialKeyId != null, true);
    const tkey = account.trialKeyId;
    assert.equal(account.trial.expiresMs, orig + 72 * 3600000);
    const key = lic.state().keys[tkey];
    assert.equal(key.activatedAt, orig);
    assert.equal(key.expiresBaseMs, orig + 72 * 3600000);
    const again = lic.registerSuccess('alice001', '', '', retryAt);
    assert.equal(again.trialKeyId, tkey, 'retry must return the original trial key');
    assert.equal(again.trial.expiresMs, orig + 72 * 3600000, 'retry must not extend the original deadline');
    assert.equal(Object.values(lic.state().keys).filter(k => k.username === 'alice001').length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
