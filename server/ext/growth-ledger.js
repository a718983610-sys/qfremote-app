'use strict';
/* QFRemote 邀请活动账本 — ext 接线候选（round3，隔离，未部署）
 * 背景：main 886c7bd8 / Grok f7f0b23f 的 server/ext/server.js 已有完整
 * 邀请路由面（/growth/*、/admin/api/growth/*、注册 bind、体验确认钩子），
 * 但 require('./growth-ledger') 的目标文件不在仓内，try/catch 后
 * growthLedger=null，全部邀请路由回 503 GROWTH_UNAVAILABLE。
 * 本文件按 server.js 既有调用面补齐该模块，不改 server.js、不改
 * license-core（只调用其已导出 grantNormalDays/grantProDays/
 * grantPermanentPro，幂等 grantId 由本账本生成）。
 * 口径：普通邀新+星耀创始者双活动共用一码、独立账本；活动至
 * 2030-01-01（含当天，北京时间），2030-01-02 00:00 BJT 自动关闭入口、
 * 售后/记录/领取窗保留；未上线（isLaunched false）不发码不绑定不累计；
 * 阶梯：受邀者基础 3 天普通，1-80 名额外 3 天；邀请人 1-20 名每名
 * 3 天普通，第 10/20 名各加 10 天 Pro；21-80 只累计创始者进度，
 * 满 80 获永久 Pro 手动领取资格（30 天窗、绑原账号、只领一次）；
 * 81+ 无额外奖励。奖励在 confirmEffective（首次设备绑定/上报体验
 * 事件）时落账，bind 只建关系；同设备/同 IP 信号进 pending_review，
 * 不自动发奖，等 reviewRelation 裁定（不判定高门槛：信号只延迟，
 * 裁定 approve 即补发）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY_MS = 86400e3;
const ACTIVITY_END_MS = Date.UTC(2030, 0, 1, 16, 0, 0); // BJT 2030-01-02 00:00
const CLAIM_WINDOW_MS = 30 * DAY_MS;

function tierReward(nth) {
  const r = { inviteeBaseNormalDays: 3, inviteeExtraNormalDays: 0, inviterNormalDays: 0, inviterProDays: 0, founderProgress: 0, founderComplete: false };
  if (nth <= 80) { r.inviteeExtraNormalDays = 3; r.founderProgress = nth; }
  if (nth <= 20) { r.inviterNormalDays = 3; if (nth === 10 || nth === 20) r.inviterProDays = 10; }
  if (nth === 80) r.founderComplete = true;
  return r;
}
const norm = (u) => String(u || '').trim().toLowerCase();

function createGrowthLedger(deps = {}) {
  const dataDir = deps.dataDir || null;
  const lic = deps.lic || null;
  const log = deps.log || (() => {});
  const isLaunched = deps.isLaunched || (() => false);
  const enqueueReview = deps.enqueueReview || (() => {});
  const file = dataDir ? path.join(dataDir, 'growth-ledger.json') : null;

  let store = { codes: {}, codeByOwner: {}, relations: {}, relationByInvitee: {}, effectiveCount: {}, claims: {}, badges: {}, cases: {}, penalties: {}, pendingRewards: [], audit: [] };
  let loadError = null;
  if (file) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(file)) store = Object.assign(store, JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (e) { loadError = String(e && e.message || e); }
  }
  function save() {
    if (!file) return;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, file);
  }
  function audit(ev) { store.audit.push(ev); if (store.audit.length > 2000) store.audit = store.audit.slice(-2000); }

  function activity(now) {
    if (!isLaunched()) return { state: 'not_launched', visible: false, endsAtMs: ACTIVITY_END_MS, afterSales: false, msg: '活动尚未正式上线' };
    if (now < ACTIVITY_END_MS) return { state: 'open', visible: true, endsAtMs: ACTIVITY_END_MS, afterSales: true, msg: '普通邀新与星耀创始者活动进行中，活动截止 2030-01-01（北京时间，含当天）。' };
    return { state: 'ended', visible: false, endsAtMs: ACTIVITY_END_MS, afterSales: true, msg: '活动已结束' };
  }
  function availabilityError() {
    return loadError ? { ok: false, code: 'GROWTH_STORE_ERROR', msg: '邀请活动账本暂不可用，请稍后再试。' } : null;
  }

  function ensureInviteCode(username, now) {
    const user = norm(username);
    if (!user) return { ok: false, code: 'VALIDATION' };
    if (store.codeByOwner[user]) return { ok: true, code: store.codeByOwner[user], existing: true };
    if (activity(now).state !== 'open') return { ok: false, code: 'ACTIVITY_CLOSED', msg: activity(now).msg };
    let code;
    do { code = 'QF' + crypto.randomBytes(5).toString('hex').toUpperCase(); } while (store.codes[code]);
    store.codes[code] = { code, owner: user, official: false, disabled: false, createdAt: now };
    store.codeByOwner[user] = code;
    audit({ ev: 'code-created', user, code, at: now }); save();
    return { ok: true, code, existing: false };
  }

  // 奖励落账钩子：lic 缺失/抛错进 pendingRewards，settlePendingRewards 补发；
  // grantId 确定性生成，重复结算靠 license 侧幂等不重复发。
  function grant(kind, username, days, grantId, now) {
    const entry = { kind, username, days, grantId, at: now, status: 'pending' };
    try {
      if (!lic) throw new Error('lic-unavailable');
      if (kind === 'normal') lic.grantNormalDays(username, days, 'invite', now, { grantId, actor: 'growth' });
      else if (kind === 'pro') lic.grantProDays(username, days, 'invite', now, { grantId, actor: 'growth' });
      else if (kind === 'permanent-pro') lic.grantPermanentPro(username, 'invite', now, { grantId, actor: 'growth' });
      entry.status = 'granted';
    } catch (e) {
      entry.error = String(e && e.message || e);
      if (!store.pendingRewards.some((p) => p.grantId === grantId)) store.pendingRewards.push(entry);
      log({ ev: 'growth-reward-pending', grantId, err: entry.error });
    }
    return entry;
  }

  function settleRelation(rel, now) {
    const inviter = rel.inviter;
    const nth = (store.effectiveCount[inviter] || 0) + 1;
    store.effectiveCount[inviter] = nth;
    const reward = tierReward(nth);
    rel.status = 'effective'; rel.nth = nth; rel.reward = reward; rel.effectiveAt = now;
    const grants = [];
    grants.push(grant('normal', rel.invitee, reward.inviteeBaseNormalDays + reward.inviteeExtraNormalDays, `growth:${rel.id}:invitee-normal`, now));
    if (reward.inviterNormalDays) grants.push(grant('normal', inviter, reward.inviterNormalDays, `growth:${rel.id}:inviter-normal`, now));
    if (reward.inviterProDays) grants.push(grant('pro', inviter, reward.inviterProDays, `growth:${rel.id}:inviter-pro`, now));
    if (reward.founderComplete && !store.claims[inviter]) {
      store.claims[inviter] = { eligibleAt: now, expiresAt: now + CLAIM_WINDOW_MS, claimedAt: null };
      enqueueReview('growth', 'final-review:' + inviter, '星耀创始者满 80，永久 Pro 领取资格待终审');
    }
    rel.grants = grants.map((g) => ({ grantId: g.grantId, status: g.status }));
    audit({ ev: 'relation-effective', relationId: rel.id, inviter, invitee: rel.invitee, nth, at: now });
    save();
    return { ok: true, relationId: rel.id, nth, reward, grants: rel.grants };
  }

  function bindInvite(input, now) {
    const at = Number.isFinite(now) ? now : (input && input.registeredAt) || Date.now();
    const invitee = norm(input && input.invitee);
    const code = String((input && input.code) || '').trim().toUpperCase();
    if (!invitee || !code) return { ok: false, code: 'VALIDATION', msg: '邀请码不能为空。' };
    const priorId = store.relationByInvitee[invitee];
    if (priorId) return { ok: true, duplicated: true, relation: store.relations[priorId] };
    const st = activity(at);
    if (st.state !== 'open') return { ok: false, code: 'ACTIVITY_CLOSED', msg: st.msg };
    // W-071：注册后补填限 24 小时内（注册时绑定 registeredAt≈at 不受影响；
    // 调用方未传 registeredAt 时不判定，避免误伤既有注册绑定路径）。
    if (Number.isFinite(input.registeredAt) && at - input.registeredAt > 24 * 3600e3) {
      return { ok: false, code: 'BIND_WINDOW_CLOSED', msg: '邀请码补填期限（注册后 24 小时）已过，纠错请走售后。' };
    }
    const rec = store.codes[code];
    if (!rec) return { ok: false, code: 'CODE_NOT_FOUND', msg: '邀请码不存在，请核对后重试。' };
    if (rec.disabled) return { ok: false, code: 'CODE_DISABLED', msg: '该邀请码已停用。' };
    const inviter = rec.official ? norm(rec.beneficiary) : rec.owner;
    if (!inviter) return { ok: false, code: 'CODE_NO_BENEFICIARY', msg: '该邀请码暂不可用。' };
    if (inviter === invitee) return { ok: false, code: 'SELF_INVITE', msg: '不能绑定自己的邀请码。' };
    if (store.penalties[inviter] && store.penalties[inviter].active) return { ok: false, code: 'INVITER_PENALIZED', msg: '该邀请码暂不可用。' };
    const signals = [];
    if (input.sameDeviceAsInviter) signals.push('same-device');
    if (input.sameIpAsInviter) signals.push('same-ip');
    const id = 'rel_' + crypto.randomBytes(8).toString('hex');
    const rel = { id, invitee, inviter, code, official: !!rec.official, status: signals.length ? 'pending_review' : 'bound', signals, boundAt: at, registeredAt: input.registeredAt || at };
    store.relations[id] = rel; store.relationByInvitee[invitee] = id;
    if (signals.length) enqueueReview('growth', id, '邀请关系待审：' + signals.join(','));
    audit({ ev: 'relation-bound', relationId: id, inviter, invitee, signals, at }); save();
    return { ok: true, duplicated: false, relation: rel };
  }

  function confirmEffective(username, evidence, now, actor) {
    const invitee = norm(username);
    const id = store.relationByInvitee[invitee];
    if (!id) return { ok: false, code: 'NO_RELATION' };
    const rel = store.relations[id];
    if (rel.status === 'effective') return { ok: true, duplicated: true, relationId: id, nth: rel.nth };
    if (rel.status === 'pending_review') return { ok: false, code: 'PENDING_REVIEW', relationId: id };
    if (rel.status !== 'bound') return { ok: false, code: 'RELATION_' + String(rel.status).toUpperCase(), relationId: id };
    if (activity(now).state === 'not_launched') return { ok: false, code: 'NOT_LAUNCHED' };
    // W-072：活动结束后禁新增体验计数（关系保留走售后，不落账）。
    if (activity(now).state === 'ended') return { ok: false, code: 'ACTIVITY_CLOSED', relationId: id };
    rel.evidence = String(evidence || 'experience'); rel.confirmedBy = actor && actor.name || null;
    return settleRelation(rel, now);
  }

  function reviewRelation(relationId, action, body, now, actor) {
    const rel = store.relations[relationId];
    if (!rel) return { ok: false, code: 'NOT_FOUND' };
    if (action === 'approve') {
      if (rel.status === 'effective') return { ok: true, duplicated: true, relationId };
      rel.status = 'bound'; rel.signals = [];
      audit({ ev: 'relation-approved', relationId, actor, at: now }); save();
      return settleRelation(rel, now);
    }
    if (action === 'invalidate') {
      rel.status = 'invalidated'; rel.invalidatedAt = now; rel.reason = (body && body.reason) || null;
      audit({ ev: 'relation-invalidated', relationId, actor, at: now }); save();
      return { ok: true, relationId, status: rel.status };
    }
    if (action === 'penalize-inviter') return penalize(rel.inviter, body || {}, now, actor);
    return { ok: false, code: 'VALIDATION' };
  }

  function claimPermanentPro(username, now) {
    const user = norm(username);
    const c = store.claims[user];
    if (!c) return { ok: false, code: 'NOT_ELIGIBLE', msg: '暂无永久 Pro 领取资格。' };
    if (c.claimedAt) return { ok: false, code: 'ALREADY_CLAIMED', claimedAt: c.claimedAt };
    if (c.rejected) return { ok: false, code: 'CLAIM_REJECTED', msg: '领取资格终审未通过，可走售后申诉。' };
    if (now >= c.expiresAt) return { ok: false, code: 'CLAIM_EXPIRED', expiresAt: c.expiresAt, msg: '领取期限（30 天）已过。' };
    const g = grant('permanent-pro', user, 0, `growth:claim:${user}:${c.eligibleAt}`, now);
    c.claimedAt = now; c.grantStatus = g.status;
    audit({ ev: 'permanent-pro-claimed', user, grantStatus: g.status, at: now }); save();
    return { ok: true, permanentPro: true, boundAccount: user, claimedAt: now, grantStatus: g.status };
  }

  function decideFinalReview(username, decision, reason, now, actor) {
    const user = norm(username); const c = store.claims[user];
    if (!c) return { ok: false, code: 'NOT_ELIGIBLE' };
    c.finalReview = { decision, reason: reason || null, actor, at: now };
    if (decision === 'reject' && !c.claimedAt) { c.rejected = true; }
    audit({ ev: 'final-review', user, decision, actor, at: now }); save();
    return { ok: true, username: user, decision };
  }

  function viewOf(username, now) {
    const user = norm(username);
    const st = activity(now);
    const mine = Object.values(store.relations).filter((r) => r.inviter === user);
    const c = store.claims[user] || null;
    return {
      ok: true, activity: st, code: store.codeByOwner[user] || null,
      inviteUrl: store.codeByOwner[user] ? '/register?invite=' + store.codeByOwner[user] : null,
      effectiveCount: store.effectiveCount[user] || 0,
      boundCount: mine.length,
      founderProgress: Math.min(store.effectiveCount[user] || 0, 80),
      founderTarget: 80,
      claim: c ? { eligible: !c.claimedAt && !c.rejected, eligibleAt: c.eligibleAt, expiresAt: c.expiresAt, claimedAt: c.claimedAt } : null,
      badgeDisplay: !!store.badges[user],
      relations: mine.map((r) => ({ id: r.id, invitee: r.invitee, status: r.status, nth: r.nth || null, boundAt: r.boundAt })),
    };
  }

  function adminOverview(now) {
    const rels = Object.values(store.relations);
    return {
      ok: true, activity: activity(now),
      codes: Object.keys(store.codes).length,
      officialCodes: listOfficialCodes(),
      relations: rels.length,
      effective: rels.filter((r) => r.status === 'effective').length,
      pendingReview: rels.filter((r) => r.status === 'pending_review').length,
      claims: Object.keys(store.claims).length,
      pendingRewards: store.pendingRewards.length,
      cases: Object.values(store.cases).filter((c) => c.status === 'open').length,
    };
  }
  function listOfficialCodes() { return Object.values(store.codes).filter((c) => c.official); }
  function createOfficialCode(body, now, actor) {
    const beneficiary = norm(body && body.beneficiary);
    if (!beneficiary) return { ok: false, code: 'VALIDATION', msg: '官方码须指定受益账号。' };
    let code = String((body && body.code) || '').trim().toUpperCase();
    if (!code) { do { code = 'QFO' + crypto.randomBytes(4).toString('hex').toUpperCase(); } while (store.codes[code]); }
    if (store.codes[code]) return { ok: false, code: 'CODE_EXISTS' };
    // W-073 四分类先落字段（sales/normal/founder/both，默认 sales）；
    // 分类计数（销售码默认不计 20/80）尚未实现，见 round4 REPORT 缺口登记。
    const category = ['sales', 'normal', 'founder', 'both'].includes(body && body.category) ? body.category : 'sales';
    store.codes[code] = { code, official: true, category, beneficiary, owner: null, disabled: false, createdAt: now, createdBy: actor };
    audit({ ev: 'official-code-created', code, beneficiary, category, actor, at: now }); save();
    return { ok: true, code, beneficiary, category };
  }
  function disableOfficialCode(code, now, actor) {
    const rec = store.codes[String(code || '').trim().toUpperCase()];
    if (!rec) return { ok: false, code: 'NOT_FOUND' };
    rec.disabled = true; rec.disabledAt = now;
    audit({ ev: 'code-disabled', code: rec.code, actor, at: now }); save();
    return { ok: true, code: rec.code, disabled: true };
  }
  function setBadgeDisplay(username, optIn, now) {
    store.badges[norm(username)] = optIn === true; save();
    return { ok: true, badgeDisplay: store.badges[norm(username)] };
  }
  function createCase(username, body, now) {
    const id = 'case_' + crypto.randomBytes(8).toString('hex');
    store.cases[id] = { id, username: norm(username), status: 'open', body: body || {}, createdAt: now };
    enqueueReview('growth', id, '邀请活动售后案件');
    audit({ ev: 'case-created', id, user: norm(username), at: now }); save();
    return { ok: true, caseId: id, status: 'open' };
  }
  function decideCase(caseId, decision, remedy, now, actor) {
    const c = store.cases[caseId];
    if (!c) return { ok: false, code: 'NOT_FOUND' };
    c.status = 'decided'; c.decision = decision; c.remedy = remedy || {}; c.decidedAt = now; c.decidedBy = actor;
    audit({ ev: 'case-decided', caseId, decision, actor, at: now }); save();
    return { ok: true, caseId, decision };
  }
  function penalize(username, body, now, actor) {
    const user = norm(username);
    store.penalties[user] = { active: true, reason: (body && body.reason) || null, actor, at: now };
    audit({ ev: 'penalized', user, actor, at: now }); save();
    return { ok: true, username: user, penalized: true };
  }
  function liftPenalty(username, now, actor) {
    const user = norm(username);
    if (store.penalties[user]) store.penalties[user].active = false;
    audit({ ev: 'penalty-lifted', user, actor, at: now }); save();
    return { ok: true, username: user, penalized: false };
  }
  function settlePendingRewards(now) {
    const pending = store.pendingRewards.splice(0);
    let granted = 0;
    for (const p of pending) {
      const g = grant(p.kind, p.username, p.days, p.grantId, now);
      if (g.status === 'granted') granted += 1;
    }
    save();
    return { ok: true, attempted: pending.length, granted, stillPending: store.pendingRewards.length };
  }

  return {
    activity, availabilityError, ensureInviteCode, bindInvite, confirmEffective,
    claimPermanentPro, viewOf, adminOverview, listOfficialCodes, createOfficialCode,
    disableOfficialCode, reviewRelation, decideFinalReview, setBadgeDisplay,
    createCase, decideCase, penalize, liftPenalty, settlePendingRewards,
    _store: () => store,
  };
}

module.exports = { createGrowthLedger, tierReward, ACTIVITY_END_MS, CLAIM_WINDOW_MS };
