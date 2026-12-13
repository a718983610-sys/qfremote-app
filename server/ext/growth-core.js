'use strict';
/*
 * QFRemote 增长/邀请活动核心（普通邀新 + 星耀创始者，2026-12-13 详版实查线 B）
 * =====================================================================
 * 口径正本：站长 2026-12-06 亲令 + 增长合同定稿（详版第二册 D 节 W-061~W-087）：
 *  - 两活动共用同一邀请码、奖励独立计算；截止统一 2030-01-01（含当天，
 *    北京时间），end_exclusive = 2030-01-02T00:00:00+08:00，
 *    automatic_extension=false，延期权仅站长（旧「星耀截至 2027-06-01」作废）。
 *  - 活动期间须有专门入口；活动结束入口自动关闭；绕过入口（直达链接/
 *    缓存页）进入一律显示「活动已结束」。
 *  - 活动实际开始绑定正式上线授权：未获上线授权（launched=false，默认）
 *    入口不开放、直达同样显示「活动已结束」，不累计未批准奖励。
 *  - 奖励阶梯：注册 3 天；第 1-20 名邀请人每名 3 天普通、第 10/20 名
 *    各加 10 天 Pro；被邀请人注册 3 + 邀请 3；第 21-80 名受邀者继续
 *    额外 3 天普通、邀请人只累计创始者进度、第 80 名取得永久 Pro
 *    领取资格；第 81 名及以后只享原注册 3 天。
 *  - 永久 Pro 手动领取、不自动发放；领取期限 30 个连续自然日。
 *  - 邀请码补填：注册后 24 小时内可补填一次且不超越活动截止。
 *  - 官方邀请码四分类计数：独立官方销售码默认不计入 20/80。
 *  - 四来源 Pro（付费/邀请/积分/永久）权益完全一致，来源只记流水。
 * 本模块为纯逻辑（无 IO、无发奖副作用）：发奖/落账须经正式管理接口与
 * 上线授权后由调用方执行，本模块只给判定结果，不冒充已上线。
 */
const ACTIVITY_END_INCLUSIVE = '2030-01-01';
const ACTIVITY_END_EXCLUSIVE_MS = Date.parse('2030-01-02T00:00:00+08:00');
const AUTOMATIC_EXTENSION = false;
const ENDED_TEXT = '活动已结束';
const PERMANENT_PRO_CLAIM_WINDOW_MS = 30 * 24 * 3600 * 1000; // 2,592,000 秒
const BACKFILL_WINDOW_MS = 24 * 3600 * 1000;
const REGISTRATION_DAYS = 3;

// 活动状态：not_launched（未获上线授权）| open（期间内）| ended（已截止）
// entranceVisible 仅 open 时为 true；directAccessText 为绕过入口直达时
// 应显示的文案（open 时为 null，表示正常进入活动页）。
function activityState(now, opts) {
  const launched = !!(opts && opts.launched === true);
  if (!Number.isFinite(now)) return { state: 'ended', entranceVisible: false, directAccessText: ENDED_TEXT, endInclusive: ACTIVITY_END_INCLUSIVE, automaticExtension: AUTOMATIC_EXTENSION };
  if (now >= ACTIVITY_END_EXCLUSIVE_MS) {
    return { state: 'ended', entranceVisible: false, directAccessText: ENDED_TEXT, endInclusive: ACTIVITY_END_INCLUSIVE, automaticExtension: AUTOMATIC_EXTENSION };
  }
  if (!launched) {
    return { state: 'not_launched', entranceVisible: false, directAccessText: ENDED_TEXT, endInclusive: ACTIVITY_END_INCLUSIVE, automaticExtension: AUTOMATIC_EXTENSION };
  }
  return { state: 'open', entranceVisible: true, directAccessText: null, endInclusive: ACTIVITY_END_INCLUSIVE, automaticExtension: AUTOMATIC_EXTENSION };
}

// 第 n 名有效邀请（1 起）的奖励判定。officialCountAs: 'none'|'normal'|
// 'founder'|'both'（官方码四分类，默认 none 不计入 20/80）。
function inviteReward(n, opts) {
  const countAs = (opts && opts.officialCountAs) || 'user';
  const countsNormal = countAs === 'user' || countAs === 'normal' || countAs === 'both';
  const countsFounder = countAs === 'user' || countAs === 'founder' || countAs === 'both';
  const out = {
    n, inviteeRegistrationDays: REGISTRATION_DAYS, inviteeExtraNormalDays: 0,
    inviterNormalDays: 0, inviterProDays: 0, founderProgress: false,
    permanentProEligible: false, countsNormal, countsFounder,
  };
  if (!Number.isInteger(n) || n < 1) return out;
  if (n <= 20) {
    out.inviteeExtraNormalDays = 3;
    if (countsNormal) out.inviterNormalDays = 3;
    if (countsNormal && (n === 10 || n === 20)) out.inviterProDays = 10;
    if (countsFounder) out.founderProgress = true;
  } else if (n <= 80) {
    out.inviteeExtraNormalDays = 3;
    if (countsFounder) out.founderProgress = true;
    if (n === 80 && countsFounder) out.permanentProEligible = true;
  }
  // n>=81：只享原注册 3 天，不再产生额外邀请奖励
  return out;
}

// 永久 Pro 手动领取判定：资格取得时刻起 30 个连续自然日内可领；
// 不自动发放（autoGrant 恒 false），领取与终审两状态独立由调用方落账。
function permanentProClaim(eligibleAt, now) {
  if (!Number.isFinite(eligibleAt) || !Number.isFinite(now) || eligibleAt <= 0) return { eligible: false, claimable: false, autoGrant: false, deadlineMs: null };
  const deadlineMs = eligibleAt + PERMANENT_PRO_CLAIM_WINDOW_MS;
  return { eligible: true, claimable: now >= eligibleAt && now <= deadlineMs, autoGrant: false, deadlineMs };
}

// 邀请码补填：注册后 24 小时内、一次、且不超越活动截止；
// 已确认关系不得自行覆盖。
function canBackfillInvite(registeredAt, now, alreadyBound) {
  if (alreadyBound) return { ok: false, code: 'ALREADY_BOUND' };
  if (!Number.isFinite(registeredAt) || !Number.isFinite(now) || registeredAt <= 0 || now < registeredAt) return { ok: false, code: 'INVALID_TIME' };
  if (now >= ACTIVITY_END_EXCLUSIVE_MS) return { ok: false, code: 'ACTIVITY_ENDED', text: ENDED_TEXT };
  if (now - registeredAt > BACKFILL_WINDOW_MS) return { ok: false, code: 'BACKFILL_WINDOW_CLOSED' };
  return { ok: true };
}

// 四来源 Pro 权益统一：来源只记流水，不降级体验。
const PRO_SOURCES = ['paid', 'invite', 'points', 'permanent'];
function proEntitlement(source) {
  if (!PRO_SOURCES.includes(source)) return null;
  return { source, pcMax: null, mobileMax: null, unlimited: true, tier: 'pro' };
}

module.exports = {
  ACTIVITY_END_INCLUSIVE, ACTIVITY_END_EXCLUSIVE_MS, AUTOMATIC_EXTENSION,
  ENDED_TEXT, PERMANENT_PRO_CLAIM_WINDOW_MS, BACKFILL_WINDOW_MS,
  activityState, inviteReward, permanentProClaim, canBackfillInvite, proEntitlement,
};
