'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { createAccountSelfService: create, DELETION_CHECKLIST, COOLING_MS_DEFAULT: days } = require('./account-selfservice-core');

const start = Date.parse('2026-11-25T12:00:00Z');
const due = start + days;
const ids = DELETION_CHECKLIST.filter(s => s.kind === 'purge').map(s => s.id);
const actions = call => Object.fromEntries(ids.map(id => [id, (user, ctx) => call(id, user, ctx)]));
const auth = { verifyPassword: async () => true };
const input = username => ({ username, password: 'synthetic', confirmText: '注销' });
const ledger = dir => path.join(dir, 'account-selfservice.json');

async function setup(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-journal-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const svc = (at = due, more = {}) => create({ dataDir, now: () => at, ...options, ...more });
  assert.equal((await svc(start).requestDeletion(input('alice'), auth)).ok, true);
  return { dataDir, svc };
}

async function worker(dir, pauseAt) {
  const child = fork(__filename, [dir, pauseAt], { execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const done = once(child, 'exit');
  const [msg] = await Promise.race([once(child, 'message'), done.then(() => { throw new Error('no IPC receipt'); })]);
  return { child, msg, done };
}

async function childMain() {
  const [, , dataDir, pauseAt] = process.argv;
  const events = path.join(dataDir, 'calls');
  const steps = actions(async (id, user, ctx) => {
    fs.appendFileSync(events, JSON.stringify({ id, key: ctx?.idempotencyKey }) + '\n');
    if (id === pauseAt) {
      process.send('paused');
      await once(process, 'message');
    }
    return { ok: true };
  });
  const out = await create({ dataDir, now: () => due }).executeDue({ steps });
  process.send({ results: out.length }, () => process.disconnect());
}

if (process.send && process.argv.length === 4) {
  childMain().catch(e => { console.error(e); process.exit(1); });
} else {
  test('two live deletion processes cannot both run a step', async t => {
    const { dataDir, svc } = await setup(t);
    const first = await worker(dataDir, 'revoke-sessions');
    t.after(() => first.child.kill());
    assert.equal(first.msg, 'paused');
    const second = await worker(dataDir, '-');
    await second.done;
    first.child.send('resume');
    await first.done;
    const events = fs.readFileSync(path.join(dataDir, 'calls'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    assert.deepEqual(events.map(e => e.id), ids);
    assert.equal(svc().deletionStatus('alice').status, 'executed');
  });

  test('SIGKILL after applying entitlements resumes by durable receipt, never by replay', async t => {
    const { dataDir, svc } = await setup(t);
    const first = await worker(dataDir, 'void-entitlements');
    t.after(() => first.child.kill());
    assert.equal(first.msg, 'paused');
    first.child.kill('SIGKILL');
    assert.equal((await first.done)[1], 'SIGKILL');
    const events = fs.readFileSync(path.join(dataDir, 'calls'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    const after = [];
    const steps = actions(id => { after.push(id); return { ok: true }; });
    const unknown = (await svc().executeDue({ steps }))[0];
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'RECEIPT_REQUIRED');
    assert.equal(svc().deletionStatus('alice').phase, 'uncertain');
    assert.deepEqual(after, []);
    steps['void-entitlements'].reconcile = async () => ({ applied: true, idempotencyKey: 'unrelated' });
    assert.equal((await svc().executeDue({ steps }))[0].ok, false);
    steps['void-entitlements'].reconcile = async (user, ctx) => {
      assert.equal(user, 'alice');
      assert.ok(ctx.idempotencyKey);
      const applied = events.some(e => e.id === 'void-entitlements' && e.key === ctx.idempotencyKey);
      return { applied, idempotencyKey: ctx.idempotencyKey };
    };
    assert.equal((await svc().executeDue({ steps }))[0].ok, true);
    assert.deepEqual(events.map(e => e.id).concat(after), ids);
    assert.deepEqual(await svc().executeDue({ steps }), []);
  });

  test('a cancelled request cannot be resurrected by another worker with stale state', async t => {
    const { svc } = await setup(t);
    const stale = svc();
    assert.equal((await svc(due - 1).cancelDeletion(input('alice'), auth)).ok, true);
    let calls = 0;
    await stale.executeDue({ steps: actions(() => { calls++; return { ok: true }; }) });
    assert.equal(calls, 0);
    assert.equal(stale.deletionStatus('alice').status, 'cancelled');
  });

  test('an asynchronous cancellation and clock rollback cannot overtake a claimed sweep', async t => {
    const { svc } = await setup(t);
    const stale = svc(due - 1000);
    let allow;
    const pending = stale.cancelDeletion(input('alice'), {
      verifyPassword: () => new Promise(resolve => { allow = resolve; }),
    });
    let resume;
    const pause = new Promise(resolve => { resume = resolve; });
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    const run = svc().executeDue({ steps: actions(async id => {
      if (id === 'revoke-sessions') { ready(); await pause; }
      return { ok: true };
    }) });
    await started;
    allow(true);
    const raced = await pending;
    const rolled = await svc(start).cancelDeletion(input('alice'), auth);
    resume();
    assert.equal((await run)[0].ok, true);
    assert.equal(raced.ok, false);
    assert.equal(rolled.ok, false);
    assert.equal(svc().deletionStatus('alice').status, 'executed');
  });

  test('overlapping requests from separate instances retain both users and reject duplicate', async t => {
    const { svc } = await setup(t);
    const a = svc(start), b = svc(start), c = svc(start);
    const out = await Promise.all([a.requestDeletion(input('bob'), auth), b.requestDeletion(input('carol'), auth),
      c.requestDeletion(input('bob'), auth)]);
    assert.equal(out.filter(r => r.ok).length, 2);
    for (const user of ['alice', 'bob', 'carol']) assert.equal(svc().deletionStatus(user).pending, true);
  });

  test('a failed adapter is retried without repeating completed steps or touching a new subject', async t => {
    let subject = 'generation-1';
    const { svc } = await setup(t, { resolveSubject: () => subject });
    const calls = [];
    let available = false;
    const steps = actions((id, user, ctx) => {
      calls.push(id);
      if (id === 'delete-social' && !available) return { ok: false, noEffect: true, code: 'OFFLINE' };
      return { ok: true };
    });
    assert.equal((await svc().executeDue({ steps }))[0].ok, false);
    const status = svc().deletionStatus('alice');
    assert.equal(status.pending, true);
    assert.equal(status.phase, 'retry');
    assert.equal(status.failedStep, 'delete-social');
    available = true;
    subject = 'generation-2';
    const before = calls.length;
    assert.equal((await svc().executeDue({ steps }))[0].ok, false);
    assert.equal(calls.length, before);
    subject = 'generation-1';
    assert.equal((await svc().executeDue({ steps }))[0].ok, true);
    assert.equal(calls.filter(id => id === 'void-entitlements').length, 1);
    assert.equal(calls.filter(id => id === 'delete-social').length, 2);
    subject = 'generation-2';
    assert.deepEqual(svc().deletionStatus('alice'), { pending: false });
  });

  test('state corruption after startup cannot be replaced from memory', async t => {
    const { dataDir, svc } = await setup(t);
    const booted = svc();
    const f = ledger(dataDir), old = fs.readFileSync(f);
    fs.writeFileSync(f, '{torn');
    let calls = 0;
    const steps = actions(() => { calls++; return { ok: true }; });
    await booted.executeDue({ steps });
    assert.equal(calls, 0);
    assert.equal(booted.deletionStatus('alice').ok, false);
    assert.equal(fs.readFileSync(f, 'utf8'), '{torn');
    fs.writeFileSync(f, old);
    assert.equal((await booted.executeDue({ steps }))[0].ok, true);
  });

  test('no step starts before durable claim, and a failed completion write requires reconciliation', async t => {
    const { dataDir, svc } = await setup(t);
    const f = ledger(dataDir);
    const owner = svc();
    const calls = [];
    let fail = true;
    const steps = actions((id, user, ctx) => {
      calls.push(id);
      if (id === 'delete-account') fail = true;
      return { ok: true };
    });
    const rename = fs.renameSync;
    const fault = t.mock.method(fs, 'renameSync', (a, b) => {
      if (fail && b === f) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return rename(a, b);
    });
    assert.equal((await owner.executeDue({ steps }))[0].ok, false);
    assert.deepEqual(calls, []);
    fail = false;
    assert.equal((await owner.executeDue({ steps }))[0].ok, false);
    assert.equal(svc().deletionStatus('alice').phase, 'uncertain');
    fault.mock.restore();
    steps['delete-account'].reconcile = (u, ctx) => ({ applied: true, idempotencyKey: ctx.idempotencyKey });
    assert.equal((await svc().executeDue({ steps }))[0].ok, true);
    assert.deepEqual(calls, ids);
  });

  test('valid JSON with a modified deadline or progress counter fails closed', async t => {
    const { dataDir, svc } = await setup(t);
    const f = ledger(dataDir);
    const steps = actions(id => id === 'delete-social' ? { ok: false, noEffect: true } : { ok: true });
    const initial = fs.readFileSync(f);
    const shorter = JSON.parse(initial);
    shorter.deletions.alice.executeAfter = start + 1;
    fs.writeFileSync(f, JSON.stringify(shorter));
    assert.equal(svc().deletionStatus('alice').ok, false);
    fs.writeFileSync(f, initial);
    assert.equal((await svc().executeDue({ steps }))[0].ok, false);
    const moved = JSON.parse(fs.readFileSync(f));
    moved.deletions.alice.work.done++;
    fs.writeFileSync(f, JSON.stringify(moved));
    assert.equal(svc().deletionStatus('alice').ok, false);
  });

  test('legacy partially executed accounts require reconciliation even during clock rollback', async t => {
    const { dataDir, svc } = await setup(t);
    const f = ledger(dataDir);
    const record = { requestedAt: start, executeAfter: due, status: 'pending',
      steps: [{ id: 'void-entitlements', result: 'DONE' }, { id: 'delete-profile', result: 'FAILED' }] };
    fs.writeFileSync(f, JSON.stringify({ deletions: { alice: record } }));
    assert.equal((await svc(start).cancelDeletion(input('alice'), auth)).ok, false);
    const out = await svc().executeDue({ steps: actions(() => assert.fail('must not replay')) });
    assert.equal(out[0].code, 'LEGACY_RECEIPT_REQUIRED');
    assert.equal(svc().deletionStatus('alice').phase, 'uncertain');
  });

  test('a missing, disarmed or throwing dependency prevents all side effects', async t => {
    const { svc } = await setup(t);
    for (const readiness of [false, () => false, () => { throw new Error('down'); }, async () => false]) {
      let n = 0;
      const steps = actions(() => { n++; return { ok: true }; });
      steps['delete-account'].available = readiness;
      const r = (await svc().executeDue({ steps }))[0];
      assert.equal(r.ok, false);
      assert.equal(n, 0);
      assert.equal(r.steps.filter(x => x.result === 'DONE').length, 0);
      assert.equal(svc().deletionStatus('alice').pending, true);
    }
  });
}
