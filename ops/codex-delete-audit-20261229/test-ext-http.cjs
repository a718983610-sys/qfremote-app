'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-ext-http-'));
  const child = fork(path.join(__dirname, 'ext-fixture.cjs'), [dir], { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let log = '';
  child.stderr.on('data', part => { log += part; });
  const done = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null) child.kill('SIGKILL'); await done; fs.rmSync(dir, { recursive: true, force: true }); });
  const [{ port }] = await Promise.race([once(child, 'message'), done.then(() => { throw new Error(log); })]);
  async function request(route, body, user = 'alice', internal = false) {
    const res = await fetch('http://127.0.0.1:' + port + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json',
        ...(user ? { cookie: 'qfr_ext=test-cookie-' + user } : {}),
        ...(internal ? { 'x-qf-internal-secret': 'test-internal-secret' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  }
  return { request, file: path.join(dir, 'ext/account-selfservice.json') };
}

test('real ext HTTP status reads and background login-check probes leave cooling state unchanged', async t => {
  const { request, file } = await fixture(t), before = fs.readFileSync(file, 'utf8');
  for (let i = 0; i < 3; i++) {
    const probe = await request('/internal/license/login-check', {
      username: 'alice', channel: 'web', identityConfirmed: true, kind: 'interactive',
      delegated: false, eventId: 'caller-invented',
    }, null, true);
    assert.equal(probe.status, 200);
    assert.equal(probe.body.deletionPending, true);
    const status = await request('/license/api/account/deletion-status');
    assert.equal(status.status, 200);
    assert.equal(status.body.pending, true);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('real ext HTTP ignores caller login claims and administrator attempts to select another account', async t => {
  const { request, file } = await fixture(t), before = fs.readFileSync(file, 'utf8');
  const bob = await request('/license/api/account/delete-cancel', {
    username: 'alice', password: 'invented', loginReceipt: { identityConfirmed: true, kind: 'interactive' },
  }, 'bob');
  assert.equal(bob.body.code, 'NOT_PENDING');
  const alice = await request('/license/api/account/delete-cancel', {
    username: 'alice', password: '', loginReceipt: { identityConfirmed: true, kind: 'interactive' },
  });
  assert.equal(alice.body.ok, false);
  assert.equal(alice.body.code, 'VERIFY_FAILED');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('real ext HTTP distinguishes an unauthenticated read from damaged deletion storage', async t => {
  const { request, file } = await fixture(t);
  assert.equal((await request('/license/api/account/deletion-status', null, null)).status, 401);
  fs.writeFileSync(file, '{damaged');
  const response = await request('/license/api/account/deletion-status');
  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'DELETION_STATUS_UNAVAILABLE');
  assert.equal(fs.readFileSync(file, 'utf8'), '{damaged');
});
