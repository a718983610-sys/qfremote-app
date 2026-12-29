'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { purgeFriendState, anonymizeForum, createDeleteSocialStep } = require('./account-social-purge.cjs');
const { decideDualKey } = require('./account-delete-gate.cjs');

test('mixed-case deletion removes all target links and leaves other accounts intact', () => {
  const state = { friends: { Alice: { Bob: 1 }, Bob: { ALICE: 1, carol: 2 } }, requests: [{ from: 'ALICE', to: 'bob' }, { from: 'bob', to: 'carol' }], shares: [{ owner: 'Alice', grantee: 'bob', status: 'active' }], sessions: { a: { user: 'Alice' }, b: { user: 'bob' } }, blocks: { Alice: {}, Bob: { ALICE: true, carol: true } } };
  assert.equal(purgeFriendState(state, ' ALICE ').ok, true);
  assert.deepEqual(state.friends, { Bob: { carol: 2 } });
  assert.deepEqual(state.requests, [{ from: 'bob', to: 'carol' }]);
  assert.equal(state.shares[0].revokeReason, 'account-delete');
  assert.deepEqual(state.sessions, { b: { user: 'bob' } });
  assert.deepEqual(state.blocks, { Bob: { carol: true } });
  assert.equal(purgeFriendState(state, 'alice').friends, 0);
  const db = { posts: { p: { author: 'Alice', replyToAuthor: 'ALICE', text: 'retained' } }, replies: {}, profiles: { Alice: {}, bob: {} }, sessions: { a: { user: 'ALICE' }, b: { user: 'bob' } } };
  assert.equal(anonymizeForum(db, 'alice').sessionsCleared, 1);
  assert.deepEqual(db.posts.p, { author: 'deleted-account', replyToAuthor: 'deleted-account', text: 'retained', authorAnonymized: true });
  assert.deepEqual(db.profiles, { bob: {} });
  assert.equal(anonymizeForum(db, 'alice').posts, 0);
});

test('unarmed sender performs no work and dual-key gate still requires both keys', async () => {
  let calls = 0;
  const step = createDeleteSocialStep({ postFriends: async () => { calls++; }, postForum: async () => { calls++; } });
  assert.equal(step.available(), false);
  assert.equal((await step('alice')).code, 'NOT_ARMED');
  assert.equal(calls, 0);
  assert.equal(decideDualKey({}, { internalSecret: '', deleteSecret: '' }).code, 'NOT_ARMED');
  assert.equal(decideDualKey({ 'x-qf-internal-secret': 'a' }, { internalSecret: 'a', deleteSecret: 'b' }).code, 'DUAL_KEY');
  assert.equal(decideDualKey({ 'x-qf-internal-secret': 'a', 'x-qf-delete-secret': 'b' }, { internalSecret: 'a', deleteSecret: 'b' }).ok, true);
});

test('partial and thrown receiver failures are reported without successful deletion', async () => {
  const step = createDeleteSocialStep({ enabled: () => true, postFriends: async () => ({ ok: false, code: 'CHAT_PURGE' }), postForum: async () => { throw new Error('private IO detail'); } });
  const result = await step('alice');
  assert.equal(result.ok, false);
  assert.equal(result.friendsCode, 'CHAT_PURGE');
  assert.equal(result.forumCode, 'FORUM_IO');
  assert.equal(JSON.stringify(result).includes('private'), false);
});
