'use strict';
/*
 * G3 许可关闭事务 —— 隔离骨架（批 4 入树但不接线：unbind/void 保持
 * unavailable、冻结模块不改，未部署、不开生产注销开关）
 *
 * 背景：注销审计 G3 —— 冻结许可模块（candidate 分支 license-core.js，
 * sha256 fad27abe…）没有完整的注销关闭事务；普通 reclaimAccountKeys 只收
 * 钥匙，保留 Pro（含永久 Pro 与保全的限期余额）、账户行、历史与设备反向
 * 归属。本骨架按审计建议接口 closeLicenseAccount(subject, operationId)
 * 在临时目录夹具上实现事务语义，供站长批准冻结模块独立变更后照此落码。
 *
 * 边界（与现行代码对齐，只读核对 2026-12-30）：
 * - 不 import 真冻结件、不改其行为；夹具形状镜像 defaultState() 与
 *   points.json（{users, devices, deviceDays}），常量均为本地复刻并注明。
 * - regLedger 归 G4（clear-registration）、bans/freeze 归 G5、
 *   orders/grantsByOrder/audit 历史去关联归 G8（detach-retained）：
 *   本事务不碰，只在回执里报残留计数，零残留判据不含这四类。
 * - subject = 不可复用注册代次（G2 权威签发）。现行 accounts 行没有
 *   subject 字段 —— 落码时须在冻结模块内新增（见 G3.md 改动点清单）。
 *   夹具账户行带 subject 字段模拟落码后形态。
 * - username 永远不能充当 subject：同名重注册的新代次 subject 不同，
 *   旧 operation 拿旧 subject 来关新行必须被拒（SUBJECT_MISMATCH）。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validId = (s) => typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s;

function fail(code, extra) {
  return Object.assign({ ok: false, code, noEffect: true }, extra || {});
}

// 坏库 fail-closed：文件缺失、JSON 坏、version 不符、顶层形状不对，
// 一律拒绝且绝不覆盖原文件（与审计 LICENSE_STATE_UNAVAILABLE 口径一致）。
function loadStore(file, validate) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch { return { error: 'LICENSE_STATE_UNAVAILABLE' }; }
  let v;
  try { v = JSON.parse(raw); } catch { return { error: 'LICENSE_STATE_UNAVAILABLE' }; }
  if (!validate(v)) return { error: 'LICENSE_STATE_UNAVAILABLE' };
  return { raw, value: v };
}
const validLicenseState = (v) => isMap(v) && v.version === 1 &&
  isMap(v.accounts) && isMap(v.keys) && isMap(v.keyStrHashes) &&
  Array.isArray(v.bans) && isMap(v.deviceAccounts) && Array.isArray(v.transfers);
const validPointsState = (v) => isMap(v) && isMap(v.users);

function atomicWrite(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/*
 * createLicenseClose({ dir, now, hooks })
 *   dir:   夹具目录，内含 state.json（许可）与 points.json（积分）
 *   now:   时钟注入（默认 Date.now）
 *   hooks: 仅供自测注入失败 { failPointsWrite, failRollback }，生产落码删除
 * 返回 { closeLicenseAccount, reconcile, verifyZeroResidue, idempotent:true }
 * idempotent=true 是给注销 journal 的声明：崩溃在副作用与回执之间时，
 * journal 允许同 operationId 安全重跑（见 account-deletion-journal.cjs）。
 */
function createLicenseClose(opts) {
  const dir = opts && opts.dir;
  if (!dir) throw new Error('dir-required');
  const now = (opts && opts.now) || (() => Date.now());
  const hooks = (opts && opts.hooks) || {};
  const licenseFile = path.join(dir, 'state.json');
  const pointsFile = path.join(dir, 'points.json');

  // 读回零残留判据（不含 G4 regLedger / G5 bans / G8 orders·audit）：
  // 账户行、名下钥匙、钥串哈希、转赠、设备反向归属、bindAbuse、
  // 积分行、积分设备映射，任一残留即不为零。
  function residueOf(state, points, username, keyIds) {
    const r = {
      accountRow: Object.hasOwn(state.accounts, username) ? 1 : 0,
      keys: Object.values(state.keys).filter((k) => k && k.username === username).length,
      keyStrHashes: Object.values(state.keyStrHashes).filter((id) => keyIds.includes(id)).length,
      transfers: state.transfers.filter((t) => t && (t.from === username || t.to === username)).length,
      deviceReverse: Object.values(state.deviceAccounts)
        .filter((d) => d && Array.isArray(d.accounts) && d.accounts.includes(username)).length,
      bindAbuse: isMap(state.bindAbuse) && Object.hasOwn(state.bindAbuse, username) ? 1 : 0,
      pointsRow: Object.hasOwn(points.users, username) ? 1 : 0,
      pointsDevice: isMap(points.devices) && Object.hasOwn(points.devices, username) ? 1 : 0,
    };
    r.total = Object.values(r).reduce((a, b) => a + b, 0);
    return r;
  }

  function verifyZeroResidue(username, keyIds) {
    const lic = loadStore(licenseFile, validLicenseState);
    const pts = loadStore(pointsFile, validPointsState);
    if (lic.error || pts.error) return { ok: false, code: 'LICENSE_STATE_UNAVAILABLE' };
    const residue = residueOf(lic.value, pts.value, username, keyIds || []);
    return { ok: residue.total === 0, residue };
  }

  // journal reconcile：副作用已落、回执未提交时，凭墓碑核对是否已应用。
  function reconcile(username, ctx) {
    const lic = loadStore(licenseFile, validLicenseState);
    if (lic.error || !ctx || !validId(ctx.subject)) return null;
    const tomb = isMap(lic.value.closedSubjects)
      ? lic.value.closedSubjects[sha256(ctx.subject)] : null;
    return {
      idempotencyKey: ctx.idempotencyKey,
      applied: !!(tomb && tomb.operationId === ctx.operationId),
    };
  }

  /*
   * closeLicenseAccount({ username, subject, operationId })
   * 关闭顺序（单事务、两文件、失败整单回滚或诚实报部分失败）：
   *  1 校验入参 → 2 载入并校验两仓（坏库拒绝覆盖）→ 3 墓碑幂等核对
   *  → 4 subject 与账户行绑定核对（防误删重注册新代次）
   *  → 5 内存暂存副本上依次清：钥匙+钥串哈希+槽位、pending 转赠、
   *     Pro（限期/永久/保全余额/proGrants/normalGrants/试用）、
   *     设备反向归属、bindAbuse、积分行（含兑换未决单作废计数）、
   *     账户行；写墓碑（只留 subject 哈希+operationId+计数）
   *  → 6 先落许可仓、再落积分仓；第二步失败回滚第一步原字节，
   *     回滚也失败则报 PARTIAL_CLOSE（noEffect=false、可同号重试收尾）
   *  → 7 读回零残留核对，不过不报成功。
   * 永久 Pro 关闭不走 revokePermanentPro：保全的限期余额随账户一并
   * 作废，绝不恢复（审计 F16/G3 实测的坑）。
   */
  function closeLicenseAccount(input) {
    const { username, subject, operationId } = input || {};
    if (!validId(username) || !validId(subject) || !validId(operationId)) {
      return fail('VALIDATION');
    }
    const lic = loadStore(licenseFile, validLicenseState);
    if (lic.error) return fail(lic.error);
    const pts = loadStore(pointsFile, validPointsState);
    if (pts.error) return fail(pts.error);
    const state = lic.value;
    const points = pts.value;
    const subjectHash = sha256(subject);
    const tomb = isMap(state.closedSubjects) ? state.closedSubjects[subjectHash] : null;

    // 幂等：同 subject 已关闭。同 operationId 回原回执；不同 operationId
    // 说明 journal 侧重复发起，仍安全空转并标明原 operationId，不重复处理权益。
    if (tomb) {
      // PARTIAL_CLOSE 收尾：许可侧已关、积分行还在时，同号重跑先清积分侧
      // 再报成功，绝不凭墓碑把残留说成已清。
      if (Object.hasOwn(points.users, username) ||
          (isMap(points.devices) && Object.hasOwn(points.devices, username))) {
        if (tomb.operationId !== operationId) return fail('SUBJECT_MISMATCH');
        const p = structuredClone(points);
        delete p.users[username];
        if (isMap(p.devices)) delete p.devices[username];
        try {
          if (hooks.failPointsWrite) throw new Error('injected-points-write-failure');
          atomicWrite(pointsFile, JSON.stringify(p, null, 1));
        } catch {
          return {
            ok: false, code: 'PARTIAL_CLOSE', noEffect: false, retryable: true,
            applied: ['license'], pending: ['points'], operationId, subjectHash,
          };
        }
        return {
          ok: true, duplicated: true, alreadyClosed: true, finishedPartial: true,
          operationId: tomb.operationId, subjectHash,
          closedAt: tomb.closedAt, counts: tomb.counts,
        };
      }
      return {
        ok: true, duplicated: true, alreadyClosed: true,
        operationId: tomb.operationId, requestedOperationId: operationId,
        subjectHash, closedAt: tomb.closedAt, counts: tomb.counts,
      };
    }

    const acct = state.accounts[username];
    if (!acct) return fail('ACCOUNT_NOT_FOUND');
    // subject 绑定：账户行代次与入参不一致（含同名重注册新代次、
    // 存量行尚无 subject）一律拒绝，零副作用。存量行补 subject 的
    // 迁移口径待定（见 G3.md），补齐前注销对存量行 fail-closed。
    if (acct.subject !== subject) return fail('SUBJECT_MISMATCH');

    // ---- 暂存副本上施工，原对象不动，失败即弃 ----
    const s = structuredClone(state);
    const p = structuredClone(points);
    const counts = {
      keysRemoved: 0, keyStrHashesRemoved: 0, slotsReleased: 0,
      transfersEnded: 0, proGrantsRemoved: 0, permanentProRemoved: 0,
      preservedLimitedProMsVoided: 0, normalGrantsRemoved: 0,
      deviceReverseRemoved: 0, pointsVoided: 0, welfarePendingVoided: 0,
      // 边界外残留只计数不处理：G4/G5/G8 各自步骤负责
      retainedRegLedgerRows: 0, retainedBans: 0, retainedOrders: 0,
    };
    const myKeys = Object.values(s.keys).filter((k) => k && k.username === username);
    const keyIds = myKeys.map((k) => k.id);
    for (const k of myKeys) {
      const slots = k.slots || {};
      counts.slotsReleased += (Array.isArray(slots.pc) ? slots.pc.length : 0) +
        (slots.mobile ? 1 : 0);
      delete s.keys[k.id];
      counts.keysRemoved++;
    }
    for (const [hash, id] of Object.entries(s.keyStrHashes)) {
      if (keyIds.includes(id)) { delete s.keyStrHashes[hash]; counts.keyStrHashesRemoved++; }
    }
    // pending 转赠随关闭终结并删行；对方钥匙本身不受影响
    s.transfers = s.transfers.filter((t) => {
      const mine = t && (t.from === username || t.to === username);
      if (mine && t.status === 'pending') counts.transfersEnded++;
      return !mine;
    });
    const a = s.accounts[username];
    counts.proGrantsRemoved = Array.isArray(a.proGrants) ? a.proGrants.length : 0;
    counts.normalGrantsRemoved = Array.isArray(a.normalGrants) ? a.normalGrants.length : 0;
    if (a.permanentPro) {
      counts.permanentProRemoved = 1;
      counts.preservedLimitedProMsVoided =
        Number(a.permanentPro.pausedLimitedProRemainingMs) || 0;
    }
    // 设备反向归属：只摘本人，共享设备上他人保留；封禁中的设备行保留
    // （设备封禁是执法记录，归 G5），仅摘本人账号名。
    for (const [dh, d] of Object.entries(s.deviceAccounts)) {
      if (!d || !Array.isArray(d.accounts) || !d.accounts.includes(username)) continue;
      d.accounts = d.accounts.filter((u) => u !== username);
      counts.deviceReverseRemoved++;
      if (d.accounts.length === 0 && !d.banned) delete s.deviceAccounts[dh];
    }
    if (isMap(s.bindAbuse)) delete s.bindAbuse[username];
    if (Array.isArray(s.deviceReviews)) {
      s.deviceReviews = s.deviceReviews.filter((r) => !r || r.username !== username);
    }
    // 积分与兑换未决单：整行删除。未决单处置口径待站长定（作废不退分 /
    // 先结算再关 / 退分后清零），骨架默认作废并在回执计数明示。
    const prec = p.users[username];
    if (prec) {
      const bal = prec.earn && Number.isSafeInteger(prec.earn.balance) ? prec.earn.balance : 0;
      counts.pointsVoided = bal;
      counts.welfarePendingVoided = prec.welfarePending ? 1 : 0;
      delete p.users[username];
    }
    if (isMap(p.devices)) delete p.devices[username];
    // deviceDays 是共享设备日账，他人也在用，绝不碰。
    counts.retainedRegLedgerRows = ['byDevice', 'byIp'].reduce((n, b) =>
      n + Object.values((s.regLedger && s.regLedger[b]) || {})
        .filter((row) => row && row.username === username).length, 0);
    counts.retainedBans = s.bans.filter((b) =>
      b && b.targetType === 'account' && b.target === username).length;
    counts.retainedOrders = Object.values(s.orders || {})
      .filter((o) => o && o.username === username).length;
    delete s.accounts[username];
    if (!isMap(s.closedSubjects)) s.closedSubjects = {};
    const closedAt = now();
    s.closedSubjects[subjectHash] = { operationId, closedAt, counts };

    // ---- 落盘：许可仓 → 积分仓；失败回滚原字节 ----
    try {
      atomicWrite(licenseFile, JSON.stringify(s, null, 1));
    } catch {
      return fail('LICENSE_WRITE_FAILED');
    }
    try {
      if (hooks.failPointsWrite) throw new Error('injected-points-write-failure');
      atomicWrite(pointsFile, JSON.stringify(p, null, 1));
    } catch {
      // 回滚许可仓到原字节；回滚成功 = 零副作用可重试，
      // 回滚失败 = 部分已应用，诚实报错（noEffect=false），
      // 同 operationId 重跑凭墓碑收尾积分侧（见下方收尾分支说明）。
      try {
        if (hooks.failRollback) throw new Error('injected-rollback-failure');
        atomicWrite(licenseFile, lic.raw);
        return fail('POINTS_WRITE_FAILED_ROLLED_BACK', { retryable: true });
      } catch {
        return {
          ok: false, code: 'PARTIAL_CLOSE', noEffect: false, retryable: true,
          applied: ['license'], pending: ['points'], operationId, subjectHash,
        };
      }
    }

    // ---- 读回零残留核对，不过不报成功 ----
    const check = verifyZeroResidue(username, keyIds);
    if (!check.ok) {
      return {
        ok: false, code: 'RESIDUE_REMAINS', noEffect: false, retryable: true,
        residue: check.residue, operationId, subjectHash,
      };
    }
    return {
      ok: true, duplicated: false, operationId, subjectHash, closedAt, counts,
      residue: check.residue,
    };
  }

  const close = Object.assign(closeLicenseAccount, { idempotent: true });
  return { closeLicenseAccount: close, reconcile, verifyZeroResidue };
}

module.exports = { createLicenseClose };
