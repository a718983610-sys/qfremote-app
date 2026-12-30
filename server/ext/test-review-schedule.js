'use strict';
// 每日三轮审核迁移：09:00/15:00/21:00 北京时间轮次计算、旧 09:30/20:30
// 废止、批次认领防重（新旧计划不重复执行同一任务）、任务身份保留。
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const S = require('./review-schedule-core');
let pass = 0; const ok = (n, c) => { assert(c, n); pass++; console.log('PASS', n); };
const at = (s) => Date.parse(s + '+08:00');

ok('三轮时间定稿', JSON.stringify(S.ROUND_TIMES_CST) === JSON.stringify(['09:00', '15:00', '21:00']));
ok('旧两轮标记废止', S.isLegacyRoundTime('09:30') && S.isLegacyRoundTime('20:30') && !S.isLegacyRoundTime('09:00'));
ok('08:59当前轮=昨日21:00', S.currentRound(at('2027-01-02T08:59:00')).roundId === '2027-01-01T21:00+08:00');
ok('09:00当前轮=今日09:00', S.currentRound(at('2027-01-02T09:00:00')).roundId === '2027-01-02T09:00+08:00');
ok('14:59当前轮=09:00下一轮15:00', S.currentRound(at('2027-01-02T14:59:00')).time === '09:00'
  && S.nextRound(at('2027-01-02T14:59:00')).time === '15:00');
ok('21:30下一轮=明日09:00', S.nextRound(at('2027-01-02T21:30:00')).roundId === '2027-01-03T09:00+08:00');
ok('跨月轮次', S.nextRound(at('2027-01-31T21:30:00')).roundId === '2027-02-01T09:00+08:00');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-'));
const sched = S.createReviewSchedule({ dataDir: dir });
const now = at('2027-01-02T09:05:00');
const claim = sched.claimRound(now, 'scheduler', [101, 102, 103]);
ok('认领本轮批次保留任务身份', claim.ok && JSON.stringify(claim.run.taskIds) === JSON.stringify([101, 102, 103]));
ok('同轮他人重复认领拒绝', sched.claimRound(now, 'legacy-scheduler', [101]).code === 'ROUND_CLAIMED');
ok('完成本轮', sched.completeRound(claim.round.roundId, { handled: 3 }, now + 60000, 'scheduler').ok);
ok('已完成轮次不重复执行', sched.claimRound(now + 120000, 'scheduler', [101]).code === 'ROUND_ALREADY_RUN');
ok('站长强制补跑留痕', (() => { const f = sched.claimRound(now + 180000, 'owner', [104], { force: true }); return f.ok && f.run.forced === true; })());
const st = sched.status(now);
ok('状态含三轮与旧轮废止', st.legacyDeprecated === true && st.roundTimes.length === 3 && st.urgentBypassesRounds === true);
// 持久化重开防重仍在
const sched2 = S.createReviewSchedule({ dataDir: dir });
ok('重开后认领记录仍在', sched2.status(now).currentRun !== null);
console.log('TOTAL', pass, 'PASS');
