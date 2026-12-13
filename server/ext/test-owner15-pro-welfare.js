'use strict';
// pro7（2000 积分换 7 天 Pro）失败账务对账：镜像 test-owner14-welfare 夹具，
// 覆盖 gap-pro 报告 11 项测试清单。只用隔离夹具数据，不碰真钱/生产。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('./license-core');
const { newRecord, ensureEarn, proPointsRedeemGate } = require('./points-core');
const { settleProWelfare } = require('./points-welfare-settlement');
const now = Date.UTC(2026, 11, 12);
const username = 'pro-welfare-fixture@example.invalid';
const DAY = 86400000;

function fixture({ balance = 3000 } = {}) {
  let rec = newRecord(now);
  ensureEarn(rec, now).balance = balance;
  let commits = 0, issues = 0, failAt = 0, lookupError = false, failIssue = false;
  const grants = new Map();
  function run() {
    return settleProWelfare({
      now, username, get: () => rec,
      commit: (draft) => {
        commits++;
        if (commits === failAt) throw new Error('fixture write refused');
        rec = structuredClone(draft);
      },
      lookup: (id) => {
        if (lookupError) throw new Error('fixture authoritative read unavailable');
        return grants.get(id) || null;
      },
      issue: (id) => {
        issues++;
        if (failIssue) throw new Error('fixture grant refused before commit');
        assert.equal(rec.welfarePending.id, id);
        if (!grants.has(id)) {
          grants.set(id, { id, welfareRedemptionId: id, username, plan: 'pro7', source: 'points', days: 7, proUntil: now + 7 * DAY });
        }
        return grants.get(id);
      },
    });
  }
  return { run, record: () => rec, read: () => ({ commits, issues, grants: grants.size }),
    failCommitAt: (n) => { failAt = n; }, failGrant: (v = true) => { failIssue = v; },
    failLookup: (v) => { lookupError = v; }, setRecord: (v) => { rec = v; }, grants };
}

// 1. 余额不足：不落盘、不发放
test('1 insufficient points do not write or issue', () => {
  const f = fixture({ balance: 1999 });
  assert.equal(f.run().code, 'INSUFFICIENT');
  assert.deepEqual(f.read(), { commits: 0, issues: 0, grants: 0 });
  assert.equal(f.record().earn.balance, 1999);
});
// 2. 扣分 commit 失败：余额/流水不变、无发放、gate 不计数
test('2 initial debit persistence failure leaves balance, ledger and gate untouched', () => {
  const f = fixture(); f.failCommitAt(1);
  assert.equal(f.run().code, 'WELFARE_UNAVAILABLE');
  assert.equal(f.record().earn.balance, 3000);
  assert.equal(f.record().earn.ledger.filter((x) => x.kind === 'spend').length, 0);
  assert.equal(proPointsRedeemGate(f.record(), now).ok, true);
  assert.deepEqual(f.read(), { commits: 1, issues: 0, grants: 0 });
});
// 3. 成功：扣 2000、proUntil +7 天、pending 清除、spend 带 welfareId
test('3 success debits 2000, grants 7 days, clears pending, stamps welfareId', () => {
  const f = fixture(); const r = f.run();
  assert.equal(r.ok, true); assert.equal(r.pro, true);
  assert.equal(r.proUntil, now + 7 * DAY); assert.equal(r.balance, 1000);
  assert.equal(f.record().welfarePending, undefined);
  const spend = f.record().earn.ledger.find((x) => x.kind === 'spend');
  assert.match(spend.welfareId, /^welfare-[0-9a-f]{32}$/);
  assert.equal(proPointsRedeemGate(f.record(), now).ok, false);
});
// 4. grantPro 抛错：退分+refund 同 id、pending 清除、gate 放行重试、净扣一次
test('4 failed grant refunds with same id, gate allows retry, retry nets one debit', () => {
  const f = fixture(); f.failGrant();
  const r = f.run();
  assert.equal(r.code, 'WELFARE_REFUNDED'); assert.equal(r.balance, 3000);
  const [debit, refund] = f.record().earn.ledger;
  assert.equal(refund.kind, 'welfare_refund'); assert.equal(refund.welfareId, debit.welfareId);
  assert.equal(refund.delta, 2000); assert.equal(f.record().welfarePending, undefined);
  assert.equal(proPointsRedeemGate(f.record(), now).ok, true);
  f.failGrant(false);
  const retry = f.run();
  assert.equal(retry.ok, true); assert.equal(retry.balance, 1000);
  assert.equal(f.read().grants, 1);
});
// 5. 退分 commit 失败：PENDING、余额仍扣；重试退分一次、不重发
test('5 refund write failure keeps pending; reconciliation refunds once without re-issuing', () => {
  const f = fixture(); f.failGrant(); f.failCommitAt(2);
  assert.equal(f.run().code, 'WELFARE_PENDING'); assert.equal(f.record().earn.balance, 1000);
  assert.equal(f.run().code, 'WELFARE_REFUNDED'); assert.equal(f.record().earn.balance, 3000);
  assert.equal(f.read().issues, 1);
  assert.equal(f.record().earn.ledger.filter((x) => x.kind === 'welfare_refund').length, 1);
});
// 6. 发放成功但结算 commit 失败：PENDING；重试对账成功、只加 7 天一次
test('6 settlement write failure after grant reconciles same grant once', () => {
  const f = fixture(); f.failCommitAt(2);
  assert.equal(f.run().code, 'WELFARE_PENDING');
  const r = f.run();
  assert.equal(r.ok, true); assert.equal(r.proUntil, now + 7 * DAY); assert.equal(r.balance, 1000);
  assert.deepEqual(f.read(), { commits: 3, issues: 1, grants: 1 });
});
// 7. 回查抛错：PENDING 不盲退；恢复后对账落定
test('7 uncertain lookup does not blindly refund; resolved lookup settles', () => {
  const f = fixture(); f.failLookup(true);
  assert.equal(f.run().code, 'WELFARE_PENDING'); assert.equal(f.record().earn.balance, 1000);
  assert.equal(f.record().earn.ledger.filter((x) => x.kind === 'welfare_refund').length, 0);
  f.failLookup(false);
  assert.equal(f.run().ok, true); assert.equal(f.record().earn.balance, 1000);
  assert.equal(f.read().issues, 1);
});
// 8. 重启：pending+已扣+无 grant→退分；pending+有 grant→结算不重扣
test('8 restart reconciliation refunds without grant, settles with grant', () => {
  const id = 'welfare-' + '1'.repeat(32);
  const f = fixture(); const r = f.record();
  r.earn.balance = 1000;
  r.welfarePending = { id, username, plan: 'pro7', cost: 2000 }; f.setRecord(r);
  assert.equal(f.run().code, 'WELFARE_REFUNDED'); assert.equal(f.record().earn.balance, 3000);
  assert.equal(f.read().issues, 0);

  const g = fixture(); const r2 = g.record();
  r2.earn.balance = 1000;
  r2.welfarePending = { id, username, plan: 'pro7', cost: 2000 }; g.setRecord(r2);
  g.grants.set(id, { id, welfareRedemptionId: id, username, plan: 'pro7', source: 'points', days: 7, proUntil: now + 7 * DAY });
  const settled = g.run();
  assert.equal(settled.ok, true); assert.equal(settled.balance, 1000);
  assert.equal(g.read().issues, 0);
});
// 9. 畸形/跨账号 pending：PENDING，不退不扣
test('9 malformed or cross-account pending cannot refund or debit', () => {
  const f = fixture(); const r = f.record();
  r.welfarePending = { id: 'welfare-' + '1'.repeat(32), username: 'other@example.invalid', plan: 'pro7', cost: 2000 };
  f.setRecord(r);
  assert.equal(f.run().code, 'WELFARE_PENDING'); assert.equal(f.record().earn.balance, 3000);
  assert.deepEqual(f.read(), { commits: 0, issues: 0, grants: 0 });
});
// 10. 真 license-core：save 失败 grantPro 回滚内存、重开无权益；同 id 只一份 grant
test('10 real license grantPro rolls back on save failure and is idempotent by id', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-welfare-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = { dir, mirrorFile: path.join(dir, 'mirror', 'status.json') };
  const lic = createLicenseCore({ ...cfg, allowEmptyState: true }); lic.save();
  const id = 'welfare-' + '2'.repeat(32);
  const stateFile = path.join(dir, 'state.json');
  const before = fs.readFileSync(stateFile, 'utf8');
  const rename = fs.renameSync;
  const stub = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (dest === stateFile) throw Object.assign(new Error('fixture permission error'), { code: 'EACCES' });
    return rename(src, dest);
  });
  try {
    assert.throws(() => lic.grantPro(username, 'pro7', 'points', now, { redemptionId: id }));
    assert.equal(lic.lookupProGrant(username, id), null);
    assert.equal(lic.proState(username, now).proActive, false);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), before);
  } finally { stub.mock.restore(); }
  const g1 = lic.grantPro(username, 'pro7', 'points', now, { redemptionId: id });
  assert.equal(g1.proUntil, now + 7 * DAY);
  const reopened = createLicenseCore(cfg);
  const found = reopened.lookupProGrant(username, id);
  assert.equal(found.plan, 'pro7'); assert.equal(found.days, 7); assert.equal(found.source, 'points');
  const g2 = reopened.grantPro(username, 'pro7', 'points', now, { redemptionId: id });
  assert.equal(g2.duplicated, true); assert.equal(g2.proUntil, now + 7 * DAY);
  assert.equal(reopened.state().accounts[username].proGrants.filter((g) => g.id === id).length, 1);
});
// 11. gate 单元：已退款 spend 不计限；未退款计；pending 计
test('11 gate ignores refunded spend, counts unrefunded and pending spend', () => {
  const recWith = (ledger) => { const r = newRecord(now); ensureEarn(r, now).ledger = ledger; return r; };
  const spend = (welfareId) => ({ at: now, kind: 'spend', delta: -2000, balance: 0, note: '福利兑换 QFRemote Pro 7日', welfareId });
  const id = 'welfare-' + '3'.repeat(32);
  assert.equal(proPointsRedeemGate(recWith([spend(id), { at: now, kind: 'welfare_refund', delta: 2000, balance: 2000, welfareId: id }]), now).ok, true);
  assert.equal(proPointsRedeemGate(recWith([spend(id)]), now).code, 'PRO_POINTS_MONTHLY_LIMIT');
  const pendingRec = recWith([spend(id)]);
  pendingRec.welfarePending = { id, username, plan: 'pro7', cost: 2000 };
  assert.equal(proPointsRedeemGate(pendingRec, now).code, 'PRO_POINTS_MONTHLY_LIMIT');
  // 旧账无 welfareId 的 spend 照常计数
  assert.equal(proPointsRedeemGate(recWith([spend(undefined)]), now).code, 'PRO_POINTS_MONTHLY_LIMIT');
});
// 附：服务端接线走结算流程，不再手写扣分
test('server route settles pro7 through settleProWelfare', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.ok(src.includes('settleProWelfare({'));
  assert.ok(src.includes('lic.lookupProGrant(username, id)'));
  assert.ok(!src.includes("'points-pro-' + username"));
});
