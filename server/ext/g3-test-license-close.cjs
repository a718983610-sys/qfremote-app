'use strict';
/* G3 许可关闭事务骨架自测：临时目录夹具，不碰仓库/现网/用户电脑。
 * 运行：node g3-test-license-close.cjs（同目录） */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createLicenseClose } = require('./g3-license-close.cjs');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const NOW = Date.parse('2026-12-30T00:00:00Z');
let pass = 0, failN = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('ok   - ' + name); }
  else { failN++; console.log('FAIL - ' + name + (extra ? ' :: ' + extra : '')); }
}

// 夹具形状镜像冻结件 defaultState() + Pro 字段 + points.json；
// alice 带：付费钥(绑2槽)+试用钥、限期Pro流水、永久Pro(保全30天)、
// pending转赠、共享设备反向归属、积分900+兑换未决单、注册台账/封禁/订单残留。
// bob 为他人对照（含同共享设备、同 deviceDays 日账）。
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g3-license-close-'));
  const state = {
    version: 1,
    accounts: {
      alice: {
        username: 'alice', subject: 'subj-alice-gen1', createdAt: NOW - 86400000,
        legacy: false, trial: { startAt: NOW - 86400000, expiresMs: NOW + 2 * 86400000 },
        contactEmail: 'alice@example.invalid', trialKeyId: 'key_trial_a',
        proUntil: NOW + 10 * 86400000, proActive: true,
        proGrants: [{ id: 'pro-order-1', days: 30, source: 'paid', at: NOW - 1000, status: 'granted' }],
        normalGrants: [{ id: 'ng-1', days: 3, source: 'invite', at: NOW - 1000, status: 'granted' }],
        permanentPro: {
          status: 'active', source: 'invite', at: NOW - 500, grantId: 'perm-1',
          pausedLimitedProRemainingMs: 30 * 86400000,
        },
      },
      bob: {
        username: 'bob', subject: 'subj-bob-gen1', createdAt: NOW - 86400000,
        legacy: false, trial: null, contactEmail: null,
        proUntil: NOW + 5 * 86400000, proActive: true, proGrants: [],
      },
    },
    keys: {
      key_paid_a: {
        id: 'key_paid_a', str: 'AAAA-BBBB-CCCC-DDDD-EEEE', username: 'alice',
        plan: 'd30', source: 'paid', lifecycle: 'activated', orderId: 'ord-1',
        slots: { pc: [sha('dev-a1'), sha('dev-a2')], mobile: sha('dev-a3') },
      },
      key_trial_a: {
        id: 'key_trial_a', str: 'FFFF-GGGG-HHHH-IIII-JJJJ', username: 'alice',
        plan: 'trial', source: 'free', lifecycle: 'activated',
        slots: { pc: [], mobile: null },
      },
      key_paid_b: {
        id: 'key_paid_b', str: 'KKKK-LLLL-MMMM-NNNN-OOOO', username: 'bob',
        plan: 'd30', source: 'paid', lifecycle: 'activated', orderId: 'ord-2',
        slots: { pc: [sha('dev-b1')], mobile: null },
      },
    },
    keyStrHashes: {},
    bans: [{ id: 'ban-1', targetType: 'account', target: 'alice', code: 'B1', status: 'active' }],
    orders: { 'ord-1': { id: 'ord-1', username: 'alice' }, 'ord-2': { id: 'ord-2', username: 'bob' } },
    grantsByOrder: {},
    deviceAccounts: {
      [sha('shared-dev')]: { accounts: ['alice', 'bob'], banned: false, platform: 'pc' },
      [sha('alice-only-dev')]: { accounts: ['alice'], banned: false, platform: 'pc' },
      [sha('banned-dev')]: { accounts: ['alice'], banned: true, platform: 'pc' },
    },
    regLedger: {
      byDevice: { [sha('alice-only-dev')]: { username: 'alice', at: NOW - 86400000 } },
      byIp: {},
    },
    bindAbuse: { alice: { attempts: [NOW - 1000], offenses: 1 } },
    deviceReviews: [{ username: 'alice', at: NOW - 1000 }, { username: 'bob', at: NOW - 1000 }],
    transfers: [
      { id: 'tr-1', keyId: 'key_paid_a', from: 'alice', to: 'bob', status: 'pending' },
      { id: 'tr-2', keyId: 'key_paid_b', from: 'bob', to: 'carol', status: 'pending' },
    ],
    shadowEvents: [], audit: [{ at: NOW - 1000, username: 'alice', ev: 'status' }],
  };
  for (const k of Object.values(state.keys)) state.keyStrHashes[sha(k.str)] = k.id;
  const points = {
    users: {
      alice: {
        earn: { balance: 900, ledger: [{ delta: 900, note: 'seed' }] },
        welfarePending: { id: 'welfare-1', plan: 'd30', cost: 500 },
      },
      bob: { earn: { balance: 42, ledger: [] } },
    },
    devices: { alice: 'shared-dev', bob: 'shared-dev' },
    deviceDays: { 'shared-dev': { total: 200 } },
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 1));
  fs.writeFileSync(path.join(dir, 'points.json'), JSON.stringify(points, null, 1));
  return dir;
}
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const bytes = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const OP = { username: 'alice', subject: 'subj-alice-gen1', operationId: 'op-del-1' };

// 1 正常关闭 + 读回零残留 + 计数
{
  const dir = fixture();
  const c = createLicenseClose({ dir, now: () => NOW });
  const r = c.closeLicenseAccount(OP);
  check('正常关闭 ok', r.ok === true && r.duplicated === false, JSON.stringify(r));
  check('计数:钥2/哈希2/槽3', r.counts.keysRemoved === 2 && r.counts.keyStrHashesRemoved === 2 && r.counts.slotsReleased === 3);
  check('计数:转赠1/Pro流水1/永久Pro1/保全作废30天', r.counts.transfersEnded === 1 && r.counts.proGrantsRemoved === 1 &&
    r.counts.permanentProRemoved === 1 && r.counts.preservedLimitedProMsVoided === 30 * 86400000);
  check('计数:积分作废900/未决单1', r.counts.pointsVoided === 900 && r.counts.welfarePendingVoided === 1);
  check('边界外残留只计数(reg1/ban1/order1)', r.counts.retainedRegLedgerRows === 1 &&
    r.counts.retainedBans === 1 && r.counts.retainedOrders === 1);
  check('读回零残留', r.residue.total === 0 && c.verifyZeroResidue('alice', ['key_paid_a', 'key_trial_a']).ok);
  const s = read(dir, 'state.json');
  check('墓碑只留subject哈希+operationId', !!s.closedSubjects[sha('subj-alice-gen1')] &&
    s.closedSubjects[sha('subj-alice-gen1')].operationId === 'op-del-1' &&
    !JSON.stringify(s.closedSubjects).includes('alice'));
  check('保全余额未恢复(proUntil随行消失)', !s.accounts.alice);
  fs.rmSync(dir, { recursive: true, force: true });
}

// 2 他人记录保留（共享设备/deviceDays/bob全量）
{
  const dir = fixture();
  const c = createLicenseClose({ dir, now: () => NOW });
  c.closeLicenseAccount(OP);
  const s = read(dir, 'state.json'); const p = read(dir, 'points.json');
  check('他人保留:bob账户/钥/Pro在', !!s.accounts.bob && !!s.keys.key_paid_b && s.accounts.bob.proActive === true);
  check('他人保留:共享设备只摘alice', JSON.stringify(s.deviceAccounts[sha('shared-dev')].accounts) === '["bob"]');
  check('他人保留:alice独占设备行删除/封禁设备行保留摘名',
    !s.deviceAccounts[sha('alice-only-dev')] &&
    s.deviceAccounts[sha('banned-dev')].banned === true &&
    s.deviceAccounts[sha('banned-dev')].accounts.length === 0);
  check('他人保留:bob积分42/deviceDays200/bob转赠在',
    p.users.bob.earn.balance === 42 && p.deviceDays['shared-dev'].total === 200 &&
    s.transfers.length === 1 && s.transfers[0].id === 'tr-2');
  fs.rmSync(dir, { recursive: true, force: true });
}

// 3 幂等重跑（同号回原回执、异号安全空转、字节不变）
{
  const dir = fixture();
  const c = createLicenseClose({ dir, now: () => NOW });
  const r1 = c.closeLicenseAccount(OP);
  const b1 = bytes(dir, 'state.json') + bytes(dir, 'points.json');
  const r2 = c.closeLicenseAccount(OP);
  const r3 = c.closeLicenseAccount({ ...OP, operationId: 'op-del-2' });
  check('幂等重跑同号 duplicated', r2.ok && r2.duplicated && r2.counts.keysRemoved === r1.counts.keysRemoved);
  check('异号重跑 alreadyClosed 标原号', r3.ok && r3.alreadyClosed && r3.operationId === 'op-del-1');
  check('重跑字节不变', bytes(dir, 'state.json') + bytes(dir, 'points.json') === b1);
  const rec = c.reconcile('alice', { subject: OP.subject, operationId: 'op-del-1', idempotencyKey: 'op-del-1/void-entitlements' });
  check('reconcile 墓碑核对 applied', rec.applied === true && rec.idempotencyKey === 'op-del-1/void-entitlements');
  fs.rmSync(dir, { recursive: true, force: true });
}

// 4 subject 不匹配拒绝（含同名重注册新代次、存量行无 subject）
{
  const dir = fixture();
  const c = createLicenseClose({ dir, now: () => NOW });
  const before = bytes(dir, 'state.json') + bytes(dir, 'points.json');
  const r = c.closeLicenseAccount({ username: 'alice', subject: 'subj-alice-gen2', operationId: 'op-x' });
  check('subject不匹配拒绝零副作用', r.ok === false && r.code === 'SUBJECT_MISMATCH' && r.noEffect === true &&
    bytes(dir, 'state.json') + bytes(dir, 'points.json') === before);
  // 模拟同名重注册：关掉 gen1 后新行 gen2 落位，旧 operation 重放不得误删
  c.closeLicenseAccount(OP);
  const s = read(dir, 'state.json');
  s.accounts.alice = { username: 'alice', subject: 'subj-alice-gen2', createdAt: NOW, proActive: false };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(s, null, 1));
  const replay = c.closeLicenseAccount(OP);
  check('旧operation重放不删新代次', replay.ok && replay.alreadyClosed &&
    read(dir, 'state.json').accounts.alice.subject === 'subj-alice-gen2');
  fs.rmSync(dir, { recursive: true, force: true });
}

// 5 坏库拒绝覆盖（坏JSON / version不符 / 积分仓坏）
{
  for (const [name, file, content] of [
    ['许可仓坏JSON', 'state.json', '{broken'],
    ['许可仓version不符', 'state.json', JSON.stringify({ version: 2 })],
    ['积分仓坏JSON', 'points.json', 'not-json'],
  ]) {
    const dir = fixture();
    fs.writeFileSync(path.join(dir, file), content);
    const before = bytes(dir, 'state.json') + bytes(dir, 'points.json');
    const c = createLicenseClose({ dir, now: () => NOW });
    const r = c.closeLicenseAccount(OP);
    check('坏库拒绝:' + name, r.ok === false && r.code === 'LICENSE_STATE_UNAVAILABLE' && r.noEffect === true &&
      bytes(dir, 'state.json') + bytes(dir, 'points.json') === before);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 6 部分失败诚实报错可重试（积分写失败→回滚；回滚也失败→PARTIAL_CLOSE→同号收尾）
{
  const dir = fixture();
  const before = bytes(dir, 'state.json') + bytes(dir, 'points.json');
  let c = createLicenseClose({ dir, now: () => NOW, hooks: { failPointsWrite: true } });
  let r = c.closeLicenseAccount(OP);
  check('积分写失败回滚零副作用', r.ok === false && r.code === 'POINTS_WRITE_FAILED_ROLLED_BACK' &&
    r.noEffect === true && r.retryable === true &&
    bytes(dir, 'state.json') + bytes(dir, 'points.json') === before);
  c = createLicenseClose({ dir, now: () => NOW });
  r = c.closeLicenseAccount(OP);
  check('回滚后重试成功', r.ok === true && r.residue.total === 0);
  fs.rmSync(dir, { recursive: true, force: true });

  const dir2 = fixture();
  c = createLicenseClose({ dir: dir2, now: () => NOW, hooks: { failPointsWrite: true, failRollback: true } });
  r = c.closeLicenseAccount(OP);
  check('回滚失败诚实报PARTIAL_CLOSE', r.ok === false && r.code === 'PARTIAL_CLOSE' &&
    r.noEffect === false && r.retryable === true && r.pending.includes('points'));
  check('PARTIAL时积分残留如实可见', !!read(dir2, 'points.json').users.alice);
  c = createLicenseClose({ dir: dir2, now: () => NOW });
  r = c.closeLicenseAccount(OP);
  check('同号重跑收尾积分侧', r.ok === true && r.finishedPartial === true &&
    !read(dir2, 'points.json').users.alice && c.verifyZeroResidue('alice', []).ok);
  fs.rmSync(dir2, { recursive: true, force: true });
}

// 7 入参/不存在拒绝
{
  const dir = fixture();
  const c = createLicenseClose({ dir, now: () => NOW });
  check('缺subject拒绝', c.closeLicenseAccount({ username: 'alice', operationId: 'op' }).code === 'VALIDATION');
  check('账号不存在拒绝', c.closeLicenseAccount({ username: 'nobody', subject: 's1', operationId: 'op' }).code === 'ACCOUNT_NOT_FOUND');
  check('适配器声明idempotent', c.closeLicenseAccount.idempotent === true);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n合计: ' + pass + ' 通过, ' + failN + ' 失败');
process.exit(failN ? 1 : 0);
