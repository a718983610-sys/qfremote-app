'use strict';
/* round9 挂载隔离测试：子进程分别以开关全关/全开 require 隔离树 server.js，
 * 真 HTTP 打路由。数据目录全在临时目录，不碰生产/真账号。 */
const { spawnSync } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');

if (process.argv[2] === 'child') { child().catch((e) => { console.error(e); process.exit(2); }); }
else {
  let fail = 0;
  for (const mode of ['off', 'on']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r9mount-'));
    fs.mkdirSync(path.join(dir, 'lic'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lic', 'state.json'), JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} }));
    const env = { ...process.env, QFEXT_NO_LISTEN: '1',
      QFLIC_DIR: path.join(dir, 'lic'), QFEXT_DATA_DIR: path.join(dir, 'data'),
      QFEXT_MC_DATA_DIR: path.join(dir, 'mc'), QFEXT_DB_FILE: path.join(dir, 'mc', 'none.db'),
      QFEXT_ASSISTANT_TOKEN_FILE: path.join(dir, 'a.txt'), QFEXT_OWNER_TOKEN_FILE: path.join(dir, 'o.txt') };
    delete env.QF_GROWTH_LAUNCHED; delete env.QFEXT_ACCOUNT_DELETE_EXECUTE;
    delete env.QFR_FEEDBACK_FORM_ENABLED; delete env.QFR_FEEDBACK_RELAY_ENABLED;
    if (mode === 'on') Object.assign(env, { QFR_INVITE_RECOVERY_ENABLED: '1',
      QFR_FEEDBACK_MOUNT_ENABLED: '1', QFR_API_QUEUE_ENABLED: '1' });
    const r = spawnSync(process.execPath, [__filename, 'child', mode],
      { env, encoding: 'utf8', timeout: 60000 });
    process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || '');
    console.log(`child-${mode} exit=${r.status}`);
    if (r.status !== 0) fail++;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // API queue 单元：经 mount 注入假 desk/execute 证 FIFO + 配额暂停不执行
  unitApiQueue().then((ok) => {
    console.log(ok ? 'ALL PASS' : 'FAIL');
    process.exit(fail || !ok ? 1 : 0);
  });
}

async function unitApiQueue() {
  // round10: mount exposes leaExecutor; FIFO + QUOTA pause, dispatch
  // is the injected callback (lea handler body in production wiring).
  const { createMounts } = require('../../../server/ext/mount-candidates.cjs');
  const order = [];
  let quota = 1;
  const desk = {
    aiUseBound: () => (quota-- > 0
      ? { ok: true, metered: true, deskId: 'd1', deviceId: 'dev-1', quotaUsed: 1, quotaTotal: 1, quotaRemaining: 0 }
      : { ok: false, code: 'QUOTA', switchKey: true, deskId: 'd1', quotaUsed: 1, quotaTotal: 1, quotaRemaining: 0 }),
    checkBoundReceipt: () => ({ visible: true }),
  };
  const m = createMounts({ env: { QFR_API_QUEUE_ENABLED: '1' }, dataDir: os.tmpdir(),
    apiKeyDesk: desk, log: () => {} });
  let ok = m.state.apiQueue === true && m.state.leaExecutor === true && !!m.leaExecutor;
  const job = (n) => ({ account: 'u', keyId: 'k1', deviceId: 'dev-1', command: 'ui.click', cost: 1,
    verifyOwnership: () => ({ ok: true }),
    dispatch: async () => { order.push(n); return { status: 200, obj: { ok: true, n } }; } });
  const a = await m.leaExecutor.enqueue(job(1));
  const b = await m.leaExecutor.enqueue(job(2));
  const c = await m.leaExecutor.enqueue(job(3));
  ok = ok && a.executed === true && b.code === 'QUOTA' && b.switchKey === true
    && c.code === 'QUOTA' && order.join(',') === '1';
  const off = createMounts({ env: {}, dataDir: os.tmpdir(), apiKeyDesk: desk, log: () => {} });
  ok = ok && off.leaExecutor === null && off.apiQueue === null && off.state.leaExecutor === false;
  console.log(`lea-executor unit: executed=${a.executed} quotaPause=${b.code}/${c.code} order=${order} offNull=${off.leaExecutor === null} ok=${ok}`);
  return ok;
}

async function child() {
  const mode = process.argv[3];
  const srv = require('../../../server/ext/server.js');
  const http = srv.createExtServer();
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + http.address().port;
  let n = 0, bad = 0;
  const chk = (name, cond, extra) => { n++; if (!cond) bad++; console.log(`${cond ? 'ok' : 'FAIL'} [${mode}] ${name} ${extra || ''}`); };
  const req = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let j = null; try { j = await r.json(); } catch (e) {}
    return { status: r.status, j };
  };
  const st = srv.mounts().state;
  console.log(`[${mode}] mounts.state=${JSON.stringify(st)}`);
  let r = await req('GET', '/health'); chk('health 200', r.status === 200 && r.j.ok === true, r.status);
  r = await req('GET', '/growth/api/activity');
  chk('growth activity reachable (ledger file present, not launched)', r.status === 200 || r.status === 503, `${r.status} ${JSON.stringify(r.j)}`);
  r = await req('POST', '/recovery/request', { username: 'nobody-r9' });
  chk('recovery/request', mode === 'off' ? r.status === 404 : (r.status === 200 && r.j.ok === true), `${r.status} ${JSON.stringify(r.j)}`);
  r = await req('POST', '/recovery/email/bind', { email: 'a@example.com' });
  chk('recovery/email/bind no-auth', mode === 'off' ? r.status === 404 : r.status === 401, r.status);
  r = await req('POST', '/growth/api/invite-mail', { email: 'a@example.com' });
  chk('invite-mail no-auth 401 (both modes: growth segment)', r.status === 401, r.status);
  r = await req('POST', '/api/feedback', { category: 'bug', text: 'r9 isolation probe' });
  chk('feedback POST', mode === 'off' ? r.status === 404
    : (r.status === 403 && r.j.code === 'FEEDBACK_FORM_CLOSED'), `${r.status} ${JSON.stringify(r.j)}`);
  r = await req('GET', '/api/feedback?id=none');
  chk('feedback GET lookup', mode === 'off' ? r.status === 404 : r.status === 404, `${r.status} ${JSON.stringify(r.j)}`);
  r = await req('GET', '/license/api/account/deletion-status');
  chk('deletion-status no-auth 401 (main existing route)', r.status === 401, r.status);
  r = await req('GET', '/api/lea/v1/nope');
  chk('lea dispatch not broken', [400, 401, 403, 404, 503].includes(r.status), r.status);
  if (mode === 'off') chk('state all off', !st.invite && !st.feedback && !st.apiQueue && st.deletionSweepGate);
  else chk('state all on', st.invite && st.feedback && st.apiQueue && st.deletionSweepGate, JSON.stringify(st.errors));
  // 删号扫掠三态（不处置任何真数据：到期清单为空）
  delete process.env.QFEXT_ACCOUNT_DELETE_EXECUTE;
  let sweep = await srv.mounts().runDeletionSweep();
  chk('sweep off held', sweep.mode === 'off' && sweep.run === false && sweep.code === 'NOT_ARMED', JSON.stringify(sweep.code));
  process.env.QFEXT_ACCOUNT_DELETE_EXECUTE = 'dry';
  sweep = await srv.mounts().runDeletionSweep();
  chk('sweep dry lists only', sweep.mode === 'dry' && sweep.run === false && sweep.dryList.count === 0, JSON.stringify(sweep.dryList));
  process.env.QFEXT_ACCOUNT_DELETE_EXECUTE = '1';
  sweep = await srv.mounts().runDeletionSweep();
  chk('sweep armed blocked w/o approval+clock', sweep.run === false && sweep.code === 'PRECHECK_FAILED',
    JSON.stringify(sweep.blockers));
  // round13：新增 4 项 purge 已接线，armed 前置不得再报其 missing/unavailable
  // （其余旧 blocker：批准/时钟/锁/social/其余步骤语义仍在，整单仍拒绝）
  // 治理未裁定时 armedPrechecks 对 purge 步短路不查步骤，须写一份
  // 治理全裁定的批准文件（绑空 dry 清单哈希）再扫，才能真验步骤接线
  const purge4 = ['revoke-api-keys', 'delete-feedback', 'revoke-automation', 'delete-owned-files'];
  const govIds = ['fence-account','revoke-sessions','revoke-api-keys','revoke-automation',
    'unbind-devices','void-entitlements','delete-profile','delete-theme','delete-feedback',
    'delete-unattributed-feedback','delete-owned-files','clear-registration','clear-freeze-bans',
    'detach-retained','delete-social','delete-account','retain-orders','retain-audit'];
  const nowMs = Date.now();
  fs.writeFileSync(path.join(process.env.QFEXT_DATA_DIR, 'deletion-approval.json'), JSON.stringify({
    id: 'APR-MOUNT-TEST', approver: 'test', approvedAt: nowMs - 1000, expiresAt: nowMs + 3600000,
    scope: 'account-delete-sweep',
    dryListHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', maxBatch: 1,
    governance: Object.fromEntries(govIds.map(id => [id, id.startsWith('retain') ? 'retain' : 'purge'])),
    waivedGaps: ['device-fingerprint']
      .map(id => ({ id, reason: 'test', approver: 'test', expiresAt: nowMs + 3600000 })),
  }));
  sweep = await srv.mounts().runDeletionSweep();
  const bl = sweep.blockers || [];
  chk('purge4 wired in server steps (no missing/semantics/idempotent blocker)',
    purge4.every(id => !bl.some(b => b === 'step-missing:' + id ||
      (b.startsWith('step-semantics') && b.includes(id)) || b === 'step-not-idempotent:' + id)),
    JSON.stringify(bl));
  // revoke-automation 子项未齐整步 unavailable（fail-closed，批 2 登记）；
  // 其余 3 项落点恒在，不得 unavailable
  chk('purge3 available in server steps', purge4.slice(0, 2).concat(purge4[3])
    .every(id => !bl.includes('step-unavailable:' + id)), JSON.stringify(bl));
  chk('feedback purge relay built, route still gated', st.feedbackPurge === true);
  delete process.env.QFEXT_ACCOUNT_DELETE_EXECUTE;
  http.close();
  console.log(`[${mode}] ${n - bad}/${n} pass`);
  process.exit(bad ? 1 : 0);
}
