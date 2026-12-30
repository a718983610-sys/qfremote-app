'use strict';
/* round13 线1：4 项 purge 接线隔离测试。真实落点模块（api-key-desk /
 * feedback-core / lea-core / files-core）全在临时目录，假 transport，
 * 不碰生产/真账号/真钱。覆盖：四项真删+回读+幂等+他人不受影响、
 * 模块缺失 fail-closed、dry/off/无批准/错哈希零处置、armed 批准
 * 哈希绑定后逐单复核结算、executeOne 只处置该单。 */
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const EXT = path.join(__dirname, '../../..', 'server/ext');
const W = require(path.join(EXT, 'deletion-wiring.cjs'));
const { createDeleteSteps } = require(path.join(EXT, 'account-delete-steps.cjs'));
const { createFeedbackStore } = require(path.join(EXT, 'account-feedback.cjs'));
const PURGE_STEP_IDS = ['revoke-api-keys', 'delete-feedback', 'revoke-automation', 'delete-owned-files'];
const { createApiKeyDesk } = require(path.join(EXT, 'product-session/api-key-desk.cjs'));
const { createFeedbackRelay, createFakeTransport } = require(path.join(EXT, 'feedback/feedback-core.js'));
const { createFilesCore } = require(path.join(EXT, 'files-core.js'));
const { createAccountSelfService } = require(path.join(EXT, 'account-selfservice-core.js'));

let n = 0; const ok = (name, cond, extra) => { assert(cond, name + ' ' + (extra || '')); n++; console.log('PASS', name); };
const A = 'alice@qfremote.top', B = 'bob@qfremote.top';
const T0 = 1_800_000_000_000;

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-purge13-'));
  try {
    /* ---------- 真实落点造数 ---------- */
    const desk = createApiKeyDesk({ dataDir: path.join(dir, 'desk') });
    const kA1 = desk.generateOwned(A, 'dev-a1', ['dev-a1']);
    const kA2 = desk.generateOwned(A, 'dev-a2', ['dev-a2']);
    const kB = desk.generateOwned(B, 'dev-b1', ['dev-b1']);
    ok('desk seeded', kA1.ok && kA2.ok && kB.ok, JSON.stringify([kA1, kA2, kB].map(k => k.code)));

    const relay = createFeedbackRelay({
      dataDir: path.join(dir, 'feedback'), transport: createFakeTransport(),
      config: { publicFormEnabled: true, relayEnabled: true },
    });
    const fA1 = await relay.submit({ content: 'alice secret feedback one' }, { ownerId: A });
    const fA2 = await relay.submit({ content: 'alice secret feedback two' }, { ownerId: A });
    const fB = await relay.submit({ content: 'bob feedback keep' }, { ownerId: B });
    ok('feedback seeded+relayed', fA1.ok && fA2.ok && fB.ok && fA1.relayStatus === 'relayed-same-id');

    const leaDir = path.join(dir, 'lea'); fs.mkdirSync(leaDir, { recursive: true });
    // 票据台账直种子（account_id 大小写形态不一 + 一张已消费 + 他人一张）
    fs.writeFileSync(path.join(leaDir, 'reconnect-tickets.json'), JSON.stringify({ tickets: {
      h1: { account_id: 'Alice@QFRemote.top', api_key_id: 'k_aaaaaaaaaa', device_id: 'dev-a1' },
      h2: { account_id: A, api_key_id: 'k_bbbbbbbbbb', device_id: 'dev-a2' },
      h3: { account_id: A, api_key_id: 'k_cccccccccc', device_id: 'dev-a1', consumed_at: 123 },
      h4: { account_id: B, api_key_id: 'k_dddddddddd', device_id: 'dev-b1' },
    } }));
    const leaCore = require(path.join(EXT, 'lea/lea-core.js')).createLeaCore({ dir: leaDir, log: () => {} });

    const licStub = { readConfig: () => ({}) };
    const fileStage = createFilesCore({ dir: path.join(dir, 'lic'), lic: licStub, log: () => {} });
    const nowMs = Date.now();
    const fileA = fileStage.stage(A, { filename: 'a.txt', toNode: 'node-2', fromNode: 'node-1',
      contentBase64: Buffer.from('alice-file-body').toString('base64') }, nowMs);
    const fileB = fileStage.stage(B, { filename: 'b.txt', toNode: 'node-2', fromNode: 'node-1',
      contentBase64: Buffer.from('bob-file-body').toString('base64') }, nowMs);
    ok('files seeded', fileA.ok && fileB.ok);

    const feedbackStore = createFeedbackStore({ dataDir: path.join(dir, 'account-feedback') });
    feedbackStore.submit(A, 'alice account feedback');
    feedbackStore.submit(B, 'bob account feedback');
    const steps = createDeleteSteps(() => ({ apiKeyDesk: desk, feedbackRelay: relay, feedbackStore, leaCore, fileStage }));
    ok('four steps present', PURGE_STEP_IDS.every(id => typeof steps[id] === 'function'));
    ok('semantics match governance', PURGE_STEP_IDS.every(id =>
      steps[id].semantics === W.GOVERNANCE_18.find(g => g.id === id).semantics &&
      steps[id].idempotent === true &&
      // revoke-automation 子项未齐整步 available=false（批 2 登记），其余可用
      steps[id].available() === (id !== 'revoke-automation')));

    /* ---------- 模块缺失 fail-closed ---------- */
    const missing = createDeleteSteps(() => ({}));
    for (const id of PURGE_STEP_IDS) {
      const r = await missing[id](A);
      ok('missing module NOT_RUN ' + id, r.ok === false && r.code === 'NOT_RUN' && missing[id].available() === false);
    }

    /* ---------- dry/off/无批准/错哈希：零处置 ---------- */
    let now = T0;
    const svc = createAccountSelfService({ dataDir: path.join(dir, 'svc'), now: () => now, coolingMs: 1000 });
    for (const u of [A, B])
      await svc.requestDeletion({ username: u, password: 'pw', confirmText: '注销' },
        { verifyPassword: async () => true });
    now += 2000;
    const clock = W.createAuthorityClock({ now: () => now, monotonic: () => now - T0,
      probe: () => ({ synchronized: true, offsetMs: 5, probedAt: now, source: 'chronyc' }) });
    const calls = [];
    const counting = {};
    for (const id of PURGE_STEP_IDS) { const fn = steps[id];
      const wrapped = async (u) => { calls.push(id + ':' + u); return fn(u); };
      wrapped.semantics = fn.semantics; wrapped.idempotent = true;
      // 测试内模拟 automation 子项齐备以验 armed 结算；生产整步 available=false
      wrapped.available = id === 'revoke-automation' ? () => true : fn.available;
      counting[id] = wrapped;
    }
    // 其余 12 项 purge 用合规假步（本线只验 4 项真接线）
    for (const g of W.GOVERNANCE_18) if (g.kind === 'purge' && !counting[g.id]) {
      const fn = async (u) => { calls.push(g.id + ':' + u); return { ok: true }; };
      fn.semantics = g.semantics; fn.idempotent = true; fn.available = () => true;
      counting[g.id] = fn;
    }
    const dry = await W.runSweep({ env: { QFEXT_ACCOUNT_DELETE_EXECUTE: 'dry' }, svc, steps: counting, clock });
    ok('dry lists 2 due, zero purge calls', dry.code === 'DRY_RUN' && dry.dryList.count === 2 && calls.length === 0);
    ok('dry list hashed', !JSON.stringify(dry.dryList).includes(A));
    const off = await W.runSweep({ env: {}, svc, steps: counting, clock });
    ok('off zero calls', off.code === 'NOT_ARMED' && calls.length === 0);
    const approvalFor = (hash, extra = {}) => ({ id: 'APR-R13', approver: 'parent-line',
      approvedAt: now - 1000, expiresAt: now + 3600000, scope: 'account-delete-sweep',
      dryListHash: hash, maxBatch: 10,
      governance: Object.fromEntries(W.GOVERNANCE_18.map(g => [g.id, g.kind])),
      waivedGaps: W.AUTHORITY_GAPS.map(g => ({ id: g.id, reason: 'test', approver: 'parent-line', expiresAt: now + 3600000 })),
      ...extra });
    const envArmed = { QFEXT_ACCOUNT_DELETE_EXECUTE: '1', QFEXT_SOCIAL_DELETE: '1' };
    const noAppr = await W.runSweep({ env: envArmed, svc, steps: counting, clock,
      storageAvailable: true, auditAvailable: true, lockHeld: true });
    ok('armed no approval blocked, zero calls', noAppr.code === 'PRECHECK_FAILED' &&
      noAppr.blockers.includes('approval-missing') && calls.length === 0);
    const wrongHash = await W.runSweep({ env: envArmed, svc, steps: counting, clock,
      approval: approvalFor('deadbeef'), storageAvailable: true, auditAvailable: true, lockHeld: true });
    ok('armed wrong dry-hash blocked, zero calls', wrongHash.code === 'PRECHECK_FAILED' &&
      wrongHash.blockers.includes('approval-drylist-mismatch') && calls.length === 0);
    // 4 项真接线后 armed 前置不再报这 4 项 blocker；缺模块时恰报 4 个 unavailable
    const preGood = W.armedPrechecks({ env: envArmed, steps: counting, approval: approvalFor(dry.dryList.listHash),
      clockCheck: clock.check(), dryList: dry.dryList, storageAvailable: true, auditAvailable: true, lockHeld: true });
    ok('precheck all-pass with 4 wired', preGood.ok, preGood.blockers.join(','));
    const missingSteps = { ...counting, ...Object.fromEntries(PURGE_STEP_IDS.map(id => [id, missing[id]])) };
    const preMissing = W.armedPrechecks({ env: envArmed, steps: missingSteps, approval: approvalFor(dry.dryList.listHash),
      clockCheck: clock.check(), dryList: dry.dryList, storageAvailable: true, auditAvailable: true, lockHeld: true });
    ok('precheck missing 4 = 4 unavailable blockers',
      preMissing.blockers.length === 4 && preMissing.blockers.every(b => b.startsWith('step-unavailable:')),
      preMissing.blockers.join(','));

    /* ---------- armed 批准哈希绑定 + 逐单复核 ---------- */
    // 第一单执行中把第二单状态改掉（模拟登录取消竞态）：第二单须被
    // 逐单复核跳过、其 purge 步零调用
    const origDeleteAccount = counting['delete-account'];
    counting['delete-account'] = Object.assign(async (u) => {
      const r = await origDeleteAccount(u);
      if (u === A) {
        // journal 快照为副本，竞态模拟须改落盘记录并重算校验和
        const f = path.join(dir, 'svc', 'account-selfservice.json');
        const data = JSON.parse(fs.readFileSync(f, 'utf8'));
        const row = { ...data.deletions[B], status: 'cancelled', cancelledAt: now };
        delete row.checksum;
        row.checksum = require('node:crypto').createHash('sha256')
          .update(JSON.stringify([B, row])).digest('hex');
        data.deletions[B] = row;
        fs.writeFileSync(f, JSON.stringify(data, null, 1));
      }
      return r;
    }, { semantics: 'delete-account', idempotent: true, available: () => true });
    const armed = await W.runSweep({ env: envArmed, svc, steps: counting, clock,
      approval: approvalFor(dry.dryList.listHash),
      storageAvailable: true, auditAvailable: true, lockHeld: true });
    ok('armed settles first only', armed.run && armed.results.length === 2 &&
      armed.results[0].ok && armed.results[0].status === 'executed' &&
      armed.results[1].code === 'NO_LONGER_DUE', JSON.stringify(armed.results.map(r => r.code)));
    ok('per-order recheck: no step calls for skipped order',
      !calls.some(c => c.endsWith(':' + B)), calls.join(','));
    ok('four purge steps ran for A', PURGE_STEP_IDS.every(id => calls.includes(id + ':' + A)));

    /* ---------- 四项真删回读 ---------- */
    ok('api keys revoked+verified', desk.list(A).items.every(i => i.revoked) &&
      desk.verify(A, kA1.id, kA1.secret).ok === false &&
      desk.list(B).items.some(i => !i.revoked) && desk.verify(B, kB.id, kB.secret).ok === true);
    ok('account feedback store purged, bob kept',
      feedbackStore.list(A).length === 0 && feedbackStore.list(B).length === 1);
    ok('feedback purged, lookup gone, bob kept',
      relay.lookup(fA1.id, { ownerId: A }).ok === false &&
      relay.lookup(fB.id, { ownerId: B }).ok === true);
    const fbRaw = fs.readFileSync(path.join(dir, 'feedback/feedback.jsonl'), 'utf8') +
      fs.readFileSync(path.join(dir, 'feedback/feedback-ledger.jsonl'), 'utf8');
    ok('feedback files no alice residue', !fbRaw.includes('alice secret') && !fbRaw.includes(A) &&
      fbRaw.includes('bob feedback keep') && fbRaw.includes('"purged"'));
    const tickets = leaCore._test.loadReconnectTickets().tickets;
    ok('tickets voided (case-insensitive), consumed+bob untouched',
      !!tickets.h1.voided_at && !!tickets.h2.voided_at && !tickets.h3.voided_at && !tickets.h4.voided_at);
    ok('files index+blob purged, bob kept',
      fileStage.sent(A, Date.now()).length === 0 && fileStage.sent(B, Date.now()).length === 1 &&
      fs.readdirSync(path.join(dir, 'lic/file-stage-blobs')).length === 1);

    /* ---------- 幂等重跑 ---------- */
    for (const id of PURGE_STEP_IDS) {
      const r = await steps[id](A);
      ok('idempotent rerun ' + id, r.ok === true, JSON.stringify(r));
    }
    const fbAgain = relay.purgeAccount(A);
    ok('feedback purge counts honest', fbAgain.ok && fbAgain.purged === 0);

    /* ---------- executeOne 只处置该单 + 幂等重放 ---------- */
    const svc2 = createAccountSelfService({ dataDir: path.join(dir, 'svc2'), now: () => now, coolingMs: 1000 });
    for (const u of ['c@qfremote.top', 'd@qfremote.top'])
      await svc2.requestDeletion({ username: u, password: 'pw', confirmText: '注销' },
        { verifyPassword: async () => true });
    now += 2000;
    const seen = [];
    const fakeSteps = {};
    for (const g of W.GOVERNANCE_18) if (g.kind === 'purge') {
      const fn = async (u) => { seen.push(g.id + ':' + u); return { ok: true }; };
      fn.semantics = g.semantics; fn.idempotent = true; fn.available = () => true;
      fakeSteps[g.id] = fn;
    }
    const one = await svc2.executeOne('c@qfremote.top', { steps: fakeSteps, idempotencyKey: 'k-c' });
    ok('executeOne only that order', one.ok && svc2.deletionStatus('c@qfremote.top').status === 'executed' &&
      svc2.deletionStatus('d@qfremote.top').status === 'pending' &&
      seen.every(c => c.endsWith(':c@qfremote.top')) && seen.length === 16);
    const replay = await svc2.executeOne('c@qfremote.top', { steps: fakeSteps, idempotencyKey: 'k-c' });
    ok('executeOne idempotent replay', replay.ok && replay.code === 'ALREADY_EXECUTED' && seen.length === 16);
    const notDue = await svc2.executeOne('nobody@qfremote.top', { steps: fakeSteps, idempotencyKey: 'k-x' });
    ok('executeOne unknown NO_LONGER_DUE', !notDue.ok && notDue.code === 'NO_LONGER_DUE');

    /* ---------- files pin 住整单失败、释放后成功 ---------- */
    const got = fileStage.blobPathFor(B, fileB.id, Date.now());
    ok('blob pin acquired', !!got);
    const pinnedPurge = await steps['delete-owned-files'](B);
    ok('pinned purge fails closed, index kept', pinnedPurge.ok === false && pinnedPurge.code === 'FILE_BUSY' /* batch3 F08 candidate code, was PINNED */ &&
      fileStage.sent(B, Date.now()).length === 1);
    got.release();
    const afterRelease = await steps['delete-owned-files'](B);
    ok('purge after pin release', afterRelease.ok && fileStage.sent(B, Date.now()).length === 0);

    /* ---------- feedback 损坏行整单拒绝不改写 ---------- */
    fs.appendFileSync(path.join(dir, 'feedback/feedback.jsonl'), 'not-json{\n');
    const corrupt = relay.purgeAccount(B);
    ok('corrupt store purge refused', corrupt.ok === false && corrupt.code === 'STORE_CORRUPT' &&
      fs.readFileSync(path.join(dir, 'feedback/feedback.jsonl'), 'utf8').includes('bob feedback keep'));

    console.log('ALL PASS ' + n + '/' + n);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
