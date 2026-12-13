'use strict';
// 三轮审核：只使用临时目录、虚构事件、回环随机端口。原服务的路由、读写、响应均不替换。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { createReviewSchedule } = require('./review-schedule-core');

const now = Date.parse('2027-01-02T09:05:00+08:00');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-round-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'review-rounds.json');
  return { dir, file, open: () => createReviewSchedule({ dataDir: dir }) };
}

test('同轮同调度者重试不重新领任务，也不改写原批次；显式补跑仍留痕', t => {
  const { file, open } = fixture(t);
  const schedule = open();
  const claim = schedule.claimRound(now, 'scheduler', [101, 102]);
  assert.equal(claim.ok, true);
  const before = fs.readFileSync(file, 'utf8');
  for (const s of [schedule, open()]) {
    const again = s.claimRound(now + 5000, 'scheduler', [103]);
    assert.equal(again.code, 'ROUND_CLAIMED');
    assert.deepEqual(again.run, claim.run);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
  const retry = open().claimRound(now + 6000, 'owner', [103], { force: true });
  assert.equal(retry.run.forced, true);
  assert.deepEqual(open().status(now).currentRun.taskIds, [103]);
});

test('保存失败不提前裁剪 120 轮历史；恢复后只裁最老一轮', t => {
  const { file, open } = fixture(t);
  const schedule = open();
  for (let day = 120; day > 0; --day) {
    assert.equal(schedule.claimRound(now - day * 86400000, 'scheduler', [day]).ok, true);
  }
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));
  const block = file + '.tmp-' + process.pid;
  fs.mkdirSync(block);
  assert.equal(schedule.claimRound(now, 'scheduler', [121]).ok, false);
  assert.deepEqual(schedule._store(), before);
  assert.deepEqual(open()._store(), before);
  fs.rmdirSync(block);
  assert.equal(schedule.claimRound(now, 'scheduler', [121]).ok, true);
  const stored = open()._store().runs;
  assert.equal(Object.keys(stored).length, 120);
  assert.equal(stored[Object.keys(before.runs).sort()[0]], undefined);
});

test('完成后显式补跑若改名失败，保留原回执，清掉未提交临时文件', t => {
  const { file, open } = fixture(t);
  const schedule = open();
  const { round } = schedule.claimRound(now, 'scheduler', [101]);
  const { run } = schedule.completeRound(round.roundId, { handled: 1 }, now + 1000, 'scheduler');
  const rename = fs.renameSync;
  const fail = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (dest === file) throw new Error('fixture: rename unavailable');
    return rename(src, dest);
  });
  const out = schedule.claimRound(now + 2000, 'owner', [102], { force: true });
  fail.mock.restore();
  assert.equal(out.code, 'REVIEW_SCHEDULE_UNAVAILABLE');
  assert.deepEqual(schedule.status(now).currentRun, run);
  assert.deepEqual(open().status(now).currentRun, run);
  assert.equal(fs.existsSync(file + '.tmp-' + process.pid), false);
});

test('损坏的轮次文件跨重启拒绝当空库使用，保留原件', t => {
  const { file, open } = fixture(t);
  for (const raw of ['{', '{}', '{"runs":null}', '{"runs":[]}', '{"runs":{"2027-01-02T09:00+08:00":null}}']) {
    fs.writeFileSync(file, raw);
    for (let i = 0; i < 2; ++i) {
      assert.throws(open, /review-rounds/);
      assert.equal(fs.readFileSync(file, 'utf8'), raw);
    }
  }
});

test('真实审核 HTTP 入口：写失败 503、不发任务、不报已完成；可重试且成功后防重', async t => {
  const { file, open, dir } = fixture(t);
  const lic = path.join(dir, 'lic');
  fs.mkdirSync(lic);
  fs.writeFileSync(path.join(lic, 'state.json'), JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} }));
  const fixtureKey = randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(lic, 'internal.secret'), fixtureKey, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'events.json'), JSON.stringify({ seq: 1,
    items: [{ id: 1, refId: 'fixture', type: 'growth', status: 'pending' }] }));
  const env = { QFEXT_NO_LISTEN: '1', QFEXT_DATA_DIR: dir, QFLIC_DIR: lic, QFEXT_DIR: dir, QFEXT_MC_DATA_DIR: dir };
  const oldEnv = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const create = http.createServer;
  let server;
  const capture = t.mock.method(http, 'createServer', (...args) => (server = create(...args)));
  try {
    require('./server');
  } finally {
    capture.mock.restore();
    for (const k of Object.keys(env)) {
      if (oldEnv[k] == null) delete process.env[k]; else process.env[k] = oldEnv[k];
    }
  }
  t.mock.method(Date, 'now', () => now);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  async function request(route, body) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/internal/review/' + route, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'x-qf-internal-secret': fixtureKey, 'Content-Type': 'application/json' },
    });
    return { status: res.status, body: await res.json() };
  }
  const block = file + '.tmp-' + process.pid;
  fs.mkdirSync(block);
  assert.equal((await request('round-claim', { roundTime: '09:30' })).status, 409);
  const failed = await request('round-claim', {});
  assert.equal(failed.status, 503);
  assert.equal(failed.body.code, 'REVIEW_SCHEDULE_UNAVAILABLE');
  assert.equal(failed.body.tasks, undefined);
  assert.equal((await request('rounds/status')).body.currentRun, null);
  fs.rmdirSync(block);

  const claims = await Promise.all([request('round-claim', {}), request('round-claim', {})]);
  assert.deepEqual(claims.map(r => r.status).sort(), [200, 409]);
  const claim = claims.find(r => r.status === 200).body;
  assert.deepEqual(claim.tasks.map(e => e.id), [1]);
  assert.equal(claims.find(r => r.status === 409).body.code, 'ROUND_CLAIMED');
  const { roundId } = claim.round;
  const complete = { roundId, result: { handled: 1 } };
  fs.mkdirSync(block);
  const error = await request('round-complete', complete);
  assert.equal(error.status, 503);
  assert.equal(error.body.ok, false);
  assert.equal((await request('rounds/status')).body.currentRun.completedAt, null);
  assert.equal(open().status(now).currentRun.completedAt, null);
  fs.rmdirSync(block);
  const done = await request('round-complete', complete);
  assert.equal(done.body.ok, true);
  assert.equal(done.body.duplicated, undefined);
  const again = await request('round-complete', { roundId, result: { handled: 0 } });
  assert.equal(again.body.duplicated, true);
  assert.deepEqual(again.body.run, done.body.run);
  assert.deepEqual(open().status(now).currentRun, done.body.run);
  assert.equal((await request('round-claim', {})).body.code, 'ROUND_ALREADY_RUN');
});
