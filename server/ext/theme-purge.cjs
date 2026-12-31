'use strict';
/**
 * G6 主题 purge（批 4 入树接线：delete-theme 步认 QFEXT_THEME_DELETE=1 默认关，未部署）。
 * 按 subject/username 清：theme.json 记录（含 aiTheme）、theme-custom 图标文件、
 * theme-ai-jobs.json 全部任务（含 _image 明文）。先落墓碑再删，
 * 供 theme-ai run() 写回前核对（核心补丁点见 G6.md §4）。
 * 语义：坏仓 fail-closed 不覆盖；幂等；他人记录逐字保留。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const USER_RE = /^[a-z0-9][a-z0-9._@-]*$/i;

function atomicWriteJson(file, obj) {
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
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

function createThemePurge({ dataDir, now } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const clock = now || Date.now;
  const themeFile = path.join(dataDir, 'theme.json');
  const jobsFile = path.join(dataDir, 'theme-ai-jobs.json');
  const customDir = path.join(dataDir, 'theme-custom');
  const tombFile = path.join(dataDir, 'theme-purge-tombstones.json');

  function readTombstones() {
    const r = loadJsonStrict(tombFile, (v) => v && typeof v.subjects === 'object' && !Array.isArray(v.subjects));
    if (r.absent) return { subjects: {} };
    if (r.error) return null;
    return r.value;
  }
  /** theme-ai run()/submit() 写回前调用：true = 已围栏，禁止写回。 */
  function isFenced(username) {
    const t = readTombstones();
    if (!t) return true; // 墓碑仓损坏 fail-closed
    return !!t.subjects[String(username).toLowerCase()];
  }

  /**
   * purgeTheme({ username, subject, operationId })
   * subject 为注册代次权威标识（G2 定版前与 username 一并登记，防同名新账号误清：
   * 墓碑绑 subject，isFencedBySubject 供新代次放行判断）。
   * 返回 { ok, code?, removed:{themeRecord,iconFiles,jobs,images}, receipt }
   */
  function purgeTheme({ username, subject, operationId } = {}) {
    const user = String(username || '').toLowerCase();
    if (!USER_RE.test(user) || user.includes('..')) return { ok: false, code: 'BAD_USERNAME' };
    if (!subject || !operationId) return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED' };

    // 1) 先落墓碑（围栏），再删数据：异步任务此后写回被 isFenced 拦。
    const tomb = readTombstones();
    if (!tomb) return { ok: false, code: 'TOMBSTONE_STORE_UNAVAILABLE' };
    const prior = tomb.subjects[user];
    if (prior && prior.subject !== subject) return { ok: false, code: 'SUBJECT_MISMATCH' };
    tomb.subjects[user] = { subject, operationId, at: clock() };
    try { fs.mkdirSync(dataDir, { recursive: true }); atomicWriteJson(tombFile, tomb); }
    catch (e) { return { ok: false, code: 'TOMBSTONE_WRITE_FAILED' }; }

    const removed = { themeRecord: 0, iconFiles: 0, jobs: 0, images: 0 };

    // 2) theme.json：坏仓拒绝覆盖（与 theme-core load() fail-closed 一致）。
    const th = loadJsonStrict(themeFile, (v) => v && typeof v.users === 'object' && !Array.isArray(v.users));
    if (th.error) return { ok: false, code: 'THEME_STORE_UNAVAILABLE', removed };
    if (th.value && th.value.users[user]) {
      delete th.value.users[user];
      try { atomicWriteJson(themeFile, th.value); } catch (_) { return { ok: false, code: 'THEME_WRITE_FAILED', removed }; }
      removed.themeRecord = 1;
    }

    // 3) 自定义图标：只删 <user>.png/.jpg 两个确定文件名，不扫目录猜归属。
    for (const ext of ['png', 'jpg']) {
      try { fs.unlinkSync(path.join(customDir, user + '.' + ext)); removed.iconFiles++; }
      catch (e) { if (e.code !== 'ENOENT') return { ok: false, code: 'ICON_DELETE_FAILED', removed }; }
    }

    // 4) AI 任务：删该用户全部任务（含 queued/running 与 _image 明文）。
    //    注意原件 load() 坏仓回空仓——purge 必须严格读，坏仓拒绝，防止覆盖他人任务。
    const jb = loadJsonStrict(jobsFile, (v) => v && typeof v.jobs === 'object' && !Array.isArray(v.jobs));
    if (jb.error) return { ok: false, code: 'JOBS_STORE_UNAVAILABLE', removed };
    if (jb.value) {
      let changed = false;
      for (const [id, job] of Object.entries(jb.value.jobs)) {
        if (job && job.user === user) {
          if (job._image) removed.images++;
          delete jb.value.jobs[id]; removed.jobs++; changed = true;
        }
      }
      if (changed) {
        try { atomicWriteJson(jobsFile, jb.value); } catch (_) { return { ok: false, code: 'JOBS_WRITE_FAILED', removed }; }
      }
    }

    // 5) 回读核对：三处均无残留才报 ok。
    const th2 = loadJsonStrict(themeFile, (v) => v && typeof v.users === 'object');
    const jb2 = loadJsonStrict(jobsFile, (v) => v && typeof v.jobs === 'object');
    const residual =
      (th2.value && th2.value.users[user] ? 1 : 0) +
      (jb2.value ? Object.values(jb2.value.jobs).filter((j) => j && j.user === user).length : 0) +
      ['png', 'jpg'].filter((ext) => fs.existsSync(path.join(customDir, user + '.' + ext))).length;
    if (residual) return { ok: false, code: 'RESIDUAL_REMAINS', removed, residual };
    return { ok: true, removed, receipt: { subject, operationId, at: clock(), ...removed } };
  }

  return { purgeTheme, isFenced };
}

module.exports = { createThemePurge };
