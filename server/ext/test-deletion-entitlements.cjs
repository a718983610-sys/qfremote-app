'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createLicenseCore } = require('./license-core');
const now = Date.parse('2026-12-01T00:00:00Z');
const factory = fs.readFileSync(require.resolve('./server.js'), 'utf8')
  .match(/function accountDeletionSteps\(\) \{[\s\S]*?\n\}/)[0];

function fixture(t, permanent) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-entitlement-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lic = createLicenseCore({ dir, allowEmptyState: true, mirrorFile: path.join(dir, 'mirror'), clock: () => now });
  lic.registerSuccess('alice', 'device-alice', '8.8.8.8', now);
  lic.registerSuccess('bob', 'device-bob', '1.1.1.1', now);
  lic.grantProDays('alice', 30, 'paid', now, { orderId: 'test-order' });
  if (permanent) lic.grantPermanentPro('alice', 'invite', now, { grantId: 'test-permanent' });
  const pointsData = { users: { alice: { earn: { balance: 900, ledger: [] } }, bob: { score: 42 } },
    devices: { alice: 'shared-device', bob: 'shared-device' }, deviceDays: { 'shared-device': { total: 200 } } };
  const file = path.join(dir, 'points.json');
  fs.writeFileSync(file, JSON.stringify(pointsData));
  let saveCount = 0;
  const steps = vm.runInNewContext('(' + factory + ')()', { lic, pointsData, require,
    Date: { now: () => now }, savePoints: () => {
      saveCount++;
      fs.writeFileSync(file + '.tmp', JSON.stringify(pointsData));
      fs.renameSync(file + '.tmp', file);
    },
  });
  return { lic, steps, pointsData, file, saves: () => saveCount };
}

for (const permanent of [false, true]) {
  test((permanent ? 'permanent plus retained limited' : 'limited paid') + ' Pro cannot be claimed erased by the generic key reclaim port', async t => {
    const x = fixture(t, permanent);
    const before = JSON.stringify(x.lic.state());
    const result = await x.steps['void-entitlements']('alice');
    assert.equal(result.ok, false, 'ordinary reclaim leaves Pro and account records');
    assert.equal(result.code, 'ENTITLEMENT_CLOSE_UNAVAILABLE');
    assert.equal(result.noEffect, true);
    assert.equal(JSON.stringify(x.lic.state()), before);
    assert.equal(x.lic.proState('alice', now).proActive, true);
    assert.equal(x.saves(), 0);
  });
}

test('device closure cannot use key reclaim as proof of deleting the registration and reverse bindings', async t => {
  const x = fixture(t, false);
  const before = JSON.stringify(x.lic.state());
  const out = await x.steps['unbind-devices']('alice');
  assert.equal(out.ok, false);
  assert.equal(out.code, 'DEVICE_CLOSE_UNAVAILABLE');
  assert.equal(x.steps['unbind-devices'].available(), false);
  assert.equal(JSON.stringify(x.lic.state()), before);
});

test('a failed points write and retry cannot turn partial entitlement work into success', async t => {
  const x = fixture(t, false);
  const memory = JSON.stringify(x.pointsData);
  const bytes = fs.readFileSync(x.file, 'utf8');
  fs.mkdirSync(x.file + '.tmp');
  assert.equal((await x.steps['void-entitlements']('alice')).ok, false);
  fs.rmdirSync(x.file + '.tmp');
  assert.equal((await x.steps['void-entitlements']('alice')).ok, false);
  assert.equal(JSON.stringify(x.pointsData), memory);
  assert.equal(fs.readFileSync(x.file, 'utf8'), bytes);
  assert.equal(x.pointsData.users.bob.score, 42);
  assert.equal(x.pointsData.deviceDays['shared-device'].total, 200);
});
