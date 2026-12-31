'use strict';
/**
 * G5 冻结/封禁残留清理（批 4 入树：clear-freeze-bans 只认注入端口，生产未注入默认拒绝，未部署）。
 * 按 subject+operationId 清本人残留，保留共享设备/IP 上他人的记录：
 *  - loginshim freeze.json      {accounts:{<user>:{day,fails,frozen}}}  整行删（clear-freeze 只清当日 frozen 旗、留行，不可用作注销清理）
 *  - loginshim appeals.json     {appeals:[{key/username,...}]}          删本人申诉行
 *  - loginshim attempts.jsonl   {ts,user,ok,ip,blocked} 逐行           删本人行，他人行逐字保留
 *  - license state 子集（夹具形状，真实接线须冻结模块独立变更批准，见 G5.md）：
 *      bans[]          删 targetType=account 且 target=本人 的全部行（active/lifted/expired 全删）；
 *                      targetType=device 的设备封禁是共享执法记录，保留并计数
 *      deviceAccounts  {<deviceHash>:{accounts:[],banned,platform}} 只摘本人账号名，
 *                      行与 banned 旗保留（共享设备，他人仍在/执法未决，口径待定见 G5.md）
 *      bindAbuse       {<user>:{attempts,offenses}} 整行删
 *      regLedger       {byDevice:{<hash>:{username,at}},byIp:{<ip>:{username,at}}}
 *                      只删 username=本人 的条目；指向他人的共享 IP/设备条目保留
 *      deviceReviews[] 删 username=本人 的行（无 username 字段的行不动，不猜归属）
 * 语义（与 G6 墓碑/围栏/严格读口径一致）：先落墓碑围栏再删；坏库 fail-closed
 * 不覆盖；subject 不匹配拒绝；回读零残留才 ok；幂等重跑 removed 全 0 仍 ok。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const USER_RE = /^[a-z0-9][a-z0-9._@-]*$/i;

function atomicWrite(file, text) {
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function loadJsonStrict(file, shapeOk) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? { absent: true } : { error: e.code || 'READ' }; }
  try {
    const v = JSON.parse(raw);
    return shapeOk(v) ? { value: v } : { error: 'SHAPE' };
  } catch (_) { return { error: 'PARSE' }; }
}
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function createFreezePurge({ dataDir, now } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const clock = now || Date.now;
  const freezeFile = path.join(dataDir, 'freeze.json');
  const appealsFile = path.join(dataDir, 'appeals.json');
  const attemptsFile = path.join(dataDir, 'attempts.jsonl');
  const licenseFile = path.join(dataDir, 'license-state.json');
  const tombFile = path.join(dataDir, 'freeze-purge-tombstones.json');

  function readTombstones() {
    const r = loadJsonStrict(tombFile, (v) => isObj(v) && isObj(v.subjects));
    if (r.absent) return { subjects: {} };
    if (r.error) return null;
    return r.value;
  }
  /** loginshim/license 写回前调用：true = 已围栏，禁止再写本人冻结/封禁残留。 */
  function isFenced(username) {
    const t = readTombstones();
    if (!t) return true; // 墓碑仓损坏 fail-closed
    return !!t.subjects[String(username).toLowerCase()];
  }

  /**
   * purgeFreezeResidue({ username, subject, operationId })
   * -> { ok, code?, removed:{freezeRows,appeals,attemptLines,accountBans,
   *      deviceAccountRefs,bindAbuseRows,regLedgerRows,deviceReviews},
   *      retained:{deviceBans,sharedDeviceRows,sharedLedgerRows}, receipt }
   * receipt 供注销清单 journal 步骤回执（subject+operationId+计数，失败保持 pending 重试）。
   */
  function purgeFreezeResidue({ username, subject, operationId } = {}) {
    const user = String(username || '').toLowerCase();
    if (!USER_RE.test(user) || user.includes('..')) return { ok: false, code: 'BAD_USERNAME' };
    if (!subject || !operationId) return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED' };

    // 0) 全仓预检严格读：任一坏库在动任何数据前拒绝，不覆盖、不半删。
    const fz = loadJsonStrict(freezeFile, (v) => isObj(v) && isObj(v.accounts));
    if (fz.error) return { ok: false, code: 'FREEZE_STORE_UNAVAILABLE' };
    const ap = loadJsonStrict(appealsFile, (v) => isObj(v) && Array.isArray(v.appeals));
    if (ap.error) return { ok: false, code: 'APPEALS_STORE_UNAVAILABLE' };
    const lic = loadJsonStrict(licenseFile, (v) => isObj(v) && Array.isArray(v.bans)
      && isObj(v.deviceAccounts) && isObj(v.bindAbuse) && isObj(v.regLedger)
      && isObj(v.regLedger.byDevice) && isObj(v.regLedger.byIp) && Array.isArray(v.deviceReviews));
    if (lic.error) return { ok: false, code: 'LICENSE_STORE_UNAVAILABLE' };
    let attemptLines = null;
    try {
      const raw = fs.readFileSync(attemptsFile, 'utf8');
      attemptLines = raw.split('\n').filter((l) => l.trim() !== '');
      for (const l of attemptLines) { const o = JSON.parse(l); if (!isObj(o)) throw new Error('shape'); }
    } catch (e) {
      if (e.code !== 'ENOENT') return { ok: false, code: 'ATTEMPTS_STORE_UNAVAILABLE' };
    }

    // 1) 先落墓碑（围栏）再删：墓碑绑 subject，同名不同代次拒绝，防误删重注册新账号。
    const tomb = readTombstones();
    if (!tomb) return { ok: false, code: 'TOMBSTONE_STORE_UNAVAILABLE' };
    const prior = tomb.subjects[user];
    if (prior && prior.subject !== subject) return { ok: false, code: 'SUBJECT_MISMATCH' };
    tomb.subjects[user] = { subject, operationId, at: clock() };
    try { fs.mkdirSync(dataDir, { recursive: true }); atomicWrite(tombFile, JSON.stringify(tomb)); }
    catch (_) { return { ok: false, code: 'TOMBSTONE_WRITE_FAILED' }; }

    const removed = { freezeRows: 0, appeals: 0, attemptLines: 0, accountBans: 0, deviceAccountRefs: 0, bindAbuseRows: 0, regLedgerRows: 0, deviceReviews: 0 };
    const retained = { deviceBans: 0, sharedDeviceRows: 0, sharedLedgerRows: 0 };

    // 2) freeze.json：整行删（全部日期，行内只有当日状态但行本身即残留）。
    if (fz.value && fz.value.accounts[user]) {
      delete fz.value.accounts[user];
      try { atomicWrite(freezeFile, JSON.stringify(fz.value)); } catch (_) { return { ok: false, code: 'FREEZE_WRITE_FAILED', removed, retained }; }
      removed.freezeRows = 1;
    }
    // 3) appeals.json：删本人行（key 或 username 命中），他人逐字保留。
    if (ap.value) {
      const before = ap.value.appeals.length;
      ap.value.appeals = ap.value.appeals.filter((a) => !(a && (a.key === user || String(a.username || '').toLowerCase() === user)));
      removed.appeals = before - ap.value.appeals.length;
      if (removed.appeals) {
        try { atomicWrite(appealsFile, JSON.stringify(ap.value)); } catch (_) { return { ok: false, code: 'APPEALS_WRITE_FAILED', removed, retained }; }
      }
    }
    // 4) attempts.jsonl：删本人行，他人行原文保留（含共享 IP 上的他人尝试）。
    if (attemptLines) {
      const kept = attemptLines.filter((l) => String(JSON.parse(l).user || '').toLowerCase() !== user);
      removed.attemptLines = attemptLines.length - kept.length;
      if (removed.attemptLines) {
        try { atomicWrite(attemptsFile, kept.length ? kept.join('\n') + '\n' : ''); } catch (_) { return { ok: false, code: 'ATTEMPTS_WRITE_FAILED', removed, retained }; }
      }
    }
    // 5) license 子集：账号封禁全删、设备封禁保留；共享行只摘本人引用。
    if (lic.value) {
      const s = lic.value;
      const bansBefore = s.bans.length;
      s.bans = s.bans.filter((b) => !(b && b.targetType === 'account' && String(b.target || '').toLowerCase() === user));
      removed.accountBans = bansBefore - s.bans.length;
      retained.deviceBans = s.bans.filter((b) => b && b.targetType === 'device').length;
      for (const d of Object.values(s.deviceAccounts)) {
        if (d && Array.isArray(d.accounts) && d.accounts.includes(user)) {
          d.accounts = d.accounts.filter((u) => u !== user);
          removed.deviceAccountRefs++;
          retained.sharedDeviceRows++; // 行与 banned 旗保留：共享设备执法口径待定
        }
      }
      if (s.bindAbuse[user]) { delete s.bindAbuse[user]; removed.bindAbuseRows = 1; }
      for (const bucket of [s.regLedger.byDevice, s.regLedger.byIp]) {
        for (const [k, v] of Object.entries(bucket)) {
          if (v && String(v.username || '').toLowerCase() === user) { delete bucket[k]; removed.regLedgerRows++; }
          else retained.sharedLedgerRows++;
        }
      }
      const revBefore = s.deviceReviews.length;
      s.deviceReviews = s.deviceReviews.filter((r) => !(r && String(r.username || '').toLowerCase() === user));
      removed.deviceReviews = revBefore - s.deviceReviews.length;
      const changed = removed.accountBans + removed.deviceAccountRefs + removed.bindAbuseRows + removed.regLedgerRows + removed.deviceReviews;
      if (changed) {
        try { atomicWrite(licenseFile, JSON.stringify(s)); } catch (_) { return { ok: false, code: 'LICENSE_WRITE_FAILED', removed, retained }; }
      }
    }

    // 6) 回读核对：本人残留零才 ok（共享/他人保留不计残留）。
    const fz2 = loadJsonStrict(freezeFile, (v) => isObj(v) && isObj(v.accounts));
    const ap2 = loadJsonStrict(appealsFile, (v) => isObj(v) && Array.isArray(v.appeals));
    const lic2 = loadJsonStrict(licenseFile, (v) => isObj(v) && Array.isArray(v.bans));
    let residual = 0;
    if (fz2.value && fz2.value.accounts[user]) residual++;
    if (ap2.value) residual += ap2.value.appeals.filter((a) => a && (a.key === user || String(a.username || '').toLowerCase() === user)).length;
    if (lic2.value) {
      residual += lic2.value.bans.filter((b) => b && b.targetType === 'account' && String(b.target || '').toLowerCase() === user).length;
      if (lic2.value.bindAbuse && lic2.value.bindAbuse[user]) residual++;
    }
    try {
      const raw = fs.readFileSync(attemptsFile, 'utf8');
      residual += raw.split('\n').filter((l) => l.trim() && String(JSON.parse(l).user || '').toLowerCase() === user).length;
    } catch (e) { if (e.code !== 'ENOENT') return { ok: false, code: 'RESIDUAL_CHECK_FAILED', removed, retained }; }
    if (residual) return { ok: false, code: 'RESIDUAL_REMAINS', removed, retained, residual };
    return { ok: true, removed, retained, receipt: { subject, operationId, at: clock(), removed, retained } };
  }

  return { purgeFreezeResidue, isFenced };
}

module.exports = { createFreezePurge };
