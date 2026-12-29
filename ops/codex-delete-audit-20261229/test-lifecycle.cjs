'use strict';
// Explicit test doubles cover unavailable MC, entitlement and identity ports.
// No result here is described as a live end-to-end account deletion.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const core = require('../../server/ext/account-selfservice-core');
const { createDeleteSteps } = require('../../server/ext/account-delete-steps.cjs');
const { createApiKeyDesk } = require('../../server/ext/product-session/api-key-desk.cjs');
const { createProfileCore } = require('../../server/ext/profile-core');
const { createFilesCore } = require('../../server/ext/files-core');
const { createFeedbackStore } = require('../../server/ext/account-feedback.cjs');
const ids = core.DELETION_CHECKLIST.filter(s => s.kind === 'purge').map(s => s.id);
const start = Date.parse('2026-12-01T00:00:00Z');
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-lifecycle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
for (const failedStep of ids) {
  test('persisted full-plan retry after simulated failure of ' + failedStep + ' preserves prefix receipts and processes entitlements once', async t => {
    const dataDir = folder(t);
    const service = now => core.createAccountSelfService({ dataDir, now: () => now,
      resolveSubject: () => 'test-registration-A' });
    await service(start).requestDeletion({ username: 'alice', password: 'x', confirmText: '注销' }, { verifyPassword: () => true });
    const effects = [], attempts = new Map();
    let unavailable = true;
    const steps = Object.fromEntries(ids.map(id => [id, (user, ctx) => {
      attempts.set(id, (attempts.get(id) || 0) + 1);
      assert.equal(user, 'alice');
      assert.equal(ctx.subject, 'test-registration-A');
      assert.equal(ctx.idempotencyKey, ctx.operationId + '/' + id);
      if (id === failedStep && unavailable) return { ok: false, code: 'TEST_SUBSYSTEM_UNAVAILABLE', noEffect: true };
      effects.push(id);
      return { ok: true };
    }]));
    const due = start + core.COOLING_MS_DEFAULT;
    const first = (await service(due).executeDue({ steps }))[0];
    assert.equal(first.ok, false);
    assert.deepEqual(effects, ids.slice(0, ids.indexOf(failedStep)));
    assert.equal(first.steps.find(s => s.id === failedStep).result, 'FAILED');
    assert.equal(first.steps.some(s => s.result === 'RETAINED'), false);
    assert.equal(service(due).deletionStatus('alice').pending, true);
    assert.equal(service(due).deletionStatus('alice').phase, 'retry');
    unavailable = false;
    assert.equal((await service(due).executeDue({ steps }))[0].ok, true);
    assert.deepEqual(effects, ids);
    assert.equal(effects.filter(id => id === 'void-entitlements').length, 1);
    assert.equal(attempts.get(failedStep), 2);
    assert.equal(service(due).deletionStatus('alice').status, 'executed');
    assert.deepEqual(await service(due).executeDue({ steps }), []);
  });
}

test('the real supported local stores revoke credentials before erasure and preserve other owners', async t => {
  const dataDir = folder(t), licenseDir = path.join(dataDir, 'license');
  fs.mkdirSync(licenseDir);
  const token = 'test-device-token';
  const device = createHash('sha256').update(token).digest('hex');
  const api = createApiKeyDesk({ dataDir,
    lookupDevice: owner => ({ owner, deviceId: device, tokenHash: device, lookup: true, bound: true }) });
  const alice = api.generate('alice', device, token), bob = api.generate('bob', device, token);
  assert.equal(alice.ok, true);
  assert.equal(bob.ok, true);
  fs.writeFileSync(path.join(dataDir, 'profiles.json'), JSON.stringify({ users: {
    alice: { nickname: 'private' }, bob: { nickname: 'keep' } } }));
  fs.writeFileSync(path.join(dataDir, 'profile-mod.json'), JSON.stringify({ seq: 0, items: [] }));
  const profile = createProfileCore({ dataDir });
  const files = createFilesCore({ dir: licenseDir, lic: { readConfig: () => ({}) } });
  const stage = u => files.stage(u, { toNode: 'office', filename: 'private.txt', contentBase64: Buffer.from(u).toString('base64') }, start);
  const fa = stage('alice'), fb = stage('bob');
  assert.equal(fa.ok, true); assert.equal(fb.ok, true);
  const feedback = createFeedbackStore({ dataDir });
  feedback.submit('alice', 'private feedback', { ticket: 'alice-note' });
  feedback.submit('bob', 'peer feedback', { ticket: 'peer-note' });
  const local = createDeleteSteps(() => ({ dataDir, apiKeyDesk: api, profileCore: profile, fileStage: files }));
  assert.equal((await local['revoke-api-keys']('alice')).ok, true);
  assert.equal(api.verify('alice', alice.id, alice.secret).ok, false);
  for (const id of ['delete-profile', 'delete-feedback', 'delete-owned-files']) {
    assert.equal((await local[id]('alice')).ok, true, id);
    assert.equal((await local[id]('alice')).ok, true, 'idempotent ' + id);
  }
  assert.equal(api.verify('bob', bob.id, bob.secret).ok, true);
  assert.equal(createFeedbackStore({ dataDir }).list('alice').length, 0);
  assert.equal(createFeedbackStore({ dataDir }).list('bob').length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'profiles.json'))).users.alice, undefined);
  assert.equal(fs.existsSync(path.join(licenseDir, 'file-stage-blobs', fa.id + '.bin')), false);
  assert.equal(fs.existsSync(path.join(licenseDir, 'file-stage-blobs', fb.id + '.bin')), true);
  const newer = api.generate('alice', device, token);
  assert.equal(newer.ok, true);
  assert.equal(api.verify('alice', alice.id, alice.secret).ok, false);
  assert.equal(api.verify('alice', newer.id, newer.secret).ok, true);
});
