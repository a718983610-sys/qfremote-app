'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const core = require('./account-selfservice-core');
const at = Date.parse('2026-03-01T09:30:00Z'); // crosses US daylight saving time
const duration = 15 * 24 * 60 * 60 * 1000;
const input = { username: 'alice', confirmText: '注销', password: 'local',
  executeAfter: at - 1, clientNow: at - duration };
const auth = { verifyPassword: () => true };
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-clock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const steps = Object.fromEntries(core.DELETION_CHECKLIST.filter(s => s.kind === 'purge').map(s => [s.id, () => ({ ok: true })]));

test('the 15-day period starts on confirmation, unaffected by client time and verification latency', async () => {
  let clock = at - 2000;
  const svc = core.createAccountSelfService({ now: () => clock });
  const out = await svc.requestDeletion(input, { verifyPassword: () => { clock = at; return true; } });
  assert.equal(out.executeAfter, at + duration);
  clock = at + duration - 1000;
  assert.deepEqual(await svc.executeDue({ steps }), []);
  assert.equal((await svc.cancelDeletion(input, auth)).ok, true);
});

test('restarts across Shanghai, New York DST and UTC preserve one exact deadline', async t => {
  const dataDir = folder(t);
  const child = `
    const {createAccountSelfService, DELETION_CHECKLIST} = require(process.argv[1]);
    const svc = createAccountSelfService({dataDir:process.argv[2],now:()=>Number(process.argv[3])});
    const steps = Object.fromEntries(DELETION_CHECKLIST.filter(s=>s.kind==='purge').map(s=>[s.id,()=>({ok:true})]));
    (async()=>{
      let result;
      if(process.argv[4]==='request') result=await svc.requestDeletion({username:'alice',confirmText:'注销',password:'fixture'},{verifyPassword:()=>true});
      else result=await svc.executeDue({steps});
      console.log(JSON.stringify({result,status:svc.deletionStatus('alice')}));
    })();`;
  const run = (tz, clock, action) => JSON.parse(execFileSync(process.execPath, ['-e', child,
    require.resolve('./account-selfservice-core'), dataDir, String(clock), action],
    { env: { ...process.env, TZ: tz }, encoding: 'utf8' }));
  assert.equal(run('Asia/Shanghai', at, 'request').result.executeAfter, at + duration);
  assert.equal(run('America/New_York', at + duration - 1000, 'sweep').result.length, 0);
  assert.equal(run('Pacific/Kiritimati', at + duration - 1, 'sweep').status.pending, true);
  assert.equal(run('UTC', at + duration, 'sweep').status.status, 'executed');
  assert.equal(run('Asia/Shanghai', at + duration + 1, 'sweep').result.length, 0);
});

test('at exactly 15 days cancellation loses, including a password check straddling the deadline', async () => {
  let now = at;
  const svc = core.createAccountSelfService({ now: () => now });
  await svc.requestDeletion(input, auth);
  now = at + duration - 1;
  assert.equal((await svc.cancelDeletion(input, { verifyPassword: () => { now++; return true; } })).code, 'COOLING_EXPIRED');
  assert.equal((await svc.cancelDeletion(input, auth)).code, 'COOLING_EXPIRED');
  assert.equal((await svc.executeDue({ steps }))[0].ok, true);
});

for (const change of [3600000, -3600000]) {
  test('wall adjustment ' + change + ' ms cannot move the boundary, even on process restart', async t => {
    const dataDir = folder(t);
    let wall = at, elapsed = 4000;
    const boot = () => core.createAccountSelfService({ dataDir, now: () => wall,
      monotonicNow: () => elapsed, bootId: 'same-test-boot' });
    const svc = boot();
    assert.equal((await svc.requestDeletion(input, auth)).ok, true);
    elapsed += duration - 1000;
    wall += duration - 1000 + change;
    assert.equal((await svc.executeDue({ steps })).length, 0);
    const restarted = boot();
    assert.equal((await restarted.executeDue({ steps })).length, 0);
    elapsed += 1000;
    wall += 1000;
    assert.equal((await restarted.cancelDeletion(input, auth)).ok, false);
    assert.equal((await restarted.executeDue({ steps }))[0].ok, true);
  });
}

test('an invalid clock never creates or cancels a request and cannot start a sweep', async () => {
  for (const invalid of [NaN, Infinity, -1, null]) {
    let now = invalid;
    const svc = core.createAccountSelfService({ now: () => now });
    assert.equal((await svc.requestDeletion(input, auth)).ok, false);
    now = at;
    assert.equal((await svc.requestDeletion(input, auth)).ok, true);
    now = invalid;
    assert.equal((await svc.cancelDeletion(input, auth)).ok, false);
    assert.equal((await svc.executeDue({ steps })).some(r => r.ok), false);
    assert.equal(svc.deletionStatus('alice').pending, true);
  }
});

test('a damaged clock anchor does not affect password changes or make deletion due', async t => {
  const dataDir = folder(t);
  const cfg = { dataDir, now: () => at, monotonicNow: () => 1000, bootId: 'test-boot' };
  const svc = core.createAccountSelfService(cfg);
  await svc.requestDeletion(input, auth);
  fs.writeFileSync(path.join(dataDir, 'account-deletion-clock.test-boot.json'), '{bad');
  const next = core.createAccountSelfService({ ...cfg, now: () => at + duration });
  assert.equal((await next.executeDue({ steps })).some(r => r.ok), false);
  assert.equal((await next.changePassword({ username: 'alice', currentPassword: 'before1234',
    newPassword: 'after1234', newPassword2: 'after1234' }, { ...auth,
    hashPassword: async () => ({ salt: 's', hash: 'h' }), setPasswordHash: () => ({ ok: true }) })).ok, true);
});
