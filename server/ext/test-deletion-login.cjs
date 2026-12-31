'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountSelfService, COOLING_MS_DEFAULT } = require('./account-selfservice-core');
const at = Date.parse('2026-12-02T10:30:20.000Z');
const user = 'alice@example.test';
const good = () => ({
  ok: true, identityConfirmed: true, kind: 'interactive', delegated: false,
  username: user, actor: user, subject: 'registered-A', eventId: 'event-1',
  verifiedAt: at + 5, expiresAt: at + 30000,
});

async function fixture(consumeLogin) {
  let clock = at;
  const audit = [];
  const svc = createAccountSelfService({ now: () => clock, resolveSubject: () => 'registered-A',
    consumeLogin, audit: e => audit.push(e) });
  const auth = { verifyPassword: async () => true };
  const request = () => svc.requestDeletion({ username: user, confirmText: '注销', password: 'fixture' }, auth);
  assert.equal((await request()).ok, true);
  clock += 10;
  // A login cancellation must never fall back to the legacy password channel.
  let checks = 0;
  const cancel = (loginReceipt = 'opaque-ticket') => svc.cancelDeletion({ username: user, loginReceipt }, {
    verifyPassword: async () => { checks++; return false; },
  });
  return { svc, cancel, request, checks: () => checks, audit, setTime(ms) { clock = ms; } };
}

test('a consumed, interactive self login cancels automatically without another password', async () => {
  let received;
  const x = await fixture((ticket, expected) => { received = { ticket, expected }; return good(); });
  assert.equal((await x.cancel()).ok, true);
  assert.equal(x.checks(), 0);
  assert.equal(received.ticket, 'opaque-ticket');
  assert.equal(received.expected.username, user);
  assert.equal(received.expected.requestedAt, at);
  assert.equal(x.svc.deletionStatus(user).status, 'cancelled');
  assert.equal(x.svc.deletionGate(user).deletionPending, false);
  assert.doesNotMatch(JSON.stringify([x.audit, x.svc._state()]), /opaque-ticket|fixture/);
  assert.equal((await x.cancel()).ok, false);
  x.setTime(at + 20);
  await x.request();
  assert.equal((await x.cancel()).ok, false, 'login predates the next request');
});

for (const [name, patch] of Object.entries({
  'failed login': { ok: false }, 'identity still pending': { identityConfirmed: false },
  'silent refresh': { kind: 'refresh' }, 'background probe': { kind: 'probe' },
  'admin as user': { delegated: true }, 'different actor': { actor: 'admin' },
  'different account': { username: 'bob' }, 'new registration': { subject: 'registered-B' },
  'expired at equality': { expiresAt: at + 10 }, 'expired earlier': { expiresAt: at + 8 },
  'future marker': { verifiedAt: at + 11 }, 'no event id': { eventId: '' },
  'no expiry': { expiresAt: undefined }, 'pre-request login': { verifiedAt: at - 1 },
  'ambiguous delegation': { delegated: undefined },
})) {
  test('reject ' + name, async () => {
    const x = await fixture(() => ({ ...good(), ...patch }));
    const r = await x.cancel();
    assert.equal(r.ok, false);
    assert.equal(r.code, 'LOGIN_NOT_CONFIRMED');
    assert.equal(x.checks(), 0);
    assert.equal(x.svc.deletionStatus(user).pending, true);
  });
}

test('client claims, cached sessions and login checks cannot substitute for a trusted consumer', async () => {
  const x = await fixture(undefined);
  assert.equal((await x.cancel(good())).code, 'LOGIN_VERIFIER_UNAVAILABLE');
  assert.equal(x.checks(), 0);
  for (let i = 0; i < 3; i++) assert.equal(x.svc.deletionGate(user).deletionPending, true);
  const y = await fixture(() => { throw new Error('identity service unavailable'); });
  assert.equal((await y.cancel()).code, 'LOGIN_VERIFIER_UNAVAILABLE');
  assert.equal(y.svc.deletionStatus(user).pending, true);
});

test('a proof cannot survive the deadline while its consumer is running', async () => {
  const x = await fixture(async () => {
    x.setTime(at + COOLING_MS_DEFAULT);
    return { ...good(), expiresAt: at + COOLING_MS_DEFAULT + 500 };
  });
  assert.equal((await x.cancel()).code, 'COOLING_EXPIRED');
  assert.equal(x.svc.deletionStatus(user).pending, true);
});

test('legacy password confirmation only accepts boolean true, never an error object', async () => {
  const svc = createAccountSelfService();
  const input = { username: user, password: 'test', confirmText: '注销' };
  const rejected = { verifyPassword: async () => ({ ok: false }) };
  assert.equal((await svc.requestDeletion(input, rejected)).ok, false);
  assert.equal((await svc.requestDeletion(input, { verifyPassword: async () => true })).ok, true);
  assert.equal((await svc.cancelDeletion(input, rejected)).ok, false);
  assert.equal(svc.deletionStatus(user).pending, true);
});
