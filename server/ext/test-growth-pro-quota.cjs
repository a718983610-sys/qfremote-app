'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { proPointsRedeemGate } = require('./points-core');
const { createLicenseCore } = require('./license-core');
const { settleProWelfare } = require('./points-welfare-settlement');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const at = Date.parse('2026-12-01T00:00:00+08:00');
const grant = (id, when, extra = {}) => ({ id, source: 'points', plan: 'pro7', days: 7, at: when, ...extra });

test('Pro point redemption respects the published Shanghai monthly and annual limits', () => {
  assert.equal(proPointsRedeemGate({}, at, []).ok, true);
  assert.equal(proPointsRedeemGate({}, at, [grant('same-month', at - 1)]).ok, true);
  const first = grant('first', at);
  assert.equal(proPointsRedeemGate({}, at + 1, [first]).code, 'PRO_POINTS_MONTH_LIMIT');
  assert.equal(proPointsRedeemGate({}, Date.parse('2027-01-01T00:00:00+08:00'), [first]).ok, true);
  const year = Array.from({ length: 12 }, (_, n) => grant('g' + n, Date.parse('2026-01-01T00:00:00+08:00') + n));
  assert.equal(proPointsRedeemGate({}, at, year).code, 'PRO_POINTS_YEAR_LIMIT');
});

test('quota reads the authoritative Pro grants even when point ledger rows have been truncated', () => {
  const points = { earn: { balance: 9000, ledger: [] } };
  assert.equal(proPointsRedeemGate(points, at + 10, [grant('old-row-no-longer-in-points', at)]).ok, false);
  assert.equal(proPointsRedeemGate(points, at, [
    grant('purchase', at, { source: 'paid' }), grant('invite', at, { source: 'invite' }),
  ]).ok, true);
  assert.equal(proPointsRedeemGate(points, at + 10, [grant('revoked-after-issuance', at, { status: 'revoked' })]).ok, false);
});

test('unavailable, malformed and conflicting grant evidence never turns into empty quota history', () => {
  for (const grants of [undefined, null, {}, [null], [grant('a', NaN)],
    [grant('a', at), grant('a', at)], [grant('bad-plan', at, { plan: undefined })]]) {
    assert.equal(proPointsRedeemGate({}, at, grants).ok, false);
  }
  for (const invalid of [NaN, Number.MAX_SAFE_INTEGER]) assert.equal(proPointsRedeemGate({}, invalid, []).ok, false);
});

test('two serialized Pro requests grant and debit once, with retries blocked by the committed grant', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-pro-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror'), allowEmptyState: true });
  let record = { totalSec: 0, byDay: {}, earn: { version: 1, balance: 5000, days: {}, ledger: [], earnDayHigh: '2026-12-01' } };
  const redeem = () => {
    const gate = proPointsRedeemGate(record, at, lic.state().accounts.alice?.proGrants || []);
    if (!gate.ok) return gate;
    return settleProWelfare({ now: at, username: 'alice',
      get: () => record, commit: r => { record = structuredClone(r); },
      lookup: id => lic.lookupProGrant('alice', id),
      issue: id => lic.grantPro('alice', 'pro7', 'points', at, { redemptionId: id }),
    });
  };
  const first = redeem(), again = redeem();
  assert.equal(first.ok, true);
  assert.equal(again.code, 'PRO_POINTS_MONTH_LIMIT');
  assert.equal(record.earn.balance, 3000);
  assert.equal(lic.state().accounts.alice.proGrants.length, 1);
});
