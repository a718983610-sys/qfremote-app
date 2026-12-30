'use strict';
/*
 * QFRemote 每日三轮审核调度核心（2026-12-13 补改线2，迁移落点）
 * =====================================================================
 * 口径：增长合同第八章——统一每日三轮审核北京时间 09:00/15:00/21:00，
 * 统一处理邀请/申诉/客服/订单及其他获准管理任务；旧 09:30/20:30 两轮
 * 例行申诉代审停止作为未来产品调度合同；重大安全事件不等待固定批次；
 * 迁移保留任务身份及处理历史，禁止新旧两个计划重复执行同一审核任务。
 * 现状核查（2026-12-13）：仓库内无 09:30/20:30 调度代码，旧两轮系
 * 仓库外运行中自动化；合同明定「不实际删除、创建或修改任何运行中
 * 的自动化，实际迁移另行安排」。故本模块把三轮调度合同落进仓库：
 * 轮次计算/到期判定/批次认领防重/旧轮次废止标记，外部自动化改时
 * 只需按本模块轮次触发 round-run，任务身份（events 队列 id）不变。
 * 本模块不自动裁定任何事项：只给批次与防重，裁定仍走各队列原入口
 * 与四层分权（确定性核验/低风险自动/外部 AI 辅助/独立主体终审）。
 */
const fs = require('fs');
const path = require('path');

const ROUND_TIMES_CST = ['09:00', '15:00', '21:00'];
const LEGACY_ROUND_TIMES_CST = ['09:30', '20:30']; // 已废止，仅留痕防旧计划误触发
const CST_OFFSET_MS = 8 * 3600000;

function cstParts(now) {
  const d = new Date(now + CST_OFFSET_MS);
  return {
    dayKey: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}
function roundStartMs(dayKey, hhmm) {
  return Date.parse(dayKey + 'T' + hhmm + ':00+08:00');
}
function addDays(dayKey, n) {
  const d = new Date(Date.parse(dayKey + 'T00:00:00+08:00') + n * 86400000 + CST_OFFSET_MS);
  return d.toISOString().slice(0, 10);
}
// 当前所处轮次：最近一个已开始的轮次（跨日取昨日 21:00）。
function currentRound(now) {
  const { dayKey } = cstParts(now);
  let best = null;
  for (const dk of [addDays(dayKey, -1), dayKey]) {
    for (const t of ROUND_TIMES_CST) {
      const start = roundStartMs(dk, t);
      if (start <= now && (!best || start > best.startMs)) {
        best = { roundId: dk + 'T' + t + '+08:00', dayKey: dk, time: t, startMs: start };
      }
    }
  }
  return best;
}
function nextRound(now) {
  const { dayKey } = cstParts(now);
  let best = null;
  for (const dk of [dayKey, addDays(dayKey, 1)]) {
    for (const t of ROUND_TIMES_CST) {
      const start = roundStartMs(dk, t);
      if (start > now && (!best || start < best.startMs)) {
        best = { roundId: dk + 'T' + t + '+08:00', dayKey: dk, time: t, startMs: start };
      }
    }
  }
  return best;
}
function isLegacyRoundTime(hhmm) { return LEGACY_ROUND_TIMES_CST.includes(String(hhmm || '')); }

function createReviewSchedule(deps) {
  const dataDir = deps.dataDir;
  const log = deps.log || (() => {});
  const file = path.join(dataDir, 'review-rounds.json');
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch (e) {}
  let store = { runs: {} }; // roundId -> {claimedAt, claimedBy, taskIds, completedAt, result}
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 除首次启动外，不能把损坏的防重记录当成空轮次，否则下次认领会覆盖原件。
    if (!v || !v.runs || typeof v.runs !== 'object' || Array.isArray(v.runs) ||
        !Object.entries(v.runs).every(([id, run]) => run &&
          Number.isSafeInteger(run.claimedAt) && currentRound(run.claimedAt).roundId === id &&
          typeof run.claimedBy === 'string' && Array.isArray(run.taskIds) &&
          (run.completedAt === null || Number.isSafeInteger(run.completedAt)))) {
      throw new Error('review-rounds-invalid');
    }
    store = v;
  } catch (e) {
    if (!e || e.code !== 'ENOENT') {
      log({ ev: 'review-rounds-load-error', code: e && e.code || 'INVALID_DATA' });
      // server.js 已将初始化失败映射成内网和后台一致的 503。
      throw new Error('review-rounds-unavailable');
    }
  }
  // 单写者：新轮次、完成回执、历史裁剪都只动候选快照。改名成功后再发布给读者。
  function persistRun(roundId, run) {
    const next = { ...store, runs: { ...store.runs, [roundId]: run } };
    const keys = Object.keys(next.runs).sort();
    if (keys.length > 120) for (const k of keys.slice(0, keys.length - 120)) delete next.runs[k];
    const tmp = file + '.tmp-' + process.pid;
    try {
      fs.writeFileSync(tmp, JSON.stringify(next, null, 1), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (_) {}
      log({ ev: 'review-rounds-save-error', roundId, code: e && e.code || 'WRITE_FAILED' });
      return { ok: false, code: 'REVIEW_SCHEDULE_UNAVAILABLE', msg: '审核轮次未保存，请稍后重试。' };
    }
    store = next;
    return null;
  }
  // 认领一轮批次：同轮只认领一次（新旧计划/重复触发不重复执行同一
  // 审核任务）；任务身份保留为 events 队列原 id/refId，只登记不改写。
  // force=true 仅供站长手动补跑未完成轮次（留痕 forced）。
  function claimRound(now, actor, taskIds, opts) {
    const round = currentRound(now);
    const existing = store.runs[round.roundId];
    if (existing && existing.completedAt && !(opts && opts.force)) {
      return { ok: false, code: 'ROUND_ALREADY_RUN', round, run: existing, msg: '本轮审核已执行，不重复执行同一批任务。' };
    }
    // 相同调度者也可能并行触发或因响应丢失重试，不能重新派发同一批任务。
    if (existing && !existing.completedAt && !(opts && opts.force)) {
      return { ok: false, code: 'ROUND_CLAIMED', round, run: existing, msg: '本轮审核已被认领处理中。' };
    }
    const run = {
      claimedAt: now, claimedBy: actor || 'scheduler',
      taskIds: Array.isArray(taskIds) ? taskIds.slice(0, 500) : [],
      completedAt: null, result: null, forced: !!(opts && opts.force),
    };
    const failure = persistRun(round.roundId, run);
    if (failure) return failure;
    log({ ev: 'review-round-claimed', roundId: round.roundId, by: run.claimedBy, tasks: run.taskIds.length, forced: run.forced });
    return { ok: true, round, run };
  }
  function completeRound(roundId, result, now, actor) {
    if (!Object.hasOwn(store.runs, roundId)) return { ok: false, code: 'ROUND_NOT_CLAIMED' };
    const previous = store.runs[roundId];
    if (previous.completedAt) return { ok: true, duplicated: true, run: previous };
    const run = { ...previous, completedAt: now, result: result || null, completedBy: actor || previous.claimedBy };
    const failure = persistRun(roundId, run);
    if (failure) return failure;
    log({ ev: 'review-round-completed', roundId, by: run.completedBy });
    return { ok: true, run };
  }
  function status(now) {
    const cur = currentRound(now);
    const nxt = nextRound(now);
    return {
      ok: true, timezone: 'Asia/Shanghai',
      roundTimes: ROUND_TIMES_CST.slice(),
      legacyRoundTimes: LEGACY_ROUND_TIMES_CST.slice(),
      legacyDeprecated: true,
      currentRound: cur, nextRound: nxt,
      currentRun: store.runs[cur.roundId] || null,
      // 重大安全事件不等待固定批次（合同第八章），即时通道不受轮次限制
      urgentBypassesRounds: true,
    };
  }
  return { claimRound, completeRound, status, _store: () => store };
}

module.exports = {
  ROUND_TIMES_CST, LEGACY_ROUND_TIMES_CST,
  currentRound, nextRound, isLegacyRoundTime, createReviewSchedule,
};
