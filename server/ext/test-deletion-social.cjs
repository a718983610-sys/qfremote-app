'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const context = { subject: 'registered-1', operationId: 'delete-1', idempotencyKey: 'delete-1/delete-social' };
const body = { username: 'alice', ...context };
const keys = { internalSecret: 'internal-test', deleteSecret: 'deletion-test' };
const headers = { 'x-qf-internal-secret': keys.internalSecret, 'x-qf-delete-secret': keys.deleteSecret };
const receipt = service => ({ ...body, service, ok: true });

test('one key, missing approval, or a missing subject authority cannot enable the receiver', async () => {
  const { receive, decideDualKey } = require('./account-delete-gate.cjs');
  assert.equal(decideDualKey(headers, keys).ok, true);
  assert.equal(decideDualKey({}, keys).ok, false);
  assert.equal(decideDualKey({ ...headers, 'x-qf-delete-secret': 'internal-test' },
    { ...keys, deleteSecret: 'internal-test' }).ok, false);
  let calls = 0;
  const args = { keys, service: 'friends', readBody: () => body,
    purge: async () => { calls++; return { ok: true }; } };
  for (const cfg of [{}, { approved: () => true }, { approved: () => true, verifyOperation: () => ({ ...body, subject: 'other' }) }]) {
    const result = await receive({ headers }, { ...args, ...cfg });
    assert.equal(result.body.ok, false);
  }
  assert.equal(calls, 0);
});

test('an unarmed sender or incomplete transport configuration does no work', async () => {
  const { createDeleteSocialStep } = require('./account-social-purge.cjs');
  let calls = 0;
  for (const cfg of [{}, { enabled: () => true }]) {
    const step = createDeleteSocialStep({ ...cfg, postFriends: () => { calls++; } });
    assert.equal(step.available(), false);
    assert.equal((await step('alice', context)).ok, false);
  }
  assert.equal(calls, 0);
});

test('a generic 200, wrong account, mismatched generation or stale operation is never proof of social erasure', async () => {
  const { createDeleteSocialStep } = require('./account-social-purge.cjs');
  for (const res of [{ ok: true }, { ...receipt('friends'), username: 'bob' },
    { ...receipt('friends'), subject: 'registered-2' }, { ...receipt('friends'), operationId: 'old' },
    { ...receipt('friends'), idempotencyKey: 'other' }, receipt('forum'), { ...receipt('friends'), error: 'IO' }]) {
    const step = createDeleteSocialStep({ enabled: () => true,
      postFriends: async () => res, postForum: async () => receipt('forum') });
    assert.equal((await step('alice', context)).ok, false);
  }
});

test('a failed friends receipt stops before forum, then the same operation can finish', async () => {
  const { createDeleteSocialStep } = require('./account-social-purge.cjs');
  let state = 'friends', forums = 0;
  const step = createDeleteSocialStep({
    enabled: () => true,
    postFriends: async () => {
      if (state === 'friends') throw new Error('internal detail');
      return receipt('friends');
    },
    postForum: async () => { forums++; return state === 'forum' ? { ok: false, code: 'DB_NOT_READY' } : receipt('forum'); },
  });
  const failed = await step('alice', context);
  assert.equal(failed.ok, false);
  assert.doesNotMatch(JSON.stringify(failed), /internal detail/);
  assert.equal(forums, 0);
  state = 'forum';
  assert.equal((await step('alice', context)).ok, false);
  state = 'ready';
  assert.equal((await step('alice', context)).ok, true);
});

test('real loopback transport enforces status and scoped approvals, then rejects a retired registration', async t => {
  const { receive } = require('./account-delete-gate.cjs');
  const { postPurge } = require('./account-social-purge.cjs');
  let current = context.subject, code = 200, calls = 0;
  const server = http.createServer(async (req, res) => {
    const result = await receive(req, { keys, service: 'forum',
      readBody: async request => { let raw = ''; for await (const part of request) raw += part; return JSON.parse(raw); },
      approved: () => true,
      verifyOperation: () => ({ ...body, subject: current, ok: true, fenced: true }),
      purge: async name => { calls++; assert.equal(name, 'alice'); return { ok: true }; },
    });
    res.writeHead(code === 200 ? result.status : code);
    res.end(JSON.stringify(result.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const send = () => postPurge('http://127.0.0.1:' + server.address().port, '/purge', body, keys);
  assert.deepEqual(await send(), receipt('forum'));
  code = 503;
  assert.equal((await send()).ok, false);
  current = 'registered-2'; code = 200;
  assert.equal((await send()).ok, false);
  assert.equal(calls, 2);
});

test('overlapping receipts for the same account serialize across awaits and release after failure', async () => {
  const { receive } = require('./account-delete-gate.cjs');
  let unblock, entered;
  const waiting = new Promise(resolve => { unblock = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  let calls = 0;
  const options = { keys, service: 'friends', readBody: () => body, approved: () => true,
    verifyOperation: () => ({ ...body, ok: true, fenced: true }),
    purge: async () => { calls++; entered(); await waiting; return { ok: false, code: 'CHAT_PURGE' }; },
  };
  const first = receive({ headers }, options);
  await started;
  const second = receive({ headers }, options);
  await new Promise(resolve => setImmediate(resolve));
  const overlappingCalls = calls;
  unblock();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(overlappingCalls, 1);
  assert.equal(secondResult.body.code, 'PURGE_BUSY');
  assert.equal(firstResult.body.ok, false);
  options.purge = async () => { calls++; return { ok: true }; };
  assert.equal((await receive({ headers }, options)).body.ok, true);
  assert.equal(calls, 2);
});
