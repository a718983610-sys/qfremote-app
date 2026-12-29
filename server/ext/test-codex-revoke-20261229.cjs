'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evaluateSessionRevocation } = require('./session-revoke-eval.cjs');
const { buildInvalidationReceipt, createAccountSelfService, DELETION_CHECKLIST } = require('./account-selfservice-core.js');

test('real revocation receipt is required before deletion can continue', () => {
  for (const detail of ['closed-and-restored', 'no-active-sessions', 'already-locked']) {
    const receipt = buildInvalidationReceipt({ xidIds: ['one'], extIds: ['two'], webPush: { pushed: true, detail } });
    assert.equal(evaluateSessionRevocation(receipt).ok, true);
  }
  for (const detail of ['closed-restore-unconfirmed', 'svc-config-unavailable', 'skipped-guarded-admin']) {
    const receipt = buildInvalidationReceipt({ webPush: { pushed: true, detail } });
    assert.equal(evaluateSessionRevocation(receipt).code, 'SESSION_REVOKE');
  }
  for (const input of [null, {}, { ok: false, allRevoked: true }, { allRevoked: true, webPush: null }, { allRevoked: false }]) assert.equal(evaluateSessionRevocation(input).ok, false);
});

test('unconfirmed revocation prevents every later purge step and preserves pending state', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-revoke-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 100;
  const svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 1 });
  assert.equal((await svc.requestDeletion({ username: 'alice', password: 'pw', confirmText: '注销' }, { verifyPassword: async () => true })).ok, true);
  now++;
  let later = 0;
  const steps = Object.fromEntries(DELETION_CHECKLIST.filter(x => x.kind === 'purge').map(x => [x.id, async () => { later++; return { ok: true }; }]));
  steps['revoke-sessions'] = async () => evaluateSessionRevocation({ allRevoked: false });
  const result = await svc.executeDue({ steps });
  assert.equal(result[0].ok, false);
  assert.equal(later, 0);
  assert.equal(svc.deletionStatus('alice').status, 'pending');
  steps['delete-account'] = Object.assign(async () => ({ ok: false }), { available: () => false });
  steps['revoke-sessions'] = async () => { later++; return { ok: true }; };
  await svc.executeDue({ steps });
  assert.equal(later, 0);
  const source = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.equal(source.includes("'delete-account': async (u) => enqueueOp(() => runMcdbOp('ban', u))"), false);
  assert.ok(source.includes("QFEXT_ACCOUNT_DELETE_EXECUTE !== '1'"));
});
