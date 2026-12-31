'use strict';
/** G5 骨架自测：临时目录夹具，不联网、不碰真数据。node test-freeze-purge.cjs */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createFreezePurge } = require('./freeze-purge.cjs');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('ok -', name); }
  catch (e) { fail++; console.log('FAIL -', name, ':', e.message); }
}
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g5-freeze-'));
  fs.writeFileSync(path.join(dir, 'freeze.json'), JSON.stringify({ accounts: {
    alice: { day: '2026-12-29', fails: 5, frozen: true },   // 旧日行：clear-freeze 跳过，purge 须删
    bob: { day: '2026-12-30', fails: 2, frozen: false },
  } }));
  fs.writeFileSync(path.join(dir, 'appeals.json'), JSON.stringify({ appeals: [
    { id: 'a1', key: 'alice', username: 'alice', banId: 'ban_1', desc: 'mine' },
    { id: 'a2', key: 'bob', username: 'bob', desc: 'his' },
  ] }));
  fs.writeFileSync(path.join(dir, 'attempts.jsonl'),
    JSON.stringify({ ts: 't1', user: 'alice', ok: false, ip: '203.0.113.9', blocked: true }) + '\n' +
    JSON.stringify({ ts: 't2', user: 'bob', ok: false, ip: '203.0.113.9', blocked: false }) + '\n'); // 同共享 IP
  fs.writeFileSync(path.join(dir, 'license-state.json'), JSON.stringify({
    bans: [
      { id: 'ban_1', targetType: 'account', target: 'alice', code: 'B6', permanent: true, status: 'active' },
      { id: 'ban_2', targetType: 'account', target: 'alice', code: 'B1', permanent: false, status: 'lifted' },
      { id: 'ban_3', targetType: 'account', target: 'bob', code: 'B1', permanent: false, status: 'active' },
      { id: 'ban_4', targetType: 'device', target: 'devhash-shared', code: 'B7', permanent: true, status: 'active' },
    ],
    deviceAccounts: { 'devhash-shared': { accounts: ['alice', 'bob'], banned: true, platform: 'pc' } },
    bindAbuse: { alice: { attempts: [1], offenses: 2 }, bob: { attempts: [], offenses: 0 } },
    regLedger: {
      byDevice: { 'devhash-shared': { username: 'bob', at: 1 } },
      byIp: { '203.0.113.9': { username: 'alice', at: 2 }, '198.51.100.7': { username: 'bob', at: 3 } },
    },
    deviceReviews: [{ id: 'r1', username: 'alice', status: 'pending' }, { id: 'r2', deviceHash: 'x', status: 'pending' }],
  }));
  return dir;
}
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

check('正常清理+共享保留', () => {
  const dir = fixture();
  const { purgeFreezeResidue, isFenced } = createFreezePurge({ dataDir: dir });
  const r = purgeFreezeResidue({ username: 'alice', subject: 'subj-alice-1', operationId: 'op-1' });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(r.removed, { freezeRows: 1, appeals: 1, attemptLines: 1, accountBans: 2, deviceAccountRefs: 1, bindAbuseRows: 1, regLedgerRows: 1, deviceReviews: 1 });
  assert.strictEqual(r.retained.deviceBans, 1);
  assert.strictEqual(isFenced('alice'), true);
  assert.strictEqual(isFenced('bob'), false);
  // 他人/共享逐项保留
  assert.ok(read(dir, 'freeze.json').accounts.bob);
  assert.strictEqual(read(dir, 'appeals.json').appeals[0].id, 'a2');
  const lic = read(dir, 'license-state.json');
  assert.deepStrictEqual(lic.bans.map((b) => b.id), ['ban_3', 'ban_4']); // bob 账号封禁+共享设备封禁保留
  assert.deepStrictEqual(lic.deviceAccounts['devhash-shared'], { accounts: ['bob'], banned: true, platform: 'pc' });
  assert.ok(lic.bindAbuse.bob && !lic.bindAbuse.alice);
  assert.strictEqual(lic.regLedger.byIp['198.51.100.7'].username, 'bob');
  assert.strictEqual(lic.regLedger.byDevice['devhash-shared'].username, 'bob');
  assert.strictEqual(lic.deviceReviews.length, 1); // 无 username 的行不猜归属、保留
  const att = fs.readFileSync(path.join(dir, 'attempts.jsonl'), 'utf8');
  assert.ok(att.includes('"bob"') && !att.includes('"alice"')); // 共享 IP 上 bob 行保留
  assert.strictEqual(r.receipt.subject, 'subj-alice-1');
});

check('幂等重跑 removed 全 0 仍 ok', () => {
  const dir = fixture();
  const { purgeFreezeResidue } = createFreezePurge({ dataDir: dir });
  assert.strictEqual(purgeFreezeResidue({ username: 'alice', subject: 's1', operationId: 'op-1' }).ok, true);
  const r2 = purgeFreezeResidue({ username: 'alice', subject: 's1', operationId: 'op-1' });
  assert.strictEqual(r2.ok, true);
  assert.ok(Object.values(r2.removed).every((n) => n === 0), JSON.stringify(r2.removed));
});

check('subject 不匹配拒绝（同名新代次防误删）', () => {
  const dir = fixture();
  const { purgeFreezeResidue } = createFreezePurge({ dataDir: dir });
  assert.strictEqual(purgeFreezeResidue({ username: 'alice', subject: 's-old', operationId: 'op-1' }).ok, true);
  const r = purgeFreezeResidue({ username: 'alice', subject: 's-new', operationId: 'op-2' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'SUBJECT_MISMATCH');
});

check('坏库拒绝且不覆盖原文件', () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, 'freeze.json'), '{broken');
  const { purgeFreezeResidue } = createFreezePurge({ dataDir: dir });
  const r = purgeFreezeResidue({ username: 'alice', subject: 's1', operationId: 'op-1' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'FREEZE_STORE_UNAVAILABLE');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'freeze.json'), 'utf8'), '{broken');
  assert.strictEqual(read(dir, 'appeals.json').appeals.length, 2); // 预检先行，未半删
});

check('坏 license 库拒绝（形状不对）', () => {
  const dir = fixture();
  fs.writeFileSync(path.join(dir, 'license-state.json'), JSON.stringify({ bans: 'nope' }));
  const { purgeFreezeResidue } = createFreezePurge({ dataDir: dir });
  const r = purgeFreezeResidue({ username: 'alice', subject: 's1', operationId: 'op-1' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'LICENSE_STORE_UNAVAILABLE');
});

check('缺 subject/operationId 拒绝', () => {
  const dir = fixture();
  const { purgeFreezeResidue } = createFreezePurge({ dataDir: dir });
  assert.strictEqual(purgeFreezeResidue({ username: 'alice' }).code, 'SUBJECT_AND_OPERATION_REQUIRED');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
