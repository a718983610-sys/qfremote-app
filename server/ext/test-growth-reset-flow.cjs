'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { fork } = require('node:child_process'), { once } = require('node:events');
const token = 'c'.repeat(48), password = 'NewPassword123';
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-reset-flow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function initial(file) {
  const now = Date.now();
  fs.writeFileSync(file, JSON.stringify({ appeals: [{ id: 'reset-test', key: 'alice123', username: 'alice123',
    status: 'approved', token, tokenPurpose: 'password-reset', tokenIssuedAt: now - 1000,
    tokenExpiresAt: now + 60000 }] }));
}
function open(file, overrides = {}) {
  let applied = 0, revoked = 0, cleared = 0, clock = Date.now();
  const source = fs.readFileSync(require.resolve('../loginshim/server'), 'utf8');
  const select = vm.runInNewContext('(' + source.match(/function findByToken\(data, token\) \{[\s\S]*?\n\}/)[0] + ')', {
    Date: class extends Date { static now() { return clock; } },
  });
  const ports = { file, select, now: () => clock,
    hashPassword: async () => ({ salt: 'test-salt', hash: 'test-hash' }),
    applyPassword: async request => { applied++; assert.equal(request.username, 'alice123'); return { ok: true }; },
    revokeSessions: async user => { revoked++; assert.equal(user, 'alice123'); return { ok: true, allRevoked: true }; },
    clearFreeze: async key => { cleared++; assert.equal(key, 'alice123'); return { ok: true }; }, ...overrides };
  let flow;
  try { flow = require('../loginshim/password-reset-flow.cjs').createPasswordResetFlow(ports); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    // Exercise the old real handler. Hashing and the privileged transport are
    // replaced, never the original token/state transition implementation.
    flow = { run: input => new Promise(resolve => {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      data.appeals = data.appeals.filter(r => r && typeof r === 'object');
      const handleSource = source.match(/function handleResetPost\(req, res, p\) \{[\s\S]*?\n\}/)[0];
      const context = {
        fs, path, Date, findByToken: select, loadAppeals: () => data,
        saveAppeals: next => { fs.writeFileSync(file + '.legacy-tmp', JSON.stringify(next)); fs.renameSync(file + '.legacy-tmp', file); },
        freezeState: { accounts: { alice123: { frozen: true, fails: 5 } } }, saveFreeze: () => true,
        SPOOL_DIR: path.dirname(file), SETPASS_CMD: 'unused-test-transport', console,
        passmod: { hash: (pw, cb) => ports.hashPassword(pw).then(r => cb(null, r.salt, r.hash)).catch(cb) },
        execFile: (cmd, args, opts, cb) => ports.applyPassword({ username: data.appeals[0].username })
          .then(r => cb(r?.ok ? null : new Error('unknown result'))).catch(cb),
        resetFormPage: () => 'not completed', pageShell: (title, content) => content,
        sendHtml: (res, status, html) => resolve({ ok: html.includes('密码已修改'), status, html }),
      };
      const handle = vm.runInNewContext('(' + handleSource + ')', context);
      handle({}, {}, new URLSearchParams({ t: input.token, password: input.password, password2: input.password2 || input.password, username: 'bob12345' }));
    }) };
  }
  return { run: (more = {}) => flow.run({ token, password, password2: password, ...more }),
    ports, calls: () => [applied, revoked, cleared], time: n => { clock = n; } };
}
if (process.send) {
  // An unresolved Promise does not keep Node alive. Keep the worker present
  // until the parent really kills it at the persisted checkpoint.
  const hold = setInterval(() => {}, 1000);
  const [file, mode] = process.argv.slice(2);
  const trace = file + '.trace';
  const flow = open(file, {
    applyPassword: async () => {
      fs.appendFileSync(trace, 'apply\n');
      if (mode === 'executing') {
        process.send('paused'); await new Promise(() => {});
      }
      return { ok: true };
    },
    revokeSessions: async () => { process.send('paused'); await new Promise(() => {}); },
  });
  flow.run().then(() => { clearInterval(hold); process.disconnect(); }).catch(e => { console.error(e); process.exit(1); });
} else {
  test('successful reset consumes the token only after confirmed cleanup and never follows a caller account field', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    const f = open(file);
    assert.equal((await f.run({ username: 'bob12345' })).ok, true);
    assert.deepEqual(f.calls(), [1, 1, 1]);
    assert.equal(JSON.parse(fs.readFileSync(file)).appeals[0].status, 'done');
    assert.equal(JSON.parse(fs.readFileSync(file)).appeals[0].token, undefined);
    assert.equal((await f.run()).ok, false);
    assert.deepEqual(f.calls(), [1, 1, 1]);
  });
  test('two concurrent reset requests execute the password effect once', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    let applies = 0, unblock;
    const wait = new Promise(resolve => { unblock = resolve; });
    const f = open(file, { applyPassword: async () => { applies++; await wait; return { ok: true }; } });
    const first = f.run(), second = f.run();
    await new Promise(resolve => setImmediate(resolve));
    const overlap = applies; unblock();
    const results = await Promise.all([first, second]);
    assert.equal(overlap, 1);
    assert.equal(results.filter(r => r.ok).length, 1);
    assert.equal(applies, 1);
  });
  test('different outstanding reset tokens for one account cannot run password commands in parallel', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    const data = JSON.parse(fs.readFileSync(file));
    data.appeals.push({ ...data.appeals[0], id: 'second-reset', token: 'd'.repeat(48) });
    fs.writeFileSync(file, JSON.stringify(data));
    let applies = 0, unblock;
    const wait = new Promise(resolve => { unblock = resolve; });
    const f = open(file, { applyPassword: async () => { applies++; await wait; return { ok: true }; } });
    const first = f.run(), second = f.run({ token: 'd'.repeat(48) });
    await new Promise(resolve => setImmediate(resolve));
    const overlap = applies; unblock();
    const results = await Promise.all([first, second]);
    assert.equal(overlap, 1);
    assert.equal(results.filter(r => r.ok).length, 1);
  });
  test('a concurrent unrelated appeal write survives reset checkpoints', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    let unblock;
    const wait = new Promise(resolve => { unblock = resolve; });
    const f = open(file, { applyPassword: async () => { await wait; return { ok: true }; } });
    const pending = f.run();
    await new Promise(resolve => setImmediate(resolve));
    let writer;
    try { writer = require('../loginshim/appeal-store.cjs').createAppealStore(file); }
    catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
      writer = { read: () => JSON.parse(fs.readFileSync(file)), save: data => fs.writeFileSync(file, JSON.stringify(data)) };
    }
    const next = writer.read();
    next.appeals.push({ id: 'unrelated-appeal', key: 'bob12345', username: 'bob12345', status: 'pending' });
    writer.save(next);
    unblock(); await pending;
    assert.ok(JSON.parse(fs.readFileSync(file)).appeals.some(r => r.id === 'unrelated-appeal'));
  });
  test('unconfirmed privileged command result holds the credential and does not claim the password was unchanged', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    let calls = 0;
    const f = open(file, { applyPassword: async () => { calls++; throw new Error('command timed out after possible write'); } });
    const first = await f.run(), retry = await f.run();
    assert.equal(first.pending, true);
    assert.equal(retry.code, 'RESET_RESULT_UNCONFIRMED');
    assert.equal(calls, 1);
  });
  test('session or freeze failure retries only cleanup after the password checkpoint', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    let sessions = false, freeze = false;
    const f = open(file, { revokeSessions: async () => ({ ok: sessions, allRevoked: sessions }),
      clearFreeze: async () => ({ ok: freeze }) });
    assert.equal((await f.run()).code, 'RESET_SESSIONS_PENDING');
    sessions = true;
    assert.equal((await f.run()).code, 'RESET_FREEZE_PENDING');
    freeze = true;
    assert.equal((await f.run({ password: 'OtherPassword999', password2: 'OtherPassword999' })).ok, true);
    assert.equal(f.calls()[0], 1);
  });
  test('expiry is rechecked after slow hashing and before any password write', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    const expiry = JSON.parse(fs.readFileSync(file)).appeals[0].tokenExpiresAt;
    const f = open(file);
    f.ports.hashPassword = async () => { f.time(expiry); return { salt: 'salt', hash: 'hash' }; };
    assert.equal((await f.run()).ok, false);
    assert.equal(f.calls()[0], 0);
  });
  test('corrupt appeal rows are preserved instead of filtered away during reset', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    const data = JSON.parse(fs.readFileSync(file)); data.appeals.push(null);
    const original = JSON.stringify(data); fs.writeFileSync(file, original);
    const f = open(file);
    assert.equal((await f.run()).ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    assert.deepEqual(f.calls(), [0, 0, 0]);
  });
  test('a failed applied-checkpoint write remains uncertain and cannot repeat the effect', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    let fail = false, calls = 0;
    const rename = fs.renameSync;
    const mocked = t.mock.method(fs, 'renameSync', (a, b) => {
      if (fail && b === file) throw new Error('disk full after password effect');
      return rename(a, b);
    });
    const f = open(file, { applyPassword: async () => { calls++; fail = true; return { ok: true }; } });
    assert.equal((await f.run()).ok, false);
    fail = false;
    mocked.mock.restore();
    assert.equal((await f.run()).ok, false);
    assert.equal(calls, 1);
  });
  test('edited valid JSON cannot promote an unconfirmed effect to an applied password', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    const f = open(file, { applyPassword: async () => { throw new Error('unknown'); } });
    await f.run();
    const data = JSON.parse(fs.readFileSync(file));
    data.appeals[0].reset = { ...(data.appeals[0].reset || {}), phase: 'applied' };
    const edited = JSON.stringify(data); fs.writeFileSync(file, edited);
    assert.equal((await f.run()).ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
    assert.deepEqual(f.calls().slice(1), [0, 0]);
  });
  test('only a trusted receipt for the exact account and operation can reconcile an unconfirmed command', async t => {
    const file = path.join(folder(t), 'appeals.json'); initial(file);
    let calls = 0, proof = {};
    const f = open(file, { applyPassword: async () => { calls++; throw new Error('unknown'); },
      reconcilePassword: async (user, context) => ({ ...proof, operationId: proof.operationId || context.operationId }) });
    await f.run();
    for (const bad of [{ ok: true }, { ok: true, applied: true, username: 'bob12345' },
      { ok: true, applied: true, username: 'alice123', operationId: 'old-operation' }]) {
      proof = bad;
      assert.equal((await f.run()).ok, false);
      assert.equal(calls, 1);
    }
    proof = { ok: true, applied: true, username: 'alice123' };
    assert.equal((await f.run()).ok, true);
    assert.equal(calls, 1);
  });
  for (const mode of ['executing', 'applied']) {
    test('real SIGKILL at ' + mode + ' releases the lock without replaying a password write', async t => {
      const file = path.join(folder(t), 'appeals.json'); initial(file);
      const child = fork(__filename, [file, mode], { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      t.after(() => child.kill('SIGKILL'));
      const done = once(child, 'exit');
      await Promise.race([once(child, 'message'), done.then(() => { throw new Error('no crash checkpoint'); })]);
      child.kill('SIGKILL');
      assert.equal((await done)[1], 'SIGKILL');
      const f = open(file, { applyPassword: async () => { fs.appendFileSync(file + '.trace', 'apply\n'); return { ok: true }; } });
      const retry = await f.run();
      assert.equal(retry.ok, mode === 'applied');
      assert.equal(fs.readFileSync(file + '.trace', 'utf8').trim().split('\n').length, 1);
    });
  }
}
