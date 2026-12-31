'use strict';
/** G8 骨架自测：临时目录夹具模拟历史仓，两种口径各跑一遍。
 *  运行：node test-history-unlink.cjs（同目录） */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createHistoryUnlink } = require('./history-unlink.cjs');

const NOW = 1799000000000;
const KEY = 'test-only-hash-key-0123456789abcdef';
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); }
  catch (e) { console.error('FAIL - ' + name + ': ' + (e && e.message)); process.exitCode = 1; }
}

function seed(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const w = (f, v) => fs.writeFileSync(path.join(dir, f),
    typeof v === 'string' ? v : JSON.stringify(v, null, 1));
  w('orders-pay.json', {
    seq: 9,
    orders: {
      pay_a1: { id: 'pay_a1', seq: 3, username: 'alice', plan: 'm30', planName: '30日',
        amount: 9.9, amountCents: 990, method: 'wechat', status: 'completed', stage: null,
        payState: 'COMPLETED', paymentVerified: true, createdAt: NOW - 90000,
        submittedAt: NOW - 80000, orderNo: 'WX20261230001', providerTxId: 'WX20261230001',
        outTradeNo: null, shotFile: 'pay_a1.jpg', shotType: 'image/jpeg', keyId: 'key_a1',
        review1: { by: 'assistant', at: NOW - 70000 }, review2: { by: 'owner', at: NOW - 60000 },
        payLedgerRef: 'led_1', payVerifiedAt: NOW - 65000, deletedByUser: false },
      pay_b1: { id: 'pay_b1', seq: 4, username: 'bob', plan: 'd7', planName: '7日',
        amount: 6, amountCents: 600, method: 'alipay', status: 'completed', stage: null,
        payState: 'COMPLETED', paymentVerified: true, createdAt: NOW - 50000,
        submittedAt: NOW - 40000, orderNo: 'ALI20261230002', providerTxId: 'ALI20261230002',
        outTradeNo: null, shotFile: 'pay_b1.png', shotType: 'image/png', keyId: 'key_b1',
        review1: null, review2: null, payLedgerRef: 'led_2', deletedByUser: false },
    },
    orderNos: {
      WX20261230001: { orderId: 'pay_a1', username: 'alice', at: NOW - 80000 },
      ALI20261230002: { orderId: 'pay_b1', username: 'bob', at: NOW - 40000 },
    },
    fakeDaily: {
      alice: { day: '2026-12-30', count: 2, frozenUntil: null },
      bob: { day: '2026-12-30', count: 0, frozenUntil: null },
    },
  });
  w('pay-ledger.json', { version: 1, records: [
    { id: 'led_1', channel: 'wechat', payee: 'QFRemote', amountCents: 990,
      providerTxId: 'WX20261230001', paidAt: NOW - 81000, source: 'manual-confirm',
      sourceRef: null, confirmedBy: 'owner', confirmedAt: NOW - 65000,
      orderId: 'pay_a1', createdAt: NOW - 65000 },
    { id: 'led_2', channel: 'alipay', payee: 'QFRemote', amountCents: 600,
      providerTxId: 'ALI20261230002', paidAt: NOW - 41000, source: 'bill-import',
      sourceRef: 'sha-file', confirmedBy: 'owner', confirmedAt: NOW - 35000,
      orderId: 'pay_b1', createdAt: NOW - 35000 },
  ], imports: [{ fileSha256: 'sha-file', fileName: 'bill.csv', importedBy: 'owner', at: NOW - 35000 }] });
  w('pay-verify-queue.json', { tasks: {
    q1: { queueId: 'q1', orderId: 'pay_a1', channel: 'wechat', amountCents: 990,
      proofRef: 'pay_a1.jpg', state: 'done' },
    q2: { queueId: 'q2', orderId: 'pay_b1', channel: 'alipay', amountCents: 600,
      proofRef: 'pay_b1.png', state: 'done' },
  } });
  w('license-state.json', {
    version: 1,
    accounts: {
      alice: { username: 'alice', createdAt: NOW - 999999, legacy: false, trial: null,
        contactEmail: 'alice@example.com', proUntil: NOW - 1000, proActive: false,
        permanentPro: { status: 'revoked', source: 'invite', at: NOW - 500000 },
        proGrants: [{ id: 'pro_1', plan: 'pro7', days: 7, source: 'paid', at: NOW - 400000 }],
        normalGrants: [{ id: 'ng_1', days: 3, source: 'invite', at: NOW - 300000, status: 'granted', keyId: 'key_a1' }] },
      bob: { username: 'bob', createdAt: NOW - 888888, legacy: false, trial: null,
        contactEmail: 'bob@example.com', proUntil: NOW + 999999, proActive: true },
    },
    keys: {
      key_a1: { id: 'key_a1', username: 'alice', plan: 'm30', source: 'paid',
        lifecycle: 'revoked', orderId: 'pay_a1', issuedBy: 'pay-verify', createdAt: NOW - 60000 },
      key_b1: { id: 'key_b1', username: 'bob', plan: 'd7', source: 'paid',
        lifecycle: 'activated', orderId: 'pay_b1', issuedBy: 'pay-verify', createdAt: NOW - 30000 },
    },
    grantsByOrder: {
      pay_a1: { username: 'alice', plan: 'm30', keyId: 'key_a1', stacked: false },
      pay_b1: { username: 'bob', plan: 'd7', keyId: 'key_b1', stacked: false },
    },
    bans: [{ id: 'ban_1', targetType: 'account', target: 'alice', code: 'B7',
      permanent: false, endsAt: NOW - 10000, liftedAt: NOW - 5000, actor: 'order-review-owner' }],
    deviceReviews: [{ id: 'dr_1', device: 'devhash12345', accounts: ['alice', 'bob'], at: NOW - 20000 }],
    transfers: [{ id: 'tr_1', keyId: 'key_x', from: 'alice', to: 'bob', status: 'done', at: NOW - 15000 }],
    shadowEvents: [{ at: NOW - 12000, ev: 'shadow-ban', username: 'alice' }],
    audit: [
      { at: NOW - 11000, ev: 'account-delete-execute', username: 'alice', ok: true, code: 'EXECUTED' },
      { at: NOW - 10000, ev: 'status-query', username: 'bob' },
    ],
  });
  w('bans.jsonl', [
    JSON.stringify({ ev: 'pro-granted', username: 'alice', days: 7, source: 'paid', at: NOW - 400000 }),
    JSON.stringify({ ev: 'ban-applied', id: 'ban_1', targetType: 'account', target: 'alice', code: 'B7', permanent: false, actor: 'owner', at: NOW - 20000 }),
    JSON.stringify({ ev: 'pro-granted', username: 'bob', days: 7, source: 'paid', at: NOW - 10000 }),
  ].join('\n') + '\n');
  w('instant-review.jsonl', [
    JSON.stringify({ gen: 1, at: new Date(NOW - 70000).toISOString(), orderId: 'pay_a1',
      username: 'alice', plan: 'm30', method: 'wechat', amountCents: 990, orderNoTail: '3001',
      outcome: 'matched', snapshot: { shotSha256: 'abc123' } }),
    JSON.stringify({ gen: 1, at: new Date(NOW - 40000).toISOString(), orderId: 'pay_b1',
      username: 'bob', plan: 'd7', method: 'alipay', amountCents: 600, orderNoTail: '3002',
      outcome: 'matched', snapshot: { shotSha256: 'def456' } }),
  ].join('\n') + '\n');
  w('appeals.json', { appeals: [
    { id: 'ap_1', username: 'alice', email: 'alice@example.com', type: 'rebind',
      reasonCode: 'B1', banId: 'ban_1', freezeDay: '2026-12-20', createdAt: NOW - 200000,
      desc: '我是 alice，邮箱 alice@example.com，换手机了', platform: 'android',
      oldDeviceCode: 'olddevhash', newDeviceCodeHash: 'newdevhash' },
    { id: 'ap_2', username: 'bob', email: 'bob@example.com', type: 'unified',
      createdAt: NOW - 100000, desc: 'bob 的申诉' },
  ] });
  w('points.json', {
    users: {
      alice: { totalSeconds: 72000, lastBeat: NOW - 1000, firstDay: '2026-11-01',
        earn: { balance: 0, checkinDay: '2026-12-29', days: {},
          ledger: [{ at: NOW - 50000, kind: 'spend', delta: -2000, balance: 0, note: '福利兑换 Pro7' }] } },
      bob: { totalSeconds: 3600, lastBeat: NOW - 1000, firstDay: '2026-12-01',
        earn: { balance: 5, checkinDay: '', days: {}, ledger: [] } },
    },
    devices: { alice: 'devhash-alice', bob: 'devhash-bob' },
    deviceDays: { 'devhash-shared': { day: '2026-12-30', granted: 3, usageSec: 100, usageGranted: 0 } },
  });
  w('growth-ledger.json', {
    codes: {
      QF1A2B3C4D5: { code: 'QF1A2B3C4D5', owner: 'alice', official: false, disabled: false, createdAt: NOW - 900000 },
      QF9E8D7C6B5: { code: 'QF9E8D7C6B5', owner: 'bob', official: false, disabled: false, createdAt: NOW - 800000 },
    },
    codeByOwner: { alice: 'QF1A2B3C4D5', bob: 'QF9E8D7C6B5' },
    relations: {
      rel_1: { id: 'rel_1', invitee: 'carol', inviter: 'alice', code: 'QF1A2B3C4D5',
        official: false, status: 'effective', signals: [], boundAt: NOW - 700000, nth: 1 },
      rel_2: { id: 'rel_2', invitee: 'alice', inviter: 'bob', code: 'QF9E8D7C6B5',
        official: false, status: 'effective', signals: [], boundAt: NOW - 950000, nth: 1 },
    },
    relationByInvitee: { carol: 'rel_1', alice: 'rel_2' },
    effectiveCount: { alice: 1, bob: 1 },
    claims: { alice: { eligibleAt: NOW - 600000, expiresAt: NOW + 600000, claimedAt: null } },
    badges: { alice: true, bob: false },
    cases: { case_1: { id: 'case_1', username: 'alice', status: 'closed',
      body: { text: 'alice 问邀请奖励' }, createdAt: NOW - 500000 } },
    penalties: {},
    pendingRewards: [{ kind: 'normal', username: 'alice', days: 3, grantId: 'growth:rel_1:inviter-normal', at: NOW - 700000, status: 'done' }],
    audit: [
      { ev: 'relation-effective', relationId: 'rel_1', inviter: 'alice', invitee: 'carol', nth: 1, at: NOW - 700000 },
      { ev: 'relation-bound', relationId: 'rel_2', inviter: 'bob', invitee: 'alice', at: NOW - 950000 },
    ],
  });
  w('events.json', { seq: 2, items: [
    { id: 1, type: 'growth', refId: 'final-review:alice', summary: { username: 'alice', nth: 80 },
      status: 'resolved', createdAt: NOW - 600000, handledBy: 'owner', result: 'approved' },
    { id: 2, type: 'order', refId: 'pay_b1', summary: { username: 'bob' },
      status: 'pending', createdAt: NOW - 40000 },
  ] });
  w('account-selfservice.json', { deletions: {
    alice: { status: 'executed', requestedAt: NOW - 16 * 86400000,
      executeAfter: NOW - 86400000, executedAt: NOW - 1000,
      subject: 'subj-alice-gen1', operationId: 'op-del-1',
      steps: [{ id: 'detach-retained', result: 'DONE' }, { id: 'retain-orders', result: 'RETAINED' }],
      work: { plan: ['detach-retained'], startedAt: NOW - 2000, done: 1, active: null } },
    bob: { status: 'pending', requestedAt: NOW - 1000, executeAfter: NOW + 15 * 86400000,
      subject: 'subj-bob-gen1', operationId: 'op-del-2' },
  } });
}

function snapshotOthers(dir) {
  // 他人（bob/carol）关键记录原文，变换后须逐字不变。
  const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
  const orders = JSON.parse(read('orders-pay.json'));
  const lic = JSON.parse(read('license-state.json'));
  const growth = JSON.parse(read('growth-ledger.json'));
  return JSON.stringify({
    bobOrder: orders.orders.pay_b1, bobOrderNo: orders.orderNos.ALI20261230002,
    bobFake: orders.fakeDaily.bob, bobAcct: lic.accounts.bob, bobKey: lic.keys.key_b1,
    bobGrant: lic.grantsByOrder.pay_b1, bobCode: growth.codes.QF9E8D7C6B5,
    bobCount: growth.effectiveCount.bob,
  });
}
function allText(dir) {
  return fs.readdirSync(dir).filter(f => f !== 'history-unlink-receipts.json')
    .map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').toLowerCase();
}

for (const policy of ['retain-audit', 'full-detach']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g8-' + policy + '-'));
  seed(dir);
  const othersBefore = snapshotOthers(dir);
  const api = createHistoryUnlink({ dataDir: dir, hashKey: KEY, now: () => NOW });
  const input = { subject: 'subj-alice-gen1', operationId: 'op-del-1',
    username: 'alice', email: 'alice@example.com', policy };
  const out = api.unlinkAccountHistory(input);
  console.log(policy + ' counts=' + JSON.stringify(out.counts || {}));

  check(policy + ': 执行成功', () => assert.strictEqual(out.ok, true, JSON.stringify(out)));
  check(policy + ': 本人用户名/邮箱全仓无残留', () => {
    const t = allText(dir);
    assert.ok(!t.includes('alice'), 'alice remains');
    assert.ok(!t.includes('alice@example.com'), 'email remains');
  });
  check(policy + ': 他人记录逐字不变', () =>
    assert.strictEqual(snapshotOthers(dir), othersBefore));
  check(policy + ': 对账字段保留（订单/台账金额与登记数）', () => {
    const orders = JSON.parse(fs.readFileSync(path.join(dir, 'orders-pay.json'), 'utf8'));
    const ledger = JSON.parse(fs.readFileSync(path.join(dir, 'pay-ledger.json'), 'utf8'));
    assert.strictEqual(Object.keys(orders.orders).length, 2);
    assert.strictEqual(Object.keys(orders.orderNos).length, 2);
    assert.strictEqual(orders.orders.pay_a1.amountCents, 990);
    assert.strictEqual(orders.orders.pay_a1.plan, 'm30');
    assert.strictEqual(orders.orders.pay_a1.payLedgerRef, 'led_1');
    assert.strictEqual(ledger.records.reduce((s, r) => s + r.amountCents, 0), 1590);
    assert.strictEqual(ledger.records[0].orderId, 'pay_a1');
  });
  if (policy === 'retain-audit') {
    check('retain: 同一墓碑跨仓串联、注销事件可查', () => {
      const tomb = out.tombstone;
      assert.ok(tomb && tomb.startsWith('unlinked:'));
      const orders = JSON.parse(fs.readFileSync(path.join(dir, 'orders-pay.json'), 'utf8'));
      const journal = JSON.parse(fs.readFileSync(path.join(dir, 'account-selfservice.json'), 'utf8'));
      const growth = JSON.parse(fs.readFileSync(path.join(dir, 'growth-ledger.json'), 'utf8'));
      assert.strictEqual(orders.orders.pay_a1.username, tomb);
      assert.strictEqual(orders.orders.pay_a1.orderNo, 'WX20261230001'); // 对账原样
      assert.ok(journal.deletions[tomb], 'journal tombstone entry');
      assert.strictEqual(journal.deletions[tomb].status, 'executed');
      assert.strictEqual(growth.effectiveCount[tomb], 1);
      assert.strictEqual(growth.relations.rel_1.inviter, tomb);
      assert.strictEqual(growth.relations.rel_1.invitee, 'carol'); // 他人不动
      assert.strictEqual(growth.codes.QF1A2B3C4D5.disabled, true); // 旧邀请码停用
      assert.strictEqual(growth.codes.QF9E8D7C6B5.disabled, false);
    });
  } else {
    check('full: 标识置空、注销日志删除、订单号哈希登记保留', () => {
      const orders = JSON.parse(fs.readFileSync(path.join(dir, 'orders-pay.json'), 'utf8'));
      const journal = JSON.parse(fs.readFileSync(path.join(dir, 'account-selfservice.json'), 'utf8'));
      const lic = JSON.parse(fs.readFileSync(path.join(dir, 'license-state.json'), 'utf8'));
      const points = JSON.parse(fs.readFileSync(path.join(dir, 'points.json'), 'utf8'));
      assert.strictEqual(orders.orders.pay_a1.username, null);
      assert.ok(orders.orders.pay_a1.orderNo.startsWith('sha256:'));
      assert.ok(Object.keys(orders.orderNos).some(k => k.startsWith('sha256:')));
      assert.strictEqual(orders.orders.pay_a1.shotFile, null);
      assert.ok(!journal.deletions.alice && journal.deletions.bob, 'journal alice gone, bob kept');
      assert.ok(!lic.accounts.alice && lic.accounts.bob);
      assert.ok(!points.users.alice && points.users.bob);
      assert.ok(!out.tombstone, 'no tombstone in full-detach');
    });
  }
  check(policy + ': 幂等重跑 duplicated 且文件不变', () => {
    const before = allText(dir);
    const again = api.unlinkAccountHistory(input);
    assert.strictEqual(again.ok, true);
    assert.strictEqual(again.duplicated, true);
    assert.strictEqual(allText(dir), before);
  });
  check(policy + ': 同 operationId 换主体/换口径拒绝', () => {
    const bad1 = api.unlinkAccountHistory({ ...input, subject: 'subj-other' });
    assert.strictEqual(bad1.ok, false); assert.strictEqual(bad1.code, 'OPERATION_BINDING_CONFLICT');
    const bad2 = api.unlinkAccountHistory({ ...input,
      policy: policy === 'retain-audit' ? 'full-detach' : 'retain-audit' });
    assert.strictEqual(bad2.ok, false); assert.strictEqual(bad2.code, 'OPERATION_BINDING_CONFLICT');
  });
  fs.rmSync(dir, { recursive: true, force: true });
}

// 坏库 fail-closed：任一仓解析失败零写入
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g8-bad-'));
  seed(dir);
  fs.writeFileSync(path.join(dir, 'appeals.json'), '{broken json');
  const before = fs.readFileSync(path.join(dir, 'orders-pay.json'), 'utf8');
  const api = createHistoryUnlink({ dataDir: dir, hashKey: KEY, now: () => NOW });
  const out = api.unlinkAccountHistory({ subject: 'subj-alice-gen1', operationId: 'op-del-1',
    username: 'alice', email: 'alice@example.com', policy: 'retain-audit' });
  check('坏库 fail-closed 且零写入', () => {
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.code, 'STORE_UNAVAILABLE');
    assert.strictEqual(out.noEffect, true);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'orders-pay.json'), 'utf8'), before);
    assert.ok(!fs.existsSync(path.join(dir, 'history-unlink-receipts.json')));
  });
  fs.rmSync(dir, { recursive: true, force: true });
}

// 绑定不符 / 无绑定 / 权益未关闭：全部 fail-closed
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g8-bind-'));
  seed(dir);
  const api = createHistoryUnlink({ dataDir: dir, hashKey: KEY, now: () => NOW });
  const wrong = api.unlinkAccountHistory({ subject: 'subj-WRONG', operationId: 'op-del-1',
    username: 'alice', policy: 'retain-audit' });
  check('subject 与注销日志不符拒绝', () => {
    assert.strictEqual(wrong.ok, false);
    assert.strictEqual(wrong.code, 'SUBJECT_BINDING_MISMATCH');
  });
  const unbound = api.unlinkAccountHistory({ subject: 'subj-x', operationId: 'op-x',
    username: 'mallory', policy: 'retain-audit' });
  check('无日志绑定且未预核验拒绝', () => {
    assert.strictEqual(unbound.ok, false);
    assert.strictEqual(unbound.code, 'JOURNAL_BINDING_REQUIRED');
  });
  const bobOut = api.unlinkAccountHistory({ subject: 'subj-bob-gen1', operationId: 'op-del-2',
    username: 'bob', email: 'bob@example.com', policy: 'full-detach' });
  check('权益未关闭（Pro 生效）拒绝去关联', () => {
    assert.strictEqual(bobOut.ok, false);
    assert.strictEqual(bobOut.code, 'ENTITLEMENT_NOT_CLOSED');
  });
  const badPolicy = api.unlinkAccountHistory({ subject: 'subj-alice-gen1',
    operationId: 'op-del-1', username: 'alice', policy: 'delete-everything' });
  check('未知口径拒绝', () => assert.strictEqual(badPolicy.code, 'VALIDATION'));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('passed=' + passed + (process.exitCode ? ' WITH FAILURES' : ' all'));
