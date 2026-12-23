'use strict';
// 邀请活动落账：未上线开关/发码/绑定/有效确认/阶梯发奖/永久Pro领取终审/
// 官方码四分类/防刷处罚/纪念装扮/故障补救售后/幂等与持久化
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createLicenseCore } = require('./license-core');
const { createGrowthLedger } = require('./growth-ledger');
let pass = 0; const ok = (n, c) => { assert(c, n); pass++; console.log('PASS', n); };
const DAY = 86400000;
const T0 = Date.parse('2027-01-01T10:00:00+08:00');

function fixture(launched) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
  const events = [];
  const growth = createGrowthLedger({
    dataDir: dir, lic, launched,
    enqueueReview: (type, refId, summary) => events.push({ type, refId, summary }),
  });
  return { dir, lic, growth, events };
}
function register(lic, u, now) { lic.registerSuccess(u, 'dev-' + u, 'ip-' + u, now); }

// ---- 未上线：不发码不绑定不累计 ----
{
  const { lic, growth } = fixture(false);
  register(lic, 'alice', T0); register(lic, 'bob', T0);
  ok('未上线不发码', growth.ensureInviteCode('alice', T0).code === 'ACTIVITY_NOT_LAUNCHED');
  ok('未上线直达活动已结束', growth.activity(T0).directAccessText === '活动已结束');
  ok('未上线不绑定', growth.bindInvite({ invitee: 'bob', code: 'ABCDEFGH' }, T0).ok === false);
  ok('未上线视图无码', growth.viewOf('alice', T0).code === null);
}

// ---- 上线全链：发码/绑定/有效/阶梯 ----
{
  const { dir, lic, growth, events } = fixture(true);
  register(lic, 'inviter', T0);
  const codeOut = growth.ensureInviteCode('inviter', T0);
  ok('发码一人一码幂等', codeOut.ok && growth.ensureInviteCode('inviter', T0).code === codeOut.code);
  ok('自邀拒绝', growth.bindInvite({ invitee: 'inviter', code: codeOut.code }, T0).code === 'SELF_INVITE');
  ok('无效码拒绝', growth.bindInvite({ invitee: 'x1', code: 'ZZZZZZZZ' }, T0).code === 'CODE_INVALID');

  // 80 名有效邀请全程
  let milestone10 = null, milestone80 = null;
  for (let i = 1; i <= 82; i++) {
    const u = 'invitee' + i;
    register(lic, u, T0 + i * 1000);
    const b = growth.bindInvite({ invitee: u, code: codeOut.code }, T0 + i * 1000);
    assert(b.ok, 'bind ' + i);
    const c = growth.confirmEffective(u, 'device-bind', T0 + i * 1000 + 500);
    assert(c.ok, 'confirm ' + i);
    if (i === 10) milestone10 = c;
    if (i === 80) milestone80 = c;
    if (i === 1) {
      ok('第1名邀请人+3天普通(发reward钥)', lic.accountKeys('inviter').some((k) => k.plan === 'reward3'));
      ok('第1名被邀人得3天奖励钥(不叠试用防换卡丢失)', lic.accountKeys(u).some((k) => k.plan === 'reward3'));
    }
  }
  ok('第10名阶梯+10天Pro', lic.proState('inviter', T0).proActive && lic.state().accounts.inviter.proGrants.some((g) => g.days === 10 && g.source === 'invite'));
  const inviterNormalGrants = lic.state().accounts.inviter.normalGrants || [];
  ok('邀请人普通奖励只发前20名', inviterNormalGrants.length === 20);
  ok('第81名只享注册3天无奖励钥', !lic.accountKeys('invitee81').some((k) => k.plan === 'reward3'));
  ok('第21-80名被邀人仍+3天奖励钥', lic.accountKeys('invitee50').some((k) => k.plan === 'reward3'));
  ok('第80名取得永久Pro资格不自动发放', milestone80.eligibility && milestone80.eligibility.status === 'eligible'
    && lic.proState('inviter', T0).permanent === false);
  const view = growth.viewOf('inviter', T0);
  ok('满80不再推广', view.promotable === false && view.counts.founder === 82);
  ok('纪念装扮已发且默认不展示', view.badge && view.badge.type === 'founder-plaque' && view.badge.displayOptIn === false);
  ok('装扮可选择展示', growth.setBadgeDisplay('inviter', true, T0).badge.displayOptIn === true);

  // 重复确认幂等不重复发奖
  const grantsBefore = (lic.state().accounts.inviter.normalGrants || []).length;
  ok('重复确认幂等', growth.confirmEffective('invitee1', 'device-bind', T0 + 999999).duplicated === true
    && (lic.state().accounts.inviter.normalGrants || []).length === grantsBefore);
  ok('已绑不可覆盖', growth.bindInvite({ invitee: 'invitee1', code: codeOut.code }, T0).code === 'ALREADY_BOUND');

  // 永久 Pro 手动领取 + 终审
  const claim = growth.claimPermanentPro('inviter', T0 + DAY);
  ok('手动领取永久Pro生效', claim.ok && lic.proState('inviter', T0 + DAY).permanent === true
    && lic.proState('inviter', T0 + DAY).pcMax === null);
  ok('领取后进终审队列', events.some((e) => e.refId === 'final-review:inviter'));
  ok('重复领取幂等', growth.claimPermanentPro('inviter', T0 + DAY).duplicated === true);
  // An independently issued entitlement replacing the growth grant must not be revoked by this review.
  const displaced = lic.revokePermanentPro('inviter', 'test-only replacement', T0 + DAY + 1, { actor: 'fixture' });
  assert(displaced.ok);
  lic.grantPermanentPro('inviter', 'admin', T0 + DAY + 2, { grantId: 'owner-independent-entitlement' });
  const guarded = growth.decideFinalReview('inviter', 'revoke', 'incorrect activity qualification', T0 + DAY + 3, 'owner');
  ok('活动终审不能撤销独立永久权益', guarded.ok === false && guarded.code === 'PERMANENT_GRANT_MISMATCH'
    && lic.proState('inviter', T0 + DAY + 3).permanent === true
    && growth.viewOf('inviter', T0 + DAY + 3).eligibility.finalReview === 'pending');
  assert(lic.revokePermanentPro('inviter', 'test cleanup', T0 + DAY + 4, { actor: 'fixture' }).ok);
  lic.grantPermanentPro('inviter', 'invite', T0 + DAY + 5, { grantId: 'growth:permanent:inviter' });

  ok('终审通过关闭', growth.decideFinalReview('inviter', 'approve', null, T0 + 2 * DAY, 'owner').ok);
  ok('终审后不可重复裁', growth.decideFinalReview('inviter', 'approve', null, T0 + 2 * DAY, 'owner').ok === false);

  // 持久化：重开账本计数/资格仍在
  const growth2 = createGrowthLedger({ dataDir: dir, lic, launched: true });
  ok('持久化重开', growth2.viewOf('inviter', T0).counts.founder === 82
    && growth2.viewOf('inviter', T0).eligibility.status === 'claimed');
}

// ---- 补填窗 / 防刷待审 / 处罚回收 ----
{
  const { lic, growth, events } = fixture(true);
  register(lic, 'inv2', T0);
  const code = growth.ensureInviteCode('inv2', T0).code;
  register(lic, 'late', T0);
  ok('补填超24h拒绝', growth.bindInvite({ invitee: 'late', code }, T0 + 25 * 3600000).code === 'BACKFILL_WINDOW_CLOSED');
  register(lic, 'suspect', T0);
  const b = growth.bindInvite({ invitee: 'suspect', code, sameDeviceAsInviter: true }, T0 + 1000);
  ok('同设备信号进待审', b.ok && b.pendingReview === true);
  ok('待审进三轮队列', events.some((e) => e.type === 'growth' && e.summary.kind === 'relation-review'));
  ok('待审不可自动确认有效', growth.confirmEffective('suspect', 'device-bind', T0 + 2000).code === 'PENDING_REVIEW');
  const relId = b.relation.id;
  const approved = growth.reviewRelation(relId, 'approve', {}, T0 + 3000, 'admin');
  ok('审核通过计有效发奖', approved.ok && approved.relation.status === 'effective');
  // 判无效：回收邀请人奖励，无辜被邀人奖励保留
  const inv2Grants = (lic.state().accounts.inv2.normalGrants || []).length;
  const inv = growth.reviewRelation(relId, 'invalidate', { reason: '刷量' }, T0 + 4000, 'admin');
  ok('判无效回收邀请人奖励', inv.ok && inv.revoked.length === 1);
  ok('无辜被邀人奖励不自动撤销', lic.accountKeys('suspect').some((k) => k.plan === 'reward3' && k.lifecycle !== 'revoked'));
  ok('处罚暂停活动资格', growth.penalize('inv2', { suspendDays: 30, reason: '刷量' }, T0 + 5000, 'admin').ok
    && growth.ensureInviteCode('inv2', T0 + 6000).code === 'ACTIVITY_SUSPENDED');
  ok('解除处罚恢复', growth.liftPenalty('inv2', T0 + 7000, 'admin').ok
    && growth.ensureInviteCode('inv2', T0 + 8000).ok);
  ok('处罚留痕次数', growth.viewOf('inv2', T0).penalty.offenses === 1);
  void inv2Grants;
}

// ---- 官方码四分类 ----
{
  const { lic, growth } = fixture(true);
  register(lic, 'buyer1', T0); register(lic, 'buyer2', T0); register(lic, 'beneficiary', T0);
  const none = growth.createOfficialCode({ code: 'OFFICIAL1', countAs: 'none' }, T0, 'owner');
  ok('官方码创建默认不计入', none.ok && none.officialCode.countAs === 'none');
  growth.bindInvite({ invitee: 'buyer1', code: 'OFFICIAL1' }, T0 + 1000);
  const c1 = growth.confirmEffective('buyer1', 'device-bind', T0 + 2000);
  ok('官方none码被邀人仍+3天', lic.accountKeys('buyer1').some((k) => k.plan === 'reward3'));
  ok('官方none码不计名次', c1.relation.nNormal === null && c1.relation.nFounder === null);
  const founder = growth.createOfficialCode({ code: 'FOUNDER1', countAs: 'founder', beneficiary: 'beneficiary' }, T0, 'owner');
  ok('官方创始者码创建', founder.ok);
  growth.bindInvite({ invitee: 'buyer2', code: 'FOUNDER1' }, T0 + 1000);
  const c2 = growth.confirmEffective('buyer2', 'device-bind', T0 + 2000);
  ok('官方founder码只计创始者', c2.relation.nFounder === 1 && c2.relation.nNormal === null);
  ok('官方码重复创建拒绝', growth.createOfficialCode({ code: 'FOUNDER1' }, T0, 'owner').code === 'CODE_EXISTS');
  ok('官方码停用后不可绑', growth.disableOfficialCode('FOUNDER1', T0 + 3000, 'owner').ok
    && growth.bindInvite({ invitee: 'buyer1', code: 'FOUNDER1' }, T0 + 4000).code === 'CODE_INVALID');
  ok('官方码清单', growth.listOfficialCodes().length === 2);
}

// ---- 领取窗过期 / 售后补救 / 活动结束 ----
{
  const { lic, growth } = fixture(true);
  register(lic, 'inv3', T0);
  const code = growth.ensureInviteCode('inv3', T0).code;
  for (let i = 1; i <= 80; i++) {
    const u = 'c' + i; register(lic, u, T0 + i);
    growth.bindInvite({ invitee: u, code }, T0 + i);
    growth.confirmEffective(u, 'device-bind', T0 + i);
  }
  ok('领取窗31天后过期', growth.claimPermanentPro('inv3', T0 + 31 * DAY).code === 'CLAIM_WINDOW_CLOSED');
  const cs = growth.createCase('inv3', { type: 'platform_fault', desc: '领取页故障无法办理', factAt: T0 + 10 * DAY }, T0 + 32 * DAY);
  ok('售后案件创建进队列', cs.ok && cs.case.status === 'pending');
  const decided = growth.decideCase(cs.case.id, 'approve', { extendClaimDays: 30 }, T0 + 32 * DAY, 'owner');
  ok('平台责任延长领取窗', decided.ok && decided.applied.extendClaimDays.extendedDeadlineMs > T0 + 32 * DAY);
  ok('延长后可领取', growth.claimPermanentPro('inv3', T0 + 33 * DAY).ok
    && lic.proState('inv3', T0 + 33 * DAY).permanent === true);
  // A matching grant may be revoked, and the paid limited balance survives.
  const claimAt = T0 + 33 * DAY;
  const paidAt = claimAt - 1;
  assert(lic.revokePermanentPro('inv3', 'load recovery fixture', claimAt, { actor: 'fixture' }).ok);
  lic.grantProDays('inv3', 7, 'paid', paidAt, { grantId: 'paid-preserved' });
  const paidUntil = lic.proState('inv3', paidAt).proUntil;
  const missing = growth.decideFinalReview('inv3', 'revoke', 'test missing grant', claimAt, 'owner');
  ok('许可账本查不到发放时不假报终审关闭', !missing.ok && missing.code === 'NO_PERMANENT_PRO'
    && growth.viewOf('inv3', claimAt).eligibility.finalReview === 'pending');
  lic.grantPermanentPro('inv3', 'invite', claimAt, { grantId: 'growth:permanent:inv3' });
  const revokeAt = claimAt + DAY;
  const reviewed = growth.decideFinalReview('inv3', 'revoke', 'invalid evidence', revokeAt, 'owner');
  ok('匹配活动发放才撤销且恢复付费余量', reviewed.ok === true && reviewed.finalReview === 'revoked'
    && lic.proState('inv3', revokeAt).permanent === false
    && lic.proState('inv3', revokeAt).proUntil === revokeAt + (paidUntil - claimAt));
  ok('案件不可重复裁', growth.decideCase(cs.case.id, 'approve', {}, T0 + 34 * DAY, 'owner').code === 'ALREADY_DECIDED');
  // 活动结束后：新绑定/新确认拒绝，售后仍可建案
  const after = Date.parse('2030-01-02T00:00:00+08:00');
  register(lic, 'toolate', after);
  ok('截止后绑定显示活动已结束', growth.bindInvite({ invitee: 'toolate', code }, after).msg === '活动已结束');
  ok('截止后售后仍可建案', growth.createCase('inv3', { type: 'historical_eligibility', desc: '历史资格核实' }, after).ok);
  ok('截止后入口关闭', growth.activity(after).entranceVisible === false);
}

// ---- 永久普通保留记录 / 终审撤销恢复限期 ----
{
  const { lic, growth } = fixture(true);
  register(lic, 'permuser', T0);
  lic.grantPurchase('permuser', 'permanent', 'paid', T0, { orderId: 'ord-perm', keepLegacyPermanent: true });
  const r = lic.grantNormalDays('permuser', 3, 'invite', T0, { grantId: 'g-perm-1' });
  ok('永久普通奖励保留不虚构到期', r.retained === true && /无需消耗/.test(r.msg));
  lic.grantProDays('permuser', 7, 'invite', T0, { grantId: 'g-pro-1' });
  lic.grantPermanentPro('permuser', 'invite', T0 + DAY, { grantId: 'g-perm-pro' });
  const retained = lic.grantProDays('permuser', 10, 'invite', T0 + DAY, { grantId: 'g-pro-2' });
  ok('永久Pro期间限期保留', retained.retained === true);
  const revoked = lic.revokePermanentPro('permuser', '纠错', T0 + 5 * DAY, { actor: 'owner' });
  ok('撤销永久恢复保全限期', revoked.ok && lic.proState('permuser', T0 + 5 * DAY).proActive === true
    && lic.proState('permuser', T0 + 5 * DAY).permanent === false);
  void growth;
}
console.log('TOTAL', pass, 'PASS');
