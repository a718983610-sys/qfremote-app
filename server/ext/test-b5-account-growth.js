'use strict';
// Synthetic accounts only. Exercise the product services, page script and real
// route branch; no listener, operator credentials, payment or live data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { createAccountSelfService } = require('./account-selfservice-core');
const { accountSecurityPageHtml } = require('./account-selfservice-page');
const { createLicenseCore } = require('./license-core');
const { createGrowthLedger } = require('./growth-ledger');
const t0 = Date.parse('2027-03-04T00:00:00+08:00');
const input = { username: 'fixture', confirmText: '注销' };
const verified = { verifyPassword: async () => true };
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-b5-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(t) {
  const dir = temp(t);
  const license = () => createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true, clock: () => t0 });
  const lic = license();
  const events = [];
  const ledger = (core = lic) => createGrowthLedger({ dataDir: dir, lic: core, launched: true,
    enqueueReview: (type, id) => events.push(id) });
  return { dir, license, lic, ledger, growth: ledger(), events };
}
function failRename(t, dest, at = 1) {
  const rename = fs.renameSync;
  let n = 0;
  return t.mock.method(fs, 'renameSync', (a, b) => {
    if (b === dest && ++n === at) throw new Error('isolated-rename-failed');
    return rename(a, b);
  });
}
function eligible(f, who = 'fixture') {
  // Preserve a legitimate 80th-place row via the existing relation path.
  f.lic.registerSuccess(who, '', '', t0);
  f.lic.registerSuccess('peer', '', '', t0);
  const { code } = f.growth.ensureInviteCode(who, t0);
  f.growth._store().counters[who] = { normal: 79, founder: 79 };
  assert.equal(f.growth.bindInvite({ invitee: 'peer', code }, t0).ok, true);
}
async function statusPage(service) {
  const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const branch = server.match(/if \(req.method === 'GET' && p === '\/license\/api\/account\/deletion-status'\) \{[\s\S]*?\n        \}/);
  assert.ok(branch);
  const url = '/license/api/account/deletion-status';
  const invoke = new Function('req','res','p','accountSelfService','me','sendJson',branch[0]);
  const result = invoke({method:'GET'}, {}, url, service, input.username, (_, status, data) => ({status, data}));
  const fields = new Map();
  const el = id => { if (!fields.has(id)) fields.set(id, { hidden: true }); return fields.get(id); };
  vm.runInNewContext(accountSecurityPageHtml().match(/<script>([\s\S]+?)<\/script>/)[1], {
    document: { getElementById: el },
    async fetch(path) {
      assert.equal(path, url);
      return { status: result.status, ok: result.status === 200, json: async () => result.data };
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  return { ...result, el };
}
test('invalid deletion rows, truncated data and interrupted first writes never become an empty status or run disposal', async t => {
  for (const sample of ['{', '{"deletions":[]}', '{"deletions":{"fixture":{"status":"pending"}}}', 'tmp']) {
    const dir = temp(t), file = path.join(dir, 'account-selfservice.json' + (sample === 'tmp' ? '.tmp' : ''));
    fs.writeFileSync(file, sample);
    const svc = createAccountSelfService({ dataDir: dir });
    const response = await statusPage(svc);
    assert.equal(response.status, 503);
    assert.equal(response.data.ok, false);
    assert.equal(response.el('del-retry').hidden, false);
    assert.equal(response.el('del-form').hidden, true);
    assert.equal(response.el('del-cancel').hidden, true);
    assert.match(response.el('del-state').textContent, /无法确认/);
    assert.equal(svc.deletionGate('fixture').deletionPending, null);
    assert.equal((await svc.cancelDeletion(input, verified)).code, 'IO');
    assert.equal((await svc.requestDeletion(input, verified)).ok, false);
    assert.deepEqual(await svc.executeDue({}), []);
    assert.equal(fs.readFileSync(file, 'utf8'), sample);
  }
});
test('only one pending request survives concurrent verification; expired cancellation cannot succeed', async t => {
  let now = t0;
  const dir = temp(t), svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 100 });
  const a = await Promise.all([svc.requestDeletion(input, verified), svc.requestDeletion(input, verified)]);
  assert.equal(a.filter(r => r.ok === true).length, 1);
  assert.equal(a.filter(r => r.code === 'DELETION_PENDING').length, 1);
  const out = await svc.cancelDeletion(input, { verifyPassword: async () => { now += 100; return true; } });
  assert.equal(out.code, 'COOLING_EXPIRED');
  assert.equal(createAccountSelfService({ dataDir: dir }).deletionStatus('fixture').pending, true);
});
test('a failed re-request does not erase a previously committed cancellation', async t => {
  const dir = temp(t), svc = createAccountSelfService({ dataDir: dir, now: () => t0 });
  await svc.requestDeletion(input, verified);
  await svc.cancelDeletion(input, verified);
  failRename(t, path.join(dir, 'account-selfservice.json'));
  assert.equal((await svc.requestDeletion(input, verified)).code, 'IO');
  assert.equal(svc.deletionStatus('fixture').status, 'cancelled');
  assert.equal(createAccountSelfService({ dataDir: dir }).deletionStatus('fixture').status, 'cancelled');
});
test('a normal reward key, grant stamp and grant ID have a single commit; retry after failure grants once', t => {
  const f = fixture(t);
  f.lic.registerSuccess('fixture', '', '', t0);
  const target = path.join(f.dir, 'state.json');
  const fail = failRename(t, target);
  const grant = lic => lic.grantNormalDays('fixture', 3, 'invite', t0, { grantId: 'fixture-normal' });
  assert.throws(() => grant(f.lic), /isolated-rename-failed/);
  assert.equal(f.lic.accountKeys('fixture').filter(k => k.plan === 'reward3').length, 0);
  assert.equal(f.license().accountKeys('fixture').filter(k => k.plan === 'reward3').length, 0);
  fail.mock.restore();
  const rename = t.mock.method(fs, 'renameSync');
  const r = grant(f.lic);
  assert.equal(rename.mock.calls.filter(c => c.arguments[1] === target).length, 1);
  const reload = f.license();
  assert.equal(grant(reload).duplicated, true);
  assert.equal(reload.accountKeys('fixture').filter(k => k.plan === 'reward3').length, 1);
  assert.equal(reload.state().keys[r.keyId].grantStamps['fixture-normal'], 3);
  assert.equal(reload.state().accounts.fixture.normalGrants.length, 1);
});
test('a failed stacked reward cannot leak into memory or become a false duplicate', t => {
  const f = fixture(t);
  f.lic.grantNormalDays('fixture', 3, 'invite', t0, { grantId: 'initial' });
  failRename(t, path.join(f.dir, 'state.json'));
  const grant = () => f.lic.grantNormalDays('fixture', 3, 'invite', t0, { grantId: 'second' });
  assert.throws(grant, /isolated-rename-failed/);
  assert.equal(f.lic.accountKeys('fixture')[0].extraDays, 0);
  assert.equal(grant().duplicated, false);
  assert.equal(f.license().accountKeys('fixture')[0].extraDays, 3);
});
test('80th eligibility is durable with the ranking before any reward; committed receipts reconcile on retry', t => {
  const f = fixture(t);
  eligible(f);
  failRename(t, path.join(f.dir, 'growth.json'), 2);
  assert.throws(() => f.growth.confirmEffective('peer', 'fixture', t0), /isolated-rename-failed/);
  const loaded = f.ledger(f.license());
  for (const ledger of [f.growth, loaded]) {
    assert.equal(ledger.viewOf('fixture', t0).eligibility.status, 'eligible');
    assert.equal(ledger.viewOf('peer', t0).myRelation.rewards[0].status, 'pending');
  }
  assert.equal(loaded.settlePendingRewards(t0).pending, 0);
  assert.equal(f.license().state().accounts.peer.normalGrants.length, 1);
});
test('failed first ranking write exposes no phantom milestone, review, or reward', t => {
  const f = fixture(t);
  eligible(f);
  failRename(t, path.join(f.dir, 'growth.json'));
  assert.throws(() => f.growth.confirmEffective('peer', 'fixture', t0), /isolated-rename-failed/);
  assert.equal(f.growth.viewOf('peer', t0).myRelation.status, 'bound');
  assert.equal(f.growth.viewOf('fixture', t0).eligibility, null);
  assert.equal(f.events.length, 0);
  assert.equal(f.lic.accountKeys('peer').length, 1);
  assert.equal(f.growth.confirmEffective('peer', 'fixture', t0).relation.nFounder, 80);
});
test('an unrelated existing permanent Pro cannot satisfy the invitation receipt or start its final review', t => {
  const f = fixture(t);
  eligible(f); f.growth.confirmEffective('peer', 'fixture', t0);
  f.lic.grantPermanentPro('fixture', 'admin', t0, { grantId: 'independent' });
  const r = f.growth.claimPermanentPro('fixture', t0 + 1);
  assert.equal(r.ok, false);
  assert.equal(f.growth.viewOf('fixture', t0).eligibility.status, 'eligible');
  assert.equal(f.license().state().accounts.fixture.permanentPro.grantId, 'independent');
  assert.equal(f.events.includes('final-review:fixture'), false);
});
test('failed permanent writes preserve the manual claim; failed growth commit can reconcile the exact grant only', t => {
  const f = fixture(t);
  eligible(f); f.growth.confirmEffective('peer', 'fixture', t0);
  failRename(t, path.join(f.dir, 'state.json'));
  const claim = () => f.growth.claimPermanentPro('fixture', t0 + 1);
  assert.equal(claim().ok, false);
  assert.equal(f.lic.proState('fixture', t0).permanent, false);
  failRename(t, path.join(f.dir, 'growth.json'));
  assert.equal(claim().ok, false);
  assert.equal(f.growth.viewOf('fixture', t0).eligibility.status, 'eligible');
  assert.equal(f.events.includes('final-review:fixture'), false);
  assert.equal(claim().ok, true);
  assert.equal(claim().duplicated, true);
  assert.equal(f.events.filter(s => s === 'final-review:fixture').length, 1);
  const loaded = f.license();
  assert.equal(loaded.state().accounts.fixture.permanentPro.grantId, 'growth:permanent:fixture');
  assert.equal(f.ledger(loaded).viewOf('fixture', t0).eligibility.finalReview, 'pending');
});
test('incomplete disposal adapters do not start a partial deletion and non-boolean success is not a receipt', async t => {
  const dir = temp(t);
  let now = t0, calls = 0;
  const svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 100 });
  await svc.requestDeletion(input, verified);
  now += 101;
  const steps = {};
  const { DELETION_CHECKLIST } = require('./account-selfservice-core');
  for (const step of DELETION_CHECKLIST.filter(c => c.kind === 'purge')) {
    steps[step.id] = async () => { calls++; return { ok: true }; };
  }
  delete steps['delete-social'];
  const [partial] = await svc.executeDue({ steps });
  assert.equal(partial.ok, false);
  assert.equal(calls, 0);
  assert.equal(partial.steps.filter(s => s.result === 'NOT_RUN').length, Object.keys(steps).length + 1);
  steps['delete-social'] = async () => { calls++; return { ok: 'false' }; };
  const [unproven] = await svc.executeDue({ steps });
  assert.equal(unproven.ok, false);
  assert.equal(unproven.steps.find(s => s.id === 'delete-account').result, 'NOT_RUN');
  assert.equal(svc.deletionStatus('fixture').pending, true);
});
test('concurrent sweeps cannot run twice and a failed status write never reports completed', async t => {
  const dir = temp(t), audit = [];
  let now = t0, count = 0;
  const svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 100, audit: r => audit.push(r) });
  await svc.requestDeletion(input, verified);
  now += 101;
  const steps = {};
  for (const step of require('./account-selfservice-core').DELETION_CHECKLIST.filter(c => c.kind === 'purge')) {
    steps[step.id] = async () => { count++; return { ok: true }; };
  }
  failRename(t, path.join(dir, 'account-selfservice.json'));
  const first = svc.executeDue({ steps });
  assert.deepEqual(await svc.executeDue({ steps }), []);
  const [failed] = await first;
  assert.equal(count, Object.keys(steps).length);
  assert.equal(failed.ok, false);
  assert.equal(audit.at(-1).ok, false);
  assert.equal((await statusPage(svc)).status, 503);
  assert.deepEqual(await svc.executeDue({ steps }), []);
});
test('a matching manual claim persisted just before the deadline can be reconciled after the deadline without granting again', t => {
  const f = fixture(t);
  eligible(f);
  f.growth.confirmEffective('peer', 'fixture', t0);
  const deadline = f.growth.viewOf('fixture', t0).eligibility.deadlineMs;
  failRename(t, path.join(f.dir, 'growth.json'));
  assert.equal(f.growth.claimPermanentPro('fixture', deadline).ok, false);
  const lic = f.license();
  const grant = t.mock.method(lic, 'grantPermanentPro');
  const g = f.ledger(lic);
  assert.equal(g.claimPermanentPro('fixture', deadline + 1).ok, true);
  assert.equal(g.viewOf('fixture', deadline + 1).eligibility.claimedAt, deadline);
  assert.equal(grant.mock.calls.length, 0);
  assert.equal(f.events.filter(s => s === 'final-review:fixture').length, 1);
});
