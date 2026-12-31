'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = require('./account-selfservice-core');
const required = ['fence-account', 'revoke-sessions', 'revoke-api-keys', 'revoke-automation',
  'unbind-devices', 'void-entitlements', 'delete-profile', 'delete-theme', 'delete-feedback',
  'delete-unattributed-feedback', 'delete-owned-files', 'delete-social', 'clear-registration',
  'clear-freeze-bans', 'detach-retained', 'delete-account'];
const start = Date.parse('2026-11-01T00:00:00Z');

test('every product data category is mandatory and removal of the account follows data closure', () => {
  const ids = core.DELETION_CHECKLIST.filter(s => s.kind === 'purge').map(s => s.id);
  for (const id of required) assert.ok(ids.includes(id), 'missing mandatory ' + id);
  assert.equal(ids[0], 'fence-account');
  assert.equal(ids.at(-1), 'delete-account');
  for (const access of ['revoke-sessions', 'revoke-api-keys', 'revoke-automation']) {
    assert.ok(ids.indexOf(access) < ids.indexOf('delete-profile'));
  }
  assert.ok(ids.indexOf('detach-retained') < ids.indexOf('delete-account'));
});

test('a partial plan never starts deleting data when a mandatory subsystem is unavailable', async () => {
  let now = start;
  const service = core.createAccountSelfService({ now: () => now });
  await service.requestDeletion({ username: 'alice', password: 'x', confirmText: '注销' }, { verifyPassword: () => true });
  now += core.COOLING_MS_DEFAULT;
  let effects = 0;
  const steps = Object.fromEntries(core.DELETION_CHECKLIST.filter(s => s.kind === 'purge' && s.id !== 'delete-account')
    .map(s => [s.id, () => { effects++; return { ok: true }; }]));
  assert.equal((await service.executeDue({ steps }))[0].ok, false);
  assert.equal(effects, 0);
  assert.equal(service.deletionStatus('alice').pending, true);
});

test('supported local ports propagate their real failures and never use profile reset as erasure', async () => {
  const { createDeleteSteps } = require('./account-delete-steps.cjs');
  const seen = [];
  const port = label => ({ purgeAccount: name => { seen.push([label, name]); return { ok: false, code: 'STORE_IO' }; } });
  const local = createDeleteSteps(() => ({
    apiKeyDesk: { revokeAccount: name => { seen.push(['api', name]); return { ok: true }; } },
    profileCore: port('profile'), fileStage: port('files'),
  }));
  assert.equal((await local['revoke-api-keys']('alice')).ok, true);
  for (const id of ['delete-profile', 'delete-owned-files']) {
    assert.equal(local[id].available(), true);
    assert.equal((await local[id]('alice')).code, 'STORE_IO');
    assert.equal(local[id].idempotent, true);
  }
  assert.deepEqual(seen, [['api', 'alice'], ['profile', 'alice'], ['files', 'alice']]);
  for (const id of ['fence-account', 'revoke-automation', 'delete-theme', 'delete-unattributed-feedback',
    'clear-registration', 'clear-freeze-bans', 'detach-retained']) {
    assert.equal(local[id].available(), false, id);
    const out = await local[id]('alice');
    assert.equal(out.ok, false, id);
    assert.equal(out.noEffect, true, id);
  }
});

test('the actual production factory uses only the strict profile purge port', async () => {
  const factory = fs.readFileSync(require.resolve('./server.js'), 'utf8')
    .match(/function accountDeletionSteps\(\) \{[\s\S]*?\n\}/)[0];
  let purged = 0, resets = 0;
  const sandbox = { require, lic: {}, apiKeyDesk: null, fileStage: null, leaCore: null, DATA_DIR: null,
    profileCore: { purgeAccount: () => { purged++; return { ok: true }; },
      adminReset: () => { resets++; } },
  };
  const steps = vm.runInNewContext('(' + factory + ')()', sandbox);
  assert.equal((await steps['delete-profile']('alice')).ok, true);
  assert.equal(purged, 1);
  assert.equal(resets, 0);
  for (const id of required) assert.equal(typeof steps[id], 'function', id);
});

test('missing local modules are detected before execution and cannot return a successful purge', async () => {
  const { createDeleteSteps } = require('./account-delete-steps.cjs');
  const local = createDeleteSteps(() => ({}));
  for (const id of ['revoke-api-keys', 'delete-profile', 'delete-owned-files', 'delete-feedback', 'delete-social']) {
    assert.equal(local[id].available(), false, id);
    const out = await local[id]('alice');
    assert.equal(out.ok, false);
    assert.equal(out.noEffect, true);
  }
});
