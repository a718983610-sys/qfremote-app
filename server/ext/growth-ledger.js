'use strict';
/*
 * QFRemote 邀请活动落账（普通邀新 + 星耀创始者，2026-12-13 补改线2）
 * =====================================================================
 * 判定核心复用 growth-core.js（fix/detailed-audit-b-20261213@35585cd，
 * 纯逻辑不重复造）；本模块负责落账：邀请码生成/绑定/有效邀请关系/
 * 发奖阶梯/永久 Pro 领取/官方码管理/防刷处罚/纪念装扮/故障补救/售后。
 * 口径正本：增长合同定稿 GROWTH-CONTRACT-FINAL-20261207（第一至十一章）
 * + 会员合同定稿 MEMBERSHIP-CONTRACT-FINAL-20261207（统一 Pro 账本）。
 * 底线：
 *  - 默认未上线：launched=false（QF_GROWTH_LAUNCHED=1 才开），未上线
 *    不发码、不绑定、不累计任何奖励，入口/直达一律「活动已结束」。
 *  - 奖励只经 license-core 统一账本发放（grantNormalDays/grantProDays/
 *    grantPermanentPro），grantId 幂等，失败留 pending 可重试补发。
 *  - 有效邀请须可信体验事件确认后才计名次发奖（防刷保守口径，体验
 *    事件定义登记待规则项）；名次按确认顺序稳定分配，不重复发奖。
 *  - 永久 Pro 手动领取、不自动发放；领取后进终审，撤销只走纠错案件。
 *  - 处罚只回收对应非法奖励来源；无辜被邀请人已发奖励不因邀请人
 *    后续无关违规自动撤销（增长合同第四章第 3 点）。
 * 存储：DATA_DIR/growth.json 单写者原子落盘；损坏隔离原件后以
 * unavailable 状态失败关闭（不空启覆盖、不发奖），与许可台账同纪律。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const G = require('./growth-core');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去易混字符，与密钥同字母表
const OFFICIAL_COUNT_AS = ['none', 'normal', 'founder', 'both'];
const CASE_TYPES = ['platform_fault', 'historical_eligibility', 'misjudge', 'claim_missed', 'correction'];

function createGrowthLedger(deps) {
  const dataDir = deps.dataDir;
  const lic = deps.lic;
  const log = deps.log || (() => {});
  const clock = deps.clock || Date.now;
  const isLaunched = typeof deps.isLaunched === 'function' ? deps.isLaunched : () => deps.launched === true;
  const enqueueReview = typeof deps.enqueueReview === 'function' ? deps.enqueueReview : () => null;
  if (!dataDir || !lic) throw new TypeError('growth-ledger requires dataDir and lic');
  const file = path.join(dataDir, 'growth.json');
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch (e) {}

  function emptyStore() {
    return {
      version: 1, seq: 0,
      codes: {},        // code -> {code, owner, official, countAs, beneficiary, note, createdAt, disabledAt, expiresAt}
      codeByOwner: {},  // username -> code（用户码一人一码）
      relations: {},    // relationId -> relation
      relationByInvitee: {}, // invitee -> relationId（一人只绑一次）
      counters: {},     // bucketKey -> {normal, founder}（bucket=邀请人用户名或 official:CODE）
      eligibility: {},  // username -> {eligibleAt, deadlineMs, status, claimedAt, finalReview, relationId}
      badges: {},       // username -> {type, certificateId, grantedAt, displayOptIn}
      penalties: {},    // username -> {activitySuspendedUntil, activityBanned, offenses, history:[]}
      cases: {},        // caseId -> after-sales/correction case
      audit: [],
    };
  }
  let store = emptyStore();
  let unavailable = null;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const v = JSON.parse(raw);
    const maps = ['codes','codeByOwner','relations','relationByInvitee','counters','eligibility','badges','penalties','cases'];
    if (!v || v.version !== 1 || !Number.isSafeInteger(v.seq) || v.seq < 0 || !Array.isArray(v.audit)
        || !maps.every(k => v[k] && typeof v[k] === 'object' && !Array.isArray(v[k]))) {
      throw new Error('growth store shape invalid');
    }
    store = v;
  } catch (e) {
    // 旧版曾把损坏账本移走。不能把上次隔离或未完成的首次写入当作全新安装；
    // 本次原件原位保留，直到人工恢复有效正本，重启仍拒绝空账覆盖。
    let firstBoot = false;
    if (e && e.code === 'ENOENT') {
      try { firstBoot = !fs.readdirSync(dataDir).some(name => name === 'growth.json'
        || name.startsWith('growth.json.corrupt-') || name.startsWith('growth.json.tmp-')); } catch (_) {}
    }
    if (!firstBoot) {
      unavailable = 'growth-store-unavailable';
      log({ ev: 'growth-store-unavailable', err: unavailable });
    }
  }
  // 单写者：只在原子替换成功后推进快照。写失败后，后续查询、补发
  // 和其他写入都必须基于最后一次成功提交，不能把失败操作顺带落账。
  let committed = JSON.stringify(store);
  function save() {
    if (unavailable) throw new Error('growth-store-unavailable');
    try {
      if (store.audit.length > 2000) store.audit = store.audit.slice(-2000);
      const tmp = file + '.tmp-' + process.pid;
      const next = JSON.stringify(store, null, 1);
      fs.writeFileSync(tmp, next, { mode: 0o600 });
      fs.renameSync(tmp, file);
      committed = next;
    } catch (err) {
      store = JSON.parse(committed);
      throw err;
    }
  }
  function audit(ev, now) {
    store.audit.push(Object.assign({ at: now }, ev));
    log(Object.assign({ ev: 'growth-' + ev.ev }, ev));
  }
  function guard() {
    if (unavailable) return { ok: false, code: 'GROWTH_UNAVAILABLE', msg: '邀请活动账本暂不可用，请稍后再试。' };
    return null;
  }
  function activity(now) { return unavailable ? null : G.activityState(now, { launched: isLaunched() }); }
  function endedReply(now) {
    const st = activity(now);
    return { ok: false, code: st.state === 'ended' ? 'ACTIVITY_ENDED' : 'ACTIVITY_NOT_LAUNCHED', msg: G.ENDED_TEXT, state: st.state };
  }
  function genCode() {
    for (let attempt = 0; attempt < 30; attempt++) {
      let c = '';
      for (let i = 0; i < 8; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!store.codes[c]) return c;
    }
    throw new Error('invite-code-collision');
  }
  function bucketOf(rel) { return rel.official ? ('official:' + rel.code) : rel.inviter; }
  function counter(bucket) {
    if (!store.counters[bucket]) store.counters[bucket] = { normal: 0, founder: 0 };
    return store.counters[bucket];
  }
  function penaltyOf(username) { return store.penalties[username] || null; }
  function activityRestricted(username, now) {
    const p = penaltyOf(username);
    if (!p) return null;
    if (p.activityBanned) return { ok: false, code: 'ACTIVITY_BANNED', msg: '您的账号已被限制参加邀请活动，如有异议可提交申诉。' };
    if (p.activitySuspendedUntil && p.activitySuspendedUntil > now) return { ok: false, code: 'ACTIVITY_SUSPENDED', msg: '您的邀请活动资格暂停中，如有异议可提交申诉。', until: p.activitySuspendedUntil };
    return null;
  }

  // ---------- 邀请码生成 ----------
  // 一人一码、幂等；未上线/已结束不发码（不累计未批准奖励）；
  // 已满 80 名有效邀请者不再生成承诺额外奖励的推广卡片（合同第四章）：
  // 码仍可查看已有记录，但 promotable=false。
  function ensureInviteCode(username, now) {
    const g = guard(); if (g) return g;
    const st = activity(now);
    if (st.state !== 'open') return endedReply(now);
    const restricted = activityRestricted(username, now);
    if (restricted) return restricted;
    if (lic.activeBansFor && lic.activeBansFor(username, now).length) {
      return { ok: false, code: 'ACCOUNT_BANNED', msg: '账号当前处于封禁或冻结状态，无法参加邀请活动。' };
    }
    let code = store.codeByOwner[username];
    if (!code || !store.codes[code]) {
      code = genCode();
      store.codes[code] = { code, owner: username, official: false, countAs: 'user', beneficiary: username, note: null, createdAt: now, disabledAt: null, expiresAt: null };
      store.codeByOwner[username] = code;
      audit({ ev: 'code-created', username, code }, now);
      save();
    }
    const c = counter(username);
    return { ok: true, code, promotable: c.founder < 80, counts: { normal: c.normal, founder: c.founder } };
  }

  // ---------- 官方邀请码管理（站长管理面调用） ----------
  // 四分类计数（合同第六章）：none 默认不计入 20/80；normal/founder/both
  // 须在创建时明确配置，禁止事后改计数制造奖励（改 countAs 一律拒绝）。
  function createOfficialCode(input, now, actor) {
    const g = guard(); if (g) return g;
    const countAs = String((input && input.countAs) || 'none');
    if (!OFFICIAL_COUNT_AS.includes(countAs)) return { ok: false, code: 'VALIDATION', msg: '官方码计数分类不正确。' };
    let code = String((input && input.code) || '').trim().toUpperCase();
    if (code) {
      if (!/^[A-Z0-9]{4,16}$/.test(code)) return { ok: false, code: 'VALIDATION', msg: '官方码格式不正确（4-16 位大写字母或数字）。' };
      if (store.codes[code]) return { ok: false, code: 'CODE_EXISTS', msg: '该邀请码已存在。' };
    } else code = genCode();
    const rec = {
      code, owner: null, official: true, countAs,
      beneficiary: (input && input.beneficiary) ? String(input.beneficiary).trim().toLowerCase() : null,
      note: (input && input.note) ? String(input.note).slice(0, 200) : null,
      createdAt: now, disabledAt: null,
      expiresAt: (input && Number.isFinite(input.expiresAt)) ? input.expiresAt : null,
      createdBy: actor || 'admin',
    };
    store.codes[code] = rec;
    audit({ ev: 'official-code-created', code, countAs, beneficiary: rec.beneficiary, by: rec.createdBy }, now);
    save();
    return { ok: true, officialCode: publicCode(rec) };
  }
  function disableOfficialCode(code, now, actor) {
    const g = guard(); if (g) return g;
    const rec = store.codes[String(code || '').trim().toUpperCase()];
    if (!rec || !rec.official) return { ok: false, code: 'NOT_FOUND', msg: '官方邀请码不存在。' };
    if (!rec.disabledAt) {
      rec.disabledAt = now;
      audit({ ev: 'official-code-disabled', code: rec.code, by: actor || 'admin' }, now);
      save();
    }
    return { ok: true, officialCode: publicCode(rec) };
  }
  function publicCode(rec) {
    const c = store.counters[rec.official ? ('official:' + rec.code) : rec.owner] || { normal: 0, founder: 0 };
    return {
      code: rec.code, official: !!rec.official, owner: rec.owner, countAs: rec.countAs,
      beneficiary: rec.beneficiary, note: rec.note, createdAt: rec.createdAt,
      disabledAt: rec.disabledAt, expiresAt: rec.expiresAt,
      counts: { normal: c.normal, founder: c.founder },
    };
  }
  function listOfficialCodes() {
    return Object.values(store.codes).filter((r) => r.official)
      .sort((a, b) => b.createdAt - a.createdAt).map(publicCode);
  }

  // ---------- 绑定邀请关系 ----------
  // 注册时绑定与注册后 24 小时补填同一入口；已确认关系不得自行覆盖。
  // 防刷信号（同设备/同 IP 于邀请人、设备已被其他账号注册）只把关系
  // 置 pending_review 进每日三轮审核，不凭算法直接处罚（合同第八章）。
  function bindInvite(input, now) {
    const g = guard(); if (g) return g;
    const invitee = String((input && input.invitee) || '').trim().toLowerCase();
    const code = String((input && input.code) || '').trim().toUpperCase();
    if (!invitee || !code) return { ok: false, code: 'VALIDATION', msg: '请输入邀请码。' };
    const st = activity(now);
    if (st.state !== 'open') return endedReply(now);
    const rec = store.codes[code];
    if (!rec || rec.disabledAt || (rec.expiresAt && rec.expiresAt <= now)) {
      return { ok: false, code: 'CODE_INVALID', msg: '邀请码无效或已停用，请核对后重试。' };
    }
    if (rec.owner && rec.owner === invitee) return { ok: false, code: 'SELF_INVITE', msg: '不能填写自己的邀请码。' };
    if (store.relationByInvitee[invitee]) {
      return { ok: false, code: 'ALREADY_BOUND', msg: '您已绑定邀请关系，不能重复填写。' };
    }
    const acct = lic.state && lic.state().accounts ? lic.state().accounts[invitee] : null;
    const registeredAt = (input && Number.isFinite(input.registeredAt)) ? input.registeredAt
      : (acct && acct.createdAt) ? acct.createdAt : null;
    if (registeredAt !== null) {
      const bf = G.canBackfillInvite(registeredAt, now, false);
      if (!bf.ok) {
        return { ok: false, code: bf.code, msg: bf.code === 'ACTIVITY_ENDED' ? G.ENDED_TEXT : '邀请码补填已超过注册后 24 小时，无法再绑定。' };
      }
    }
    const signals = [];
    if (input && input.sameDeviceAsInviter) signals.push('same-device-as-inviter');
    if (input && input.sameIpAsInviter) signals.push('same-ip-as-inviter');
    if (input && input.deviceSeenForOtherAccount) signals.push('device-seen-other-account');
    const relation = {
      id: 'rel_' + crypto.randomBytes(8).toString('hex'),
      seq: ++store.seq,
      code, official: !!rec.official, countAs: rec.countAs,
      inviter: rec.official ? rec.beneficiary : rec.owner,
      invitee, boundAt: now, registeredAt,
      status: signals.length ? 'pending_review' : 'bound',
      signals, effectiveAt: null, effectiveEvidence: null,
      nNormal: null, nFounder: null, rewards: [], invalidatedAt: null, invalidReason: null,
    };
    store.relations[relation.id] = relation;
    store.relationByInvitee[invitee] = relation.id;
    audit({ ev: 'bound', relationId: relation.id, invitee, code, official: relation.official, status: relation.status, signals }, now);
    save();
    if (relation.status === 'pending_review') {
      try { enqueueReview('growth', relation.id, { kind: 'relation-review', invitee, code, signals }); } catch (e) {}
    }
    return { ok: true, relation: publicRelation(relation), pendingReview: relation.status === 'pending_review' };
  }
  function publicRelation(r) {
    return {
      id: r.id, code: r.code, official: r.official, inviter: r.inviter, invitee: r.invitee,
      boundAt: r.boundAt, status: r.status, effectiveAt: r.effectiveAt,
      nNormal: r.nNormal, nFounder: r.nFounder,
      rewards: (r.rewards || []).map((x) => ({ kind: x.kind, to: x.to, days: x.days, status: x.status })),
    };
  }

  // ---------- 有效邀请确认 + 发奖阶梯 ----------
  // 可信体验事件（首次设备绑定/登录等，定义待规则确认）或审核通过后
  // 调用。名次在此刻按计数器稳定分配；奖励逐笔幂等落账，失败留
  // pending 由 settlePendingRewards 重试，绝不重复发。
  function confirmEffective(invitee, evidence, now, actor) {
    const g = guard(); if (g) return g;
    const relId = store.relationByInvitee[String(invitee || '').trim().toLowerCase()];
    const rel = relId ? store.relations[relId] : null;
    if (!rel) return { ok: false, code: 'NO_RELATION' };
    if (rel.status === 'effective') return { ok: true, duplicated: true, relation: publicRelation(rel) };
    if (rel.status === 'invalid') return { ok: false, code: 'RELATION_INVALID', msg: '该邀请关系已被判定无效。' };
    if (rel.status === 'pending_review' && !(actor && actor.reviewApproved)) {
      return { ok: false, code: 'PENDING_REVIEW', msg: '该邀请关系正在审核中，审核通过后计入有效邀请。' };
    }
    // 新资格事实形成截止：截止后不再新增有效体验计入活动（合同第一/二章）；
    // 截止前已形成的事实经售后核实走 confirmHistoricalEffective，不走此路。
    if (now >= G.ACTIVITY_END_EXCLUSIVE_MS) return endedReply(now);
    if (!isLaunched()) return endedReply(now);
    return settleEffective(rel, evidence, now, actor);
  }
  function settleEffective(rel, evidence, now, actor) {
    const bucket = bucketOf(rel);
    const c = counter(bucket);
    const countsNormal = rel.countAs === 'user' || rel.countAs === 'normal' || rel.countAs === 'both';
    const countsFounder = rel.countAs === 'user' || rel.countAs === 'founder' || rel.countAs === 'both';
    if (countsNormal) rel.nNormal = ++c.normal;
    if (countsFounder) rel.nFounder = ++c.founder;
    const nPrimary = countsFounder ? rel.nFounder : (countsNormal ? rel.nNormal : (c.founder + c.normal + 1));
    const reward = G.inviteReward(nPrimary, { officialCountAs: rel.official ? rel.countAs : 'user' });
    // 双计数维度分离时阶梯 Pro 按普通计数名次判（第 10/20 名），与判定核心单维口径对齐
    let inviterProDays = reward.inviterProDays;
    if (countsNormal && (rel.nNormal === 10 || rel.nNormal === 20)) inviterProDays = 10;
    else if (countsNormal && rel.nNormal !== 10 && rel.nNormal !== 20 && rel.countAs !== 'user') inviterProDays = 0;
    rel.status = 'effective';
    rel.effectiveAt = now;
    rel.effectiveEvidence = String(evidence || 'experience');
    rel.rewards = [];
    const beneficiary = rel.inviter; // 官方码可为空（无受益人只发被邀请人奖励）
    if (reward.inviteeExtraNormalDays > 0) {
      rel.rewards.push({ kind: 'invitee-normal', to: rel.invitee, days: reward.inviteeExtraNormalDays, grantId: 'growth:' + rel.id + ':invitee-normal', status: 'pending' });
    }
    if (beneficiary && reward.inviterNormalDays > 0) {
      rel.rewards.push({ kind: 'inviter-normal', to: beneficiary, days: reward.inviterNormalDays, grantId: 'growth:' + rel.id + ':inviter-normal', status: 'pending' });
    }
    if (beneficiary && inviterProDays > 0) {
      rel.rewards.push({ kind: 'inviter-pro', to: beneficiary, days: inviterProDays, grantId: 'growth:' + rel.id + ':inviter-pro', status: 'pending' });
    }
    audit({ ev: 'effective', relationId: rel.id, invitee: rel.invitee, inviter: rel.inviter, nNormal: rel.nNormal, nFounder: rel.nFounder, evidence: rel.effectiveEvidence, by: (actor && actor.name) || 'system' }, now);
    // 排名、待发流水、80 人手领资格及装扮必须同时持久化；之后才通知
    // 审核和尝试发奖励。中途停止时，重试不会只有排名而遗失领取资格。
    let eligibility = null;
    if (beneficiary && reward.permanentProEligible && countsFounder) {
      eligibility = grantEligibility(beneficiary, rel, now);
    }
    save();
    if (eligibility) notifyEligibility(beneficiary);
    const settled = settleRewards(rel, now);
    save();
    return { ok: true, relation: publicRelation(rel), rewards: settled, eligibility };
  }
  function settleRewards(rel, now) {
    const out = [];
    for (const r of rel.rewards || []) {
      if (r.status === 'granted' || r.status === 'revoked') { out.push(r); continue; }
      try {
        if (r.kind === 'inviter-pro') lic.grantProDays(r.to, r.days, 'invite', now, { grantId: r.grantId, actor: 'growth' });
        else lic.grantNormalDays(r.to, r.days, 'invite', now, { grantId: r.grantId, actor: 'growth' });
        r.status = 'granted'; r.grantedAt = now; delete r.error;
      } catch (e) {
        r.status = 'pending'; r.error = String((e && e.message) || e).slice(0, 200);
        log({ ev: 'growth-reward-settle-failed', relationId: rel.id, grantId: r.grantId, err: r.error });
      }
      out.push(r);
    }
    return out;
  }
  // 补发全部 pending 奖励（故障恢复/对账时调用，幂等）
  function settlePendingRewards(now) {
    const g = guard(); if (g) return g;
    let granted = 0, pending = 0;
    for (const rel of Object.values(store.relations)) {
      if (rel.status !== 'effective') continue;
      for (const r of settleRewards(rel, now)) {
        if (r.status === 'granted') granted++;
        else if (r.status === 'pending') pending++;
      }
    }
    save();
    return { ok: true, granted, pending };
  }
  function grantEligibility(username, rel, now) {
    let e = store.eligibility[username];
    if (!e) {
      e = {
        username, eligibleAt: now, deadlineMs: now + G.PERMANENT_PRO_CLAIM_WINDOW_MS,
        status: 'eligible', claimedAt: null, finalReview: null, relationId: rel ? rel.id : null,
      };
      store.eligibility[username] = e;
      audit({ ev: 'permanent-pro-eligible', username, relationId: e.relationId, deadlineMs: e.deadlineMs }, now);
    }
    if (!store.badges[username]) {
      store.badges[username] = {
        type: 'founder-plaque', certificateId: 'QF-FOUNDER-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
        grantedAt: now, displayOptIn: false,
      };
      audit({ ev: 'founder-badge-granted', username, certificateId: store.badges[username].certificateId }, now);
    }
    return e;
  }
  function notifyEligibility(username) {
    try { enqueueReview('growth', 'eligibility:' + username, { kind: 'permanent-pro-eligibility', username }); } catch (err) {}
  }

  // ---------- 永久 Pro 手动领取 + 终审 ----------
  function claimPermanentPro(username, now) {
    const g = guard(); if (g) return g;
    const e = store.eligibility[username];
    if (!e) return { ok: false, code: 'NOT_ELIGIBLE', msg: '您暂未取得永久 Pro 领取资格。' };
    const grantId = 'growth:permanent:' + username;
    const matchedGrant = () => {
      const p = lic.state().accounts[username]?.permanentPro;
      return p?.status === 'active' && p.source === 'invite' && p.grantId === grantId ? p : null;
    };
    const mismatch = { ok: false, code: 'PERMANENT_GRANT_MISMATCH', msg: '未能核对该活动的永久 Pro 发放记录，请联系人工核对。' };
    if (e.status === 'claimed') return matchedGrant()
      ? { ok: true, duplicated: true, msg: '永久 Pro 已领取。', finalReview: e.finalReview }
      : mismatch;
    if (e.status === 'revoked') return { ok: false, code: 'ELIGIBILITY_REVOKED', msg: '该领取资格已被撤销，如有异议可提交申诉。' };
    const claim = G.permanentProClaim(e.eligibleAt, now);
    // 两账之间中断：仅回填原领取窗口内已落账的这笔手领，不延长资格、
    // 不在窗口外重发权益。终审时间线保留许可账的真实领取时刻。
    const prior = matchedGrant();
    const extended = e.status === 'eligible-extended';
    const deadline = extended ? e.extendedDeadlineMs : claim.deadlineMs;
    if (!Number.isFinite(deadline) || !Number.isFinite(e.eligibleAt) || !Number.isFinite(now) ||
        now < e.eligibleAt || (prior && (!Number.isFinite(prior.at) || prior.at < e.eligibleAt ||
          prior.at > deadline || prior.at > now))) return mismatch;
    if (!prior && !claim.claimable && !extended) {
      e.status = 'expired'; save();
      return { ok: false, code: 'CLAIM_WINDOW_CLOSED', msg: '永久 Pro 领取期限（30 天）已过，可通过售后申诉说明情况。', deadlineMs: e.deadlineMs };
    }
    if (!prior && extended && now > deadline) {
      e.status = 'expired'; save();
      return { ok: false, code: 'CLAIM_WINDOW_CLOSED', msg: '永久 Pro 补救领取期限已过。', deadlineMs: e.extendedDeadlineMs };
    }
    // 跨活动截止的剩余领取期限仅走历史资格售后履行（合同第二/三章）：
    // 资格在截止前形成者，截止后仍可在此领取（售后履行面），不重开活动。
    // 许可服务对任何既有永久 Pro 都可返回 duplicated；只认同账号、
    // 同来源和同活动流水，不能让独立授予的权益进入本活动终审。
    try {
      if (!prior) {
        const granted = lic.grantPermanentPro(username, 'invite', now, { grantId, actor: 'growth-claim' });
        if (granted?.permanent !== true || matchedGrant()?.at !== now) return mismatch;
      }
      e.status = 'claimed'; e.claimedAt = prior ? prior.at : now; e.finalReview = 'pending';
      audit({ ev: 'permanent-pro-claimed', username, duplicated: !!prior }, now);
      save();
    } catch (_) {
      return { ok: false, code: 'CLAIM_UNCONFIRMED', msg: '领取结果暂未确认，请先核对活动记录和会员权益。' };
    }
    try { enqueueReview('growth', 'final-review:' + username, { kind: 'permanent-pro-final-review', username, claimedAt: e.claimedAt }); } catch (err) {}
    return { ok: true, permanent: true, finalReview: 'pending', msg: '永久 Pro 已领取生效，终审进行中。' };
  }
  // 终审（重大处罚/永久 Pro 终审须独立管理主体，合同第八章）：管理面调用。
  // approve 关闭终审；revoke 须走纠错案件语义（reason 必填），只撤永久
  // Pro 本身并恢复保全限期权益，不删其他合法权益。
  function decideFinalReview(username, decision, reason, now, actor) {
    const g = guard(); if (g) return g;
    const e = store.eligibility[username];
    if (!e || e.status !== 'claimed' || e.finalReview !== 'pending') {
      return { ok: false, code: 'NO_PENDING_FINAL_REVIEW', msg: '没有待终审的永久 Pro 领取。' };
    }
    if (decision === 'approve') {
      e.finalReview = 'approved'; e.finalReviewedAt = now; e.finalReviewedBy = actor || 'admin';
      audit({ ev: 'permanent-pro-final-approved', username, by: e.finalReviewedBy }, now);
      save();
      return { ok: true, finalReview: 'approved' };
    }
    if (decision === 'revoke') {
      if (!String(reason || '').trim()) return { ok: false, code: 'VALIDATION', msg: '撤销须写明纠错事由。' };
      // The activity review may touch only this activity's grant, never an independent entitlement.
      const out = lic.revokePermanentPro(username, String(reason).slice(0, 500), now, {
        actor: actor || 'admin', expectedGrantId: 'growth:permanent:' + username,
      });
      if (!out.ok) return { ok: false, code: out.code, msg: '无法核对该活动发放的永久 Pro，终审仍待处理，未更改权益。' };
      e.finalReview = 'revoked'; e.status = 'revoked'; e.finalReviewedAt = now; e.finalReviewedBy = actor || 'admin';
      audit({ ev: 'permanent-pro-final-revoked', username, reason: String(reason).slice(0, 200), by: e.finalReviewedBy }, now);
      save();
      return { ok: true, finalReview: 'revoked', restored: out };
    }
    return { ok: false, code: 'VALIDATION', msg: '终审结论不正确。' };
  }

  // ---------- 防刷处罚 / 关系判定（审核面调用） ----------
  // reviewRelation: approve（pending_review→计有效）| invalidate（判无效，
  // 回收对应奖励）| penalize-inviter（暂停/禁止邀请人活动资格）。
  // 无辜被邀请人奖励默认不回收；inviteeFraud=true 才回收其额外奖励。
  function reviewRelation(relationId, action, input, now, actor) {
    const g = guard(); if (g) return g;
    const rel = store.relations[relationId];
    if (!rel) return { ok: false, code: 'NOT_FOUND', msg: '邀请关系不存在。' };
    const opts = input || {};
    if (action === 'approve') {
      if (rel.status !== 'pending_review' && rel.status !== 'bound') {
        return { ok: false, code: 'ALREADY_DECIDED', msg: '该邀请关系已判定。' };
      }
      rel.status = 'bound';
      audit({ ev: 'relation-review-approved', relationId, by: actor || 'admin' }, now);
      save();
      return confirmEffective(rel.invitee, 'review-approved', now, { reviewApproved: true, name: actor || 'admin' });
    }
    if (action === 'invalidate') {
      if (rel.status === 'invalid') return { ok: true, duplicated: true };
      const reason = String(opts.reason || 'fraud').slice(0, 500);
      const revoked = [];
      for (const r of rel.rewards || []) {
        if (r.status !== 'granted') { r.status = 'revoked'; continue; }
        const isInviteeReward = r.kind === 'invitee-normal';
        if (isInviteeReward && !opts.inviteeFraud) continue; // 无辜新用户奖励不自动撤销
        const out = lic.revokeDaysGrant(r.to, r.grantId, now, { reason: 'growth-relation-invalid:' + reason, actor: actor || 'admin' });
        r.status = 'revoked'; r.revokedAt = now;
        revoked.push({ grantId: r.grantId, ok: !!out.ok, unrecoverableDays: out.unrecoverableDays || 0 });
      }
      rel.status = 'invalid'; rel.invalidatedAt = now; rel.invalidReason = reason;
      audit({ ev: 'relation-invalidated', relationId, reason, inviteeFraud: !!opts.inviteeFraud, revoked, by: actor || 'admin' }, now);
      save();
      return { ok: true, relation: publicRelation(rel), revoked };
    }
    if (action === 'penalize-inviter') {
      const target = rel.inviter;
      if (!target) return { ok: false, code: 'NO_INVITER', msg: '官方码无邀请人受益主体。' };
      return penalize(target, opts, now, actor);
    }
    return { ok: false, code: 'VALIDATION', msg: '审核动作不正确。' };
  }
  // 处罚：暂停活动资格 N 天或永久禁止参加活动。永久封禁账号本身不在
  // 此处（算法评分不得触发永封，合同第八章），只限活动资格。
  function penalize(username, input, now, actor) {
    const g = guard(); if (g) return g;
    const opts = input || {};
    let p = store.penalties[username];
    if (!p) p = store.penalties[username] = { activitySuspendedUntil: null, activityBanned: false, offenses: 0, history: [] };
    p.offenses += 1;
    const reason = String(opts.reason || 'activity-abuse').slice(0, 500);
    if (opts.permanent) p.activityBanned = true;
    else {
      const days = Number.isFinite(opts.suspendDays) ? Math.max(1, Math.min(365, opts.suspendDays)) : 30;
      p.activitySuspendedUntil = Math.max(p.activitySuspendedUntil || 0, now + days * 86400000);
    }
    p.history.push({ at: now, reason, permanent: !!opts.permanent, by: actor || 'admin' });
    audit({ ev: 'penalized', username, reason, permanent: !!opts.permanent, offenses: p.offenses, by: actor || 'admin' }, now);
    save();
    return { ok: true, penalty: { offenses: p.offenses, activityBanned: p.activityBanned, activitySuspendedUntil: p.activitySuspendedUntil } };
  }
  function liftPenalty(username, now, actor) {
    const g = guard(); if (g) return g;
    const p = store.penalties[username];
    if (!p) return { ok: true, duplicated: true };
    p.activityBanned = false; p.activitySuspendedUntil = null;
    p.history.push({ at: now, reason: 'lifted', by: actor || 'admin' });
    audit({ ev: 'penalty-lifted', username, by: actor || 'admin' }, now);
    save();
    return { ok: true };
  }

  // ---------- 纪念装扮（合同第九章：非新会员等级、无功能特权） ----------
  function setBadgeDisplay(username, optIn, now) {
    const g = guard(); if (g) return g;
    const b = store.badges[username];
    if (!b) return { ok: false, code: 'NO_BADGE', msg: '暂无创始者纪念装扮。' };
    b.displayOptIn = optIn === true;
    audit({ ev: 'badge-display', username, displayOptIn: b.displayOptIn }, now);
    save();
    return { ok: true, badge: Object.assign({}, b) };
  }

  // ---------- 故障补救 / 售后（合同第二/十章） ----------
  // 活动结束后售后继续处理截止前合法责任；不重开活动、不虚构时间戳、
  // 不凭投诉任意加人数。补救动作须管理面裁决并独立留痕。
  function createCase(username, input, now) {
    const g = guard(); if (g) return g;
    const type = String((input && input.type) || '');
    if (!CASE_TYPES.includes(type)) return { ok: false, code: 'VALIDATION', msg: '售后类型不正确。' };
    const desc = String((input && input.desc) || '').trim().slice(0, 1000);
    if (!desc) return { ok: false, code: 'VALIDATION', msg: '请说明情况。' };
    const factAt = (input && Number.isFinite(input.factAt)) ? input.factAt : null;
    const c = {
      id: 'case_' + crypto.randomBytes(8).toString('hex'), username, type, desc, factAt,
      status: 'pending', createdAt: now, decidedAt: null, decidedBy: null, remedy: null,
    };
    store.cases[c.id] = c;
    audit({ ev: 'case-created', caseId: c.id, username, type, factAt }, now);
    save();
    try { enqueueReview('growth', c.id, { kind: 'after-sales', username, type }); } catch (e) {}
    return { ok: true, case: publicCase(c) };
  }
  function publicCase(c) {
    return { id: c.id, username: c.username, type: c.type, desc: c.desc, factAt: c.factAt, status: c.status, createdAt: c.createdAt, decidedAt: c.decidedAt, remedy: c.remedy };
  }
  // 裁决补救 remedy 动作（可组合）：
  //  extendClaimDays: 平台责任致领取窗内无法办理→延长领取期限
  //  restoreEligibility: 截止前实际达标经核实→恢复领取资格（新 30 天窗）
  //  grantNormalDays/grantProDays: 补发确切平台责任下漏发的奖励（幂等）
  //  confirmHistoricalRelation: 截止前已形成有效事实、审核积压→按历史事实计有效
  function decideCase(caseId, decision, remedy, now, actor) {
    const g = guard(); if (g) return g;
    const c = store.cases[caseId];
    if (!c) return { ok: false, code: 'NOT_FOUND', msg: '售后案件不存在。' };
    if (c.status !== 'pending') return { ok: false, code: 'ALREADY_DECIDED', msg: '该案件已处理。' };
    if (decision === 'reject') {
      c.status = 'rejected'; c.decidedAt = now; c.decidedBy = actor || 'admin';
      audit({ ev: 'case-rejected', caseId, by: c.decidedBy }, now);
      save();
      return { ok: true, case: publicCase(c) };
    }
    if (decision !== 'approve') return { ok: false, code: 'VALIDATION', msg: '裁决结论不正确。' };
    const r = remedy || {};
    const applied = {};
    if (r.confirmHistoricalRelation) {
      const relId = store.relationByInvitee[c.username];
      const rel = relId ? store.relations[relId] : null;
      if (!rel) return { ok: false, code: 'NO_RELATION', msg: '该用户无邀请关系可核实。' };
      if (rel.status === 'effective') applied.confirmHistoricalRelation = 'already-effective';
      else if (rel.status === 'invalid') return { ok: false, code: 'RELATION_INVALID', msg: '关系已判无效，须先走纠错。' };
      else {
        // 历史事实须在截止前形成（factAt 或绑定时间），不虚构截止前参与
        const factAt = c.factAt || rel.boundAt;
        if (factAt >= G.ACTIVITY_END_EXCLUSIVE_MS) {
          return { ok: false, code: 'FACT_AFTER_END', msg: '事实发生在活动截止后，不能计入已结束活动。' };
        }
        rel.status = 'bound';
        const out = settleEffective(rel, 'historical-after-sales', now, { name: actor || 'admin' });
        applied.confirmHistoricalRelation = out.ok ? 'effective' : out.code;
      }
    }
    if (r.restoreEligibility) {
      const rel = Object.values(store.relations).find((x) => x.inviter === c.username && x.nFounder === 80 && x.status === 'effective');
      if (!rel && !store.eligibility[c.username]) {
        return { ok: false, code: 'NOT_REACHED_80', msg: '未核实到截止前实际达标（80 名有效邀请）事实。' };
      }
      const e = grantEligibility(c.username, rel || null, now);
      e.status = 'eligible-extended';
      e.extendedDeadlineMs = now + G.PERMANENT_PRO_CLAIM_WINDOW_MS;
      applied.restoreEligibility = { extendedDeadlineMs: e.extendedDeadlineMs };
    }
    if (Number.isFinite(r.extendClaimDays) && r.extendClaimDays > 0) {
      const e = store.eligibility[c.username];
      if (!e) return { ok: false, code: 'NOT_ELIGIBLE', msg: '无领取资格可延长。' };
      const base = Math.max(now, e.extendedDeadlineMs || e.deadlineMs || now);
      e.extendedDeadlineMs = base + Math.min(90, r.extendClaimDays) * 86400000;
      if (e.status === 'expired' || e.status === 'eligible') e.status = 'eligible-extended';
      applied.extendClaimDays = { extendedDeadlineMs: e.extendedDeadlineMs };
    }
    if (Number.isFinite(r.grantNormalDays) && r.grantNormalDays > 0) {
      lic.grantNormalDays(c.username, r.grantNormalDays, 'invite', now, { grantId: 'growth:case:' + c.id + ':normal', actor: 'growth-after-sales' });
      applied.grantNormalDays = r.grantNormalDays;
    }
    if (Number.isFinite(r.grantProDays) && r.grantProDays > 0) {
      lic.grantProDays(c.username, r.grantProDays, 'invite', now, { grantId: 'growth:case:' + c.id + ':pro', actor: 'growth-after-sales' });
      applied.grantProDays = r.grantProDays;
    }
    c.status = 'approved'; c.decidedAt = now; c.decidedBy = actor || 'admin'; c.remedy = applied;
    audit({ ev: 'case-approved', caseId, username: c.username, remedy: applied, by: c.decidedBy }, now);
    save();
    if (applied.restoreEligibility) notifyEligibility(c.username);
    return { ok: true, case: publicCase(c), applied };
  }

  // ---------- 用户视图 / 管理总览 ----------
  function eligibilityView(e, now) {
    if (!e) return null;
    const ordinary = e.status === 'eligible', extended = e.status === 'eligible-extended';
    const window = G.permanentProClaim(e.eligibleAt, now);
    // 普通资格只认原 30 天窗；售后延长必须有独立截止日。终态仍展示历史记录。
    let deadlineMs = e.extendedDeadlineMs || e.deadlineMs;
    if (ordinary) deadlineMs = e.deadlineMs === window.deadlineMs ? window.deadlineMs : null;
    if (extended) deadlineMs = e.extendedDeadlineMs;
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > 8640000000000000 ||
        ((ordinary || extended) && (!window.eligible || deadlineMs < e.eligibleAt))) deadlineMs = null;
    return {
      status: e.status, eligibleAt: e.eligibleAt, deadlineMs, claimedAt: e.claimedAt, finalReview: e.finalReview,
      // 资格窗口与活动入口分开。截止后仍能履行已取得的资格，不在查询中补发或改状态。
      claimable: deadlineMs !== null && (ordinary ? window.claimable :
        extended && now >= e.eligibleAt && now <= deadlineMs),
    };
  }
  function viewOf(username, now) {
    const g = guard(); if (g) return g;
    const st = activity(now);
    const code = store.codeByOwner[username] || null;
    const c = store.counters[username] || { normal: 0, founder: 0 };
    const relId = store.relationByInvitee[username];
    const myRelation = relId ? publicRelation(store.relations[relId]) : null;
    const invited = Object.values(store.relations)
      .filter((r) => r.inviter === username && !r.official)
      .sort((a, b) => a.boundAt - b.boundAt)
      .map((r) => ({ invitee: r.invitee, status: r.status, boundAt: r.boundAt, effectiveAt: r.effectiveAt, nNormal: r.nNormal, nFounder: r.nFounder }));
    // 个人索引本身不是可推广回执。与绑定入口一样，停用和到期（含当刻）均不展示。
    const rec = typeof code === 'string' && code.trim() ? store.codes[code] : null;
    const visible = st.state === 'open' && rec && rec.owner === username && rec.official === false &&
      rec.code === code && Number.isFinite(rec.createdAt) && rec.createdAt > 0 && rec.createdAt <= now &&
      rec.disabledAt == null && (rec.expiresAt == null || (Number.isFinite(rec.expiresAt) && rec.expiresAt > now));
    return {
      ok: true, activity: st,
      // 未上线/已结束：不展示邀请码与推广面（入口关闭口径）；已有记录与
      // 售后进度仍可查（合同第四章第 3 点、第二章）。
      code: visible ? code : null,
      promotable: !!visible && Number.isSafeInteger(c.founder) && c.founder >= 0 && c.founder < 80 && !activityRestricted(username, now),
      counts: { normal: c.normal, founder: c.founder },
      myRelation, invited,
      eligibility: eligibilityView(store.eligibility[username], now),
      badge: store.badges[username] ? Object.assign({}, store.badges[username]) : null,
      penalty: penaltyOf(username) ? {
        offenses: penaltyOf(username).offenses,
        activityBanned: !!penaltyOf(username).activityBanned,
        activitySuspendedUntil: penaltyOf(username).activitySuspendedUntil,
      } : null,
      cases: Object.values(store.cases).filter((x) => x.username === username)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 20).map(publicCase),
    };
  }
  function adminOverview(now) {
    const g = guard(); if (g) return g;
    const relations = Object.values(store.relations);
    return {
      ok: true, activity: activity(now), launched: isLaunched(),
      codes: Object.keys(store.codes).length,
      officialCodes: listOfficialCodes(),
      relations: {
        total: relations.length,
        bound: relations.filter((r) => r.status === 'bound').length,
        pendingReview: relations.filter((r) => r.status === 'pending_review').length,
        effective: relations.filter((r) => r.status === 'effective').length,
        invalid: relations.filter((r) => r.status === 'invalid').length,
      },
      pendingReviewRelations: relations.filter((r) => r.status === 'pending_review').map(publicRelation),
      eligibility: Object.values(store.eligibility).map((e) => ({
        username: e.username, status: e.status, eligibleAt: e.eligibleAt,
        deadlineMs: e.extendedDeadlineMs || e.deadlineMs, claimedAt: e.claimedAt, finalReview: e.finalReview,
      })),
      pendingCases: Object.values(store.cases).filter((c) => c.status === 'pending').map(publicCase),
      penalties: Object.entries(store.penalties).map(([username, p]) => ({
        username, offenses: p.offenses, activityBanned: !!p.activityBanned, activitySuspendedUntil: p.activitySuspendedUntil,
      })),
    };
  }

  return {
    availabilityError: guard, activity, ensureInviteCode, createOfficialCode, disableOfficialCode, listOfficialCodes,
    bindInvite, confirmEffective, settlePendingRewards,
    claimPermanentPro, decideFinalReview, reviewRelation, penalize, liftPenalty,
    setBadgeDisplay, createCase, decideCase, viewOf, adminOverview,
    _store: () => store, _unavailable: () => unavailable,
  };
}

module.exports = { createGrowthLedger, OFFICIAL_COUNT_AS, CASE_TYPES };
