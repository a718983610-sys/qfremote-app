'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountSelfService } = require('./account-selfservice-core');
const at = Date.parse('2026-12-01T00:00:00Z');
const input = { username: 'alice', password: 'local', confirmText: '注销' };

for (const [label, invalidate] of [
  ['throws', () => { throw new Error('secret=xid-test-do-not-return'); }],
  ['ambiguous acknowledgement', () => ({ revokedCount: 3 })],
  ['negative acknowledgement', () => ({ allRevoked: false, revokedCount: 3 })],
]) {
  test('recorded request remains pending and reports failure when session revocation ' + label, async () => {
    const service = createAccountSelfService({ now: () => at });
    const out = await service.requestDeletion(input, { verifyPassword: () => true, invalidateSessions: invalidate });
    assert.equal(out.ok, false);
    assert.equal(out.pending, true);
    assert.equal(out.code, 'DELETION_REQUEST_REVOKE');
    assert.equal(service.deletionStatus('alice').pending, true);
    assert.equal(out.executeAfter, at + 15 * 86400000);
    assert.doesNotMatch(JSON.stringify(out), /secret=|xid-test/);
    const again = await service.requestDeletion(input, { verifyPassword: () => true });
    assert.equal(again.executeAfter, out.executeAfter);
  });
}

test('the request asks for strict deletion persistence and returns only a session count', async () => {
  const service = createAccountSelfService({ now: () => at });
  const result = await service.requestDeletion(input, { verifyPassword: () => true,
    invalidateSessions: (user, options) => {
      assert.equal(user, 'alice');
      assert.equal(options?.deletion, true);
      return { allRevoked: true, revokedCount: 1, uniqueSessionIds: ['xid:private-test-cookie'],
        webPush: { pushed: true, detail: 'no-active-sessions' } };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.sessionRevoked, true);
  assert.equal(result.sessions.revokedCount, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-test-cookie|uniqueSessionIds/);
});
