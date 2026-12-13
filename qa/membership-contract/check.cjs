'use strict';
// Opt-in, fail-on-drift checks. No issuance, binding, payments, hosts or live ledgers.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
// The optional friends mirror normally looks up a host account. Forbid host file
// reads; the core's documented fail-closed mirror path is expected, not a pass.
assert.ok(process.permission && !process.permission.has('fs.read', '/etc/passwd'),
  'Run in the isolated Node permission scope in README.md');
const source = require.resolve('../../server/ext/license-core.js');
const { createLicenseCore } = require(source);

const D = 86_400_000;
const T = Date.parse('2026-12-13T00:00:00Z');
const U = 'synthetic-member';
const rows = [];
let mirrorSkips = 0;
function check(id, actual, expected) {
  const pass = isDeepStrictEqual(actual, expected);
  rows.push({ id, pass, actual, expected });
  console.log(pass ? 'PASS' : 'FAIL', id, JSON.stringify({ actual, expected }));
}

// Start from an already active ordinary term, not a fictitious two-day SKU:
// d7 with 5 days spent, or d30 with 1 day spent. No usable key strings.
function fixture({ standard, pro, freeze, trial, slots, alreadyExpired }, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-membership-'));
  try {
    let now = T;
    const account = { username: U, createdAt: T - 8 * D };
    if (trial) account.trial = { expiresMs: T + 3 * D };
    if (pro) {
      const at = pro === 'permanent' ? T - 3 * D : T;
      account.proUntil = at + 7 * D;
      account.proActive = true;
      account.proGrants = [{ id: 'term', plan: 'pro7', days: 7, at,
        source: pro === 'permanent' ? 'points' : pro, proUntil: account.proUntil }];
      if (pro === 'permanent') account.permanentPro = {
        status: 'active', source: 'invite', at: T, pausedLimitedProRemainingMs: 4 * D
      };
    }
    const keys = {};
    if (standard) {
      const activatedAt = T - (standard === 'd7' ? 5 : 1) * D;
      keys.std = {
        id: 'std', username: U, plan: standard, source: 'paid', lifecycle: 'activated',
        createdAt: activatedAt, activatedAt, timing: 'active', pausedAccumMs: 0,
        expiresBaseMs: activatedAt + (standard === 'd7' ? 7 : 30) * D,
        slots: slots || { pc: [], mobile: [] }, link: 'normal'
      };
      if (alreadyExpired) {
        now = keys.std.expiresBaseMs;
        keys.std.lifecycle = 'expired';
        keys.std.timing = 'exhausted';
      }
    }
    const bans = freeze ? [{ id: 'freeze', targetType: 'account', target: U,
      code: 'B8', permanent: false, startsAt: T, endsAt: T + D, status: 'active' }] : [];
    const seed = { version: 1, accounts: { [U]: account }, keys, keyStrHashes: {}, bans };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(seed));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
    const load = () => createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), clock: () => now });
    let core = load();
    function recordSkips() {
      const { publishFailures, lastPublishError } = core.mirrorStats();
      if (publishFailures) {
        assert.equal(lastPublishError?.why, 'chown-unavailable-kept-old-mirror');
        mirrorSkips += publishFailures;
      }
    }
    const f = {
      at(offset) {
        assert.ok(T + offset >= now, 'clock must not run backwards');
        now = T + offset;
        return core.buildStatusView(U, now);
      },
      reload() { recordSkips(); core = load(); },
      web() { return core.evaluate(U, now, { channel: 'web' }); },
      standard() { return core.state().keys.std; },
      account() { return core.state().accounts[U]; }
    };
    const result = run(f);
    recordSkips();
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('coreSha256', createHash('sha256').update(fs.readFileSync(source)).digest('hex'));
console.log('node', process.version, 't0', new Date(T).toISOString());
fixture({ standard: 'd7' }, f => {
  const before = f.at(2 * D - 1);
  const edge = f.at(2 * D);
  f.reload();
  check('M01/standard-alone', [before.keyLifecycle, before.keyExpiresMs - T, edge.keyLifecycle,
    f.at(2 * D + 1).keyLifecycle], ['activated', 2 * D, 'expired', 'expired']);
});

fixture({ standard: 'd7', pro: 'paid' }, f => {
  f.at(0);
  const day1 = f.at(D);
  check('M02/pro-is-not-a-standard-pause', {
    timing: f.standard().timing, remainingMs: day1.keyExpiresMs - (T + D)
  }, { timing: 'active', remainingMs: D });
  f.reload();
  const standardEdge = f.at(2 * D);
  const before = f.at(7 * D - 1);
  const edge = f.at(7 * D);
  const after = f.at(7 * D + 1);
  check('M03/pro-seven-day-boundary', [standardEdge, before, edge, after].map(
    v => v.entitlement.proActive), [true, true, false, false]);
  check('M04/standard-not-revived-at-downgrade', {
    atDay2: standardEdge.keyLifecycle, atDay7: edge.keyLifecycle, expiryMsFromT: after.keyExpiresMs - T
  }, { atDay2: 'expired', atDay7: 'expired', expiryMsFromT: 2 * D });
});

// Same ledger, same final instant, only the time of the first read changes.
function expiryAtDay10(readAtEdge) {
  return fixture({ standard: 'd30', pro: 'paid' }, f => {
    f.at(0);
    f.reload();
    if (readAtEdge) f.at(7 * D);
    f.reload();
    return f.at(10 * D).keyExpiresMs - T;
  });
}
const edgeRead = expiryAtDay10(true);
const lateRead = expiryAtDay10(false);
check('M05/observation-invariance', { edgeRead, lateRead }, { edgeRead: 29 * D, lateRead: 29 * D });

for (const pro of [null, 'paid']) {
  fixture({ standard: 'd30', pro, freeze: true }, f => {
    f.at(0);
    const during = f.at(D - 1);
    const thaw = f.at(D);
    const atDowngrade = f.at(7 * D);
    const pausedMs = f.standard().pausedAccumMs;
    check(pro ? 'M07/freeze-overlap-pro' : 'M06/freeze-alone', {
      frozen: during.activeBan?.code, thawed: thaw.activeBan === null,
      pausedMs, expiryMsFromT: atDowngrade.keyExpiresMs - T
    }, { frozen: 'B8', thawed: true, pausedMs: D, expiryMsFromT: 30 * D });
  });
}

fixture({ standard: 'd30', pro: 'permanent' }, f => {
  f.at(0);
  f.reload();
  const view = f.at(8 * D);
  check('M08/permanent-pro-retains-term-snapshot', [
    view.entitlement.permanent, view.entitlement.proActive, view.entitlement.proUntil,
    f.account().permanentPro.pausedLimitedProRemainingMs
  ], [true, true, null, 4 * D]);
  check('M09/permanent-pro-not-a-standard-pause', view.keyExpiresMs - T, 29 * D);
});

const slots = { pc: ['p1', 'p2', 'p3'], mobile: ['m1', 'm2', 'm3'] };
fixture({ standard: 'd30', pro: 'paid', slots }, f => {
  f.at(0);
  const caps = v => [v.entitlement.pcMax, v.entitlement.mobileMax, v.slots.pcMax, v.slots.mobileMax];
  const before = caps(f.at(7 * D - 1));
  const edge = caps(f.at(7 * D));
  f.reload();
  const after = caps(f.at(7 * D + 1));
  check('M10/downgrade-caps', [before, edge, after],
    [[null, null, null, null], [2, 2, 2, 2], [2, 2, 2, 2]]);
  check('M11/no-binding-deletion', f.standard().slots, slots);
});

// With both flags present at T the persisted pause can lose its cause.
// Do not depend on the contested pause duration: both reads at day 8 must agree.
fixture({ standard: 'd30', pro: 'paid', freeze: true }, f => {
  f.at(0);
  f.at(D);
  f.at(7 * D);
  const uninterrupted = f.at(8 * D).keyExpiresMs - T;
  f.reload();
  const afterReload = f.at(8 * D).keyExpiresMs - T;
  check('M12/downgrade-reload-invariance', afterReload, uninterrupted);
});

// Isolate the Pro projection even when the ordinary expiry in M04 is broken.
fixture({ standard: 'd7', pro: 'paid', alreadyExpired: true }, f => {
  const atDay2 = f.at(2 * D);
  check('M13/pro-after-spent-standard', [atDay2.keyLifecycle, atDay2.entitlement.proActive,
    f.at(7 * D - 1).entitlement.proActive, f.at(7 * D).entitlement.proActive],
    ['expired', true, true, false]);
});

// Characterize current negative gates only. No positive Web/host entitlement is derived here.
for (const [id, scenario, expectedPro, code] of [
  ['W01/trial', { trial: true }, false, 'G4'],
  ['W02/points-only', { pro: 'points' }, true, 'G1'],
  ['W03/invite-only', { pro: 'invite' }, true, 'G1'],
  ['W04/freeze-overrides', { standard: 'd30', pro: 'paid', freeze: true }, true, 'BAN_UNTIL']
]) {
  fixture(scenario, f => {
    const view = f.at(0);
    const decision = f.web();
    const observed = [view.entitlement.proActive, decision.allow, decision.code];
    const expected = [expectedPro, false, code];
    if (!scenario.freeze) {
      observed.push(view.webEnabled, view.webBy);
      expected.push(false, null);
    }
    check(id, observed, expected);
  });
}
for (const group of ['M', 'W']) {
  const subset = rows.filter(r => r.id.startsWith(group));
  console.log(group, JSON.stringify({ checks: subset.length, passed: subset.filter(r => r.pass).length }));
}
const failed = rows.filter(r => !r.pass).map(r => r.id);
console.log('mirrorNotPublished', mirrorSkips);
console.log('TOTAL', JSON.stringify({ checks: rows.length, passed: rows.length - failed.length, failed }));
if (failed.length) process.exitCode = 1;
