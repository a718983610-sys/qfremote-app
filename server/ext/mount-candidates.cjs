'use strict';
/* QFRemote round9 server 挂载候选（隔离，未部署未合 main，正式 0/8）。
 * server.js 只加三处最小插入：实例化本模块、dispatch 早段调 handle()、
 * 删号扫掠改走 runDeletionSweep()。全部开关默认关：
 *   QFR_INVITE_RECOVERY_ENABLED=1  邀请邮件/找回路由（transport 未配安全降级）
 *   QFR_FEEDBACK_MOUNT_ENABLED=1   /api/feedback（表单/中继仍各自默认关）
 *   （注销状态路由 main 已有 /license/api/account/deletion-status，不重复挂）
 *   QFR_API_QUEUE_ENABLED=1        lea 执行点 executor（round10：FIFO+authorize+dispatch+回执复核）
 * 删号扫掠恒经 deletion-wiring.runSweep 三态门：默认 off 零处置（与现行
 * QFEXT_ACCOUNT_DELETE_EXECUTE 未设时行为一致），dry 只列到期，=1 还须
 * 批准记录+可信时钟+前置全过才处置——比现行 =1 直跑 executeDue 更严。
 * license 冻结字节不动：本模块只调注入的 lic.setContact，不 require license。
 */
const fs = require('fs');
const path = require('path');

function flag(env, name) { return env && env[name] === '1'; }

function createMounts(deps) {
  const d = deps || {};
  const env = d.env || process.env;
  const log = d.log || (() => {});
  const state = { invite: false, feedback: false, deletionSweepGate: false, apiQueue: false, leaExecutor: false, errors: {} };

  // ---- 邀请/找回 ----
  let inviteRoutes = null;
  if (flag(env, 'QFR_INVITE_RECOVERY_ENABLED')) {
    try {
      const recovery = require('./recovery-core').createRecovery({
        dataDir: d.dataDir, transport: d.mailTransport || null,
        lookupEmail: d.accountEmail, accountExists: d.accountExists,
        setContact: (u, email, now) => d.lic.setContact(u, email, now),
        ...(typeof d.accountSelfServiceDeps === 'function' ? d.accountSelfServiceDeps() : {}),
        validateNewPassword: d.validateNewPassword || null, log,
      });
      inviteRoutes = require('./invite-recovery-routes').createInviteRecoveryRoutes({
        growthLedger: d.growthLedger, recovery, transport: d.mailTransport || null,
        resolveAuth: d.resolveAuth, denyIfBanned: d.denyIfBanned,
        sendJson: d.sendJson, readJsonBody: d.readJsonBody, log,
      });
      state.invite = true;
    } catch (e) { state.errors.invite = String(e && e.message || e); log({ ev: 'mount-invite-error', err: state.errors.invite }); }
  }

  // ---- 反馈 ----
  // round13：relay 实例恒建（表单/中继开关仍各自默认关、路由仅
  // QFR_FEEDBACK_MOUNT_ENABLED=1 才挂），使注销 delete-feedback purge
  // 在表单未开时也能处置历史落盘；建 relay 不开表单、不发邮件。
  // 构建失败则 feedbackRelay=null，purge 步 available()=false 整单拒绝。
  let feedbackHandlers = null;
  let feedbackRelay = null;
  try {
    if (!d.dataDir) throw Object.assign(new Error('no-data-dir'), { silent: true });
    const { buildFeedbackRelay } = require('./feedback/wiring.example.js');
    const built = buildFeedbackRelay({
      dataDir: path.join(d.dataDir, 'feedback'),
      resolveOwner: async (req) => { const a = await d.resolveAuth(req); return a ? a.user : null; },
    });
    feedbackRelay = built.relay;
    if (flag(env, 'QFR_FEEDBACK_MOUNT_ENABLED')) {
      feedbackHandlers = built.handlers;
      state.feedback = true;
    }
  } catch (e) { if (!e || !e.silent) { state.errors.feedback = String(e && e.message || e); log({ ev: 'mount-feedback-error', err: state.errors.feedback }); } }
  state.feedbackPurge = !!(feedbackRelay && typeof feedbackRelay.purgeAccount === 'function');
  // 账号归属反馈存储单实例（批 2 双落点第一落点；Bot HTTP 接线批 3
  // 嫁接时共用此实例，避免双实例 list/get 读到已删记录）。
  let accountFeedbackStore = null;
  try {
    if (d.dataDir) {
      accountFeedbackStore = require('./account-feedback.cjs')
        .createFeedbackStore({ dataDir: d.dataDir });
    }
  } catch (e) { state.errors.accountFeedback = String(e && e.message || e); }
  // Batch-3 feedback graft: Bot HTTP handler over the SAME store
  // instance the deletion step purges (no second instance that could
  // list already-deleted records).
  let accountFeedbackHandler = null;
  try {
    accountFeedbackHandler = require('./account-feedback-http.cjs').createFeedbackHandler({
      store: accountFeedbackStore, resolveAuth: d.resolveAuth,
      readJsonBody: d.readJsonBody, sendJson: d.sendJson,
    });
  } catch (e) { state.errors.accountFeedbackHttp = String(e && e.message || e); }
  state.accountFeedback = !!accountFeedbackStore;

  // ---- 注销状态 + 扫掠门 ----
  let deletionWiring = null;
  try { deletionWiring = require('./deletion-wiring.cjs'); } catch (e) { state.errors.deletion = String(e && e.message || e); }
  state.deletionSweepGate = !!deletionWiring && !!d.accountSelfService;

  // main 版 account-selfservice-core 无 listDue（stranger 候选版有）：
  // 用其 _state() 只读垫片补齐，不改 main 字节。
  function svcWithListDue() {
    const svc = d.accountSelfService;
    if (!svc) return null;
    if (typeof svc.listDue === 'function') return svc;
    return Object.assign(Object.create(svc), {
      listDue() {
        const st = typeof svc._state === 'function' ? svc._state() : null;
        const deletions = (st && st.deletions) || {};
        const now = Date.now();
        return Object.keys(deletions)
          .filter((u) => deletions[u] && deletions[u].status === 'pending' && now >= deletions[u].executeAfter)
          .map((u) => ({ username: u, executeAfter: deletions[u].executeAfter }));
      },
    });
  }

  let clockEvidence = null;
  if (env.QFEXT_CLOCK_PROBE === 'chronyc' && d.dataDir) {
    // G9 确认口径：chronyc + 签名心跳双证（不用 timedatectl）。
    // 心跳密钥站长侧落位文件；缺失则证据组不存在、恒不可信。
    try {
      const wiring = require('./deletion-steps-wiring.cjs');
      const key = wiring.readKeyFile(env.QFEXT_CLOCK_HEARTBEAT_KEY_FILE);
      clockEvidence = wiring.createClockEvidence({
        heartbeatFile: path.join(d.dataDir, 'clock-heartbeat.json'),
        heartbeatKey: key,
      });
      if (clockEvidence) {
        clockEvidence.writeHeartbeat();
        const timer = setInterval(() => {
          try { clockEvidence.writeHeartbeat(); } catch { /* 心跳失败即探针不可信 */ }
        }, 60000);
        if (timer.unref) timer.unref();
      }
    } catch (e) { clockEvidence = null; }
  }
  state.clockProbe = !!clockEvidence;
  function clockProbe() {
    // 默认（未开 QFEXT_CLOCK_PROBE=chronyc 或密钥缺失）恒不可信，
    // armed 必被拦（安全默认）；双证齐才可能 trusted。
    if (deletionWiring) {
      return deletionWiring.createAuthorityClock({
        probe: clockEvidence ? () => clockEvidence.probe() : () => null,
      });
    }
    return { check: () => ({ trusted: false, now: Date.now(), reasons: ['no-probe'] }) };
  }

  async function runDeletionSweep() {
    if (!deletionWiring || !d.accountSelfService) return { mode: 'off', run: false, code: 'UNAVAILABLE' };
    let approval = null;
    try {
      const f = d.dataDir && path.join(d.dataDir, 'deletion-approval.json');
      if (f && fs.existsSync(f)) approval = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) { log({ ev: 'mount-deletion-approval-error', err: String(e && e.message || e) }); }
    return deletionWiring.runSweep({
      env, svc: svcWithListDue(),
      steps: typeof d.accountDeletionSteps === 'function' ? d.accountDeletionSteps() : {},
      approval, clock: clockProbe(),
      storageAvailable: typeof d.accountSelfService._storageAvailable === 'function'
        ? d.accountSelfService._storageAvailable() === true : false,
      auditAvailable: true, lockHeld: false,
      audit: (ev) => log(ev),
    });
  }

  // ---- lea executor（round10：lea 真执行点接 FIFO+authorize+dispatch）----
  // 开关关：leaExecutor/apiQueue 恒 null，lea-routes 走原路径。
  // 开关开：server.js 把 leaExecutor 注入 lea-routes deps，execute/
  // batches 经所有权预检→按钥 FIFO→desk authorize（额度/开关）→
  // 原 handler dispatch→回执窄复核。apiQueue 保留为 executor.queue
  // 兼容引用（switchKey/isPaused），不再有 EXECUTOR_NOT_WIRED 占位。
  let apiQueue = null;
  let leaExecutor = null;
  if (flag(env, 'QFR_API_QUEUE_ENABLED')) {
    try {
      const { createLeaExecutor } = require('./product-session/lea-executor.cjs');
      leaExecutor = createLeaExecutor({ desk: d.apiKeyDesk || null });
      apiQueue = leaExecutor.queue;
      state.apiQueue = true;
      state.leaExecutor = true;
    } catch (e) { state.errors.apiQueue = String(e && e.message || e); log({ ev: 'mount-api-queue-error', err: state.errors.apiQueue }); }
  }

  async function handle(req, res, p) {
    if (inviteRoutes && await inviteRoutes.handle(req, res, p)) return true;
    if (feedbackHandlers && p === '/api/feedback') {
      if (req.method === 'POST') { await feedbackHandlers.handlePost(req, res); return true; }
      if (req.method === 'GET') { await feedbackHandlers.handleGet(req, res); return true; }
    }
    return false;
  }

  return { handle, runDeletionSweep, apiQueue, leaExecutor, state,
    feedbackRelay: () => feedbackRelay,
    accountFeedbackStore: () => accountFeedbackStore,
    handleAccountFeedback: (req, res, url) => accountFeedbackHandler
      ? accountFeedbackHandler(req, res, url)
      : d.sendJson(res, 503, { ok: false, code: 'UNAVAILABLE' }) };
}

module.exports = { createMounts };
