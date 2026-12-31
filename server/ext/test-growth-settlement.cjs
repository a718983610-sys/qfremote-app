'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { settleProWelfare, settleWelfare } = require('./points-welfare-settlement');
const { newRecord } = require('./points-core');
const at = Date.parse('2026-12-01T00:00:00Z');
function fixture() {
  let record = newRecord(at), commits = 0, issues = 0, grant = null;
  record.earn = { v: 1, balance: 5000, ledger: [], days: {}, earnDayHigh: '2026-12-01' };
  const options = { now: at, username: 'alice', get: () => record,
    commit: r => { commits++; record = structuredClone(r); },
    lookup: () => grant, issue: id => { issues++; grant = {
      id, welfareRedemptionId: id, username: 'alice', source: 'points', plan: 'pro7', days: 7, proUntil: at + 7 * 86400000 };
    } };
  return { options, record: () => record, replace: v => { record = v; },
    counts: () => [commits, issues], grant: () => grant };
}

test('corrupt wallets are not repaired into a different spendable or refundable balance', () => {
  for (const earn of [null, [], { balance: '5000', ledger: [] }, { balance: -1, ledger: [] },
    { balance: 5000, ledger: {} }, { balance: 5000, ledger: [null] }]) {
    const x = fixture(); x.replace({ earn });
    const before = JSON.stringify(x.record());
    assert.equal(settleProWelfare(x.options).ok, false);
    assert.deepEqual(x.counts(), [0, 0]);
    assert.equal(JSON.stringify(x.record()), before);
  }
});

for (const fault of ['missing-debit', 'duplicate-debit', 'wrong-cost', 'wrong-plan', 'wrong-owner']) {
  test('an ambiguous persisted intent is held without refund or reissuance when ' + fault, () => {
    const x = fixture();
    const commit = x.options.commit;
    x.options.commit = r => {
      if (!r.welfarePending) throw new Error('simulate failure committing the final receipt');
      commit(r);
    };
    assert.equal(settleProWelfare(x.options).code, 'WELFARE_PENDING');
    const damaged = structuredClone(x.record());
    if (fault === 'missing-debit') damaged.earn.ledger = [];
    if (fault === 'duplicate-debit') damaged.earn.ledger.push(structuredClone(damaged.earn.ledger[0]));
    if (fault === 'wrong-cost') damaged.welfarePending.cost = 1000;
    if (fault === 'wrong-plan') damaged.welfarePending.plan = 'd7';
    if (fault === 'wrong-owner') damaged.welfarePending.username = 'bob';
    x.replace(damaged); x.options.commit = commit;
    const before = JSON.stringify(x.record()), calls = x.counts();
    const result = settleProWelfare(x.options);
    assert.equal(result.ok, false);
    assert.deepEqual(x.counts(), calls);
    assert.equal(JSON.stringify(x.record()), before);
  });
}

test('a committed grant survives final-receipt failure and retry without another debit or issue', () => {
  const x = fixture(), commit = x.options.commit;
  x.options.commit = r => { if (!r.welfarePending) throw new Error('disk full'); commit(r); };
  assert.equal(settleProWelfare(x.options).code, 'WELFARE_PENDING');
  assert.equal(x.record().earn.balance, 3000);
  x.options.commit = commit;
  assert.equal(settleProWelfare(x.options).ok, true);
  assert.deepEqual(x.counts(), [2, 1]);
  assert.equal(x.record().earn.balance, 3000);
  assert.equal(x.record().welfarePending, undefined);
});

test('an interrupted debit with no authoritative grant refunds exactly once after restart', () => {
  const x = fixture();
  x.options.issue = () => { throw new Error('grant subsystem unavailable'); };
  const commit = x.options.commit;
  x.options.commit = r => { if (!r.welfarePending) throw new Error('receipt disk full'); commit(r); };
  assert.equal(settleProWelfare(x.options).code, 'WELFARE_PENDING');
  x.options.commit = commit;
  assert.equal(settleProWelfare(x.options).code, 'WELFARE_REFUNDED');
  assert.equal(x.record().earn.balance, 5000);
  assert.equal(x.record().earn.ledger.filter(r => r.kind === 'welfare_refund').length, 1);
});
