'use strict';
/* round5 隔离全链测试：表单显示层 -> HTTP 层 -> 核心 -> 8451 适配器 -> 假 8451。
 * 合成数据、假 fetch、loopback 临时端口；不连生产、不发真邮件、不读密钥。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const form = require('../../../server/ext/feedback/feedback-form-adapter.js');

let pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.log('FAIL ' + name + ' :: ' + (e && e.message)); process.exitCode = 1; }
}
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qf-fb-r5-')); }

// 假 8451：按现行契约校验 Bearer/Idempotency-Key/必填/to，capture 不发信。
function makeFake8451(state) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    state.captures.push({ url, headers: init.headers, body });
    const reply = (status, obj) => ({ ok: status < 300, status, json: async () => obj });
    if (!String(init.headers.Authorization || '').startsWith('Bearer ')) return reply(401, { ok: false, code: 'UNAUTHORIZED' });
    if (init.headers['Idempotency-Key'] !== body.reference) return reply(400, { ok: false, code: 'INVALID_REFERENCE' });
    if (body.to !== 'relay-target@example.invalid') return reply(403, { ok: false, code: 'RECIPIENT_NOT_ALLOWED' });
    if (!body.subject || !body.type || !body.title || !body.description) return reply(400, { ok: false, code: 'INVALID_FEEDBACK' });
    if (state.mode === 'fail') return reply(502, { ok: false, code: 'PROVIDER_REFUSED', id: body.reference });
    return reply(202, { ok: true, id: body.reference, state: 'accepted' });
  };
}

async function serve(handlers, owner) {
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST') handlers.handlePost(req, res);
    else handlers.handleGet(req, res);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, base: 'http://127.0.0.1:' + srv.address().port + '/api/feedback' };
}

(async () => {
  // 1) 默认全关：wiring 默认构建 submit 回关闭、表单层显示暂未开放、无编号
  delete process.env.QFR_FEEDBACK_FORM_ENABLED;
  delete process.env.QFR_FEEDBACK_RELAY_ENABLED;
  const { buildFeedbackRelay } = require('../../../server/ext/feedback/wiring.example.js');
  const closedDir = tmpDir();
  const closed = buildFeedbackRelay({ dataDir: closedDir, resolveOwner: async () => 'owner-a' });
  await t('default-closed: submit FEEDBACK_FORM_CLOSED, form shows closed no id', async () => {
    const r = await closed.relay.submit({ content: '合成反馈' }, { ownerId: 'owner-a' });
    assert.strictEqual(r.code, 'FEEDBACK_FORM_CLOSED');
    const v = form.submitView(r);
    assert.strictEqual(v.state, 'closed'); assert.strictEqual(v.displayId, null);
    assert.ok(v.headline.includes('暂未开放'));
    assert.ok(!fs.existsSync(path.join(closedDir, 'feedback.jsonl')));
  });

  // 2) 开表单+relay（隔离 env 合成值），全链同号
  process.env.QFR_FEEDBACK_FORM_ENABLED = '1';
  process.env.QFR_FEEDBACK_RELAY_ENABLED = '1';
  process.env.QFR_FEEDBACK_RELAY_TO = 'relay-target@example.invalid';
  process.env.QFR_FEEDBACK_RELAY_API_KEY = 'synthetic-test-key';
  const state = { mode: 'ok', captures: [] };
  const dir = tmpDir();
  let currentOwner = 'owner-a';
  const built = buildFeedbackRelay({
    dataDir: dir, fetchImpl: makeFake8451(state),
    resolveOwner: async () => currentOwner,
  });
  const { srv, base } = await serve(built.handlers);
  const storage = { m: {}, getItem(k) { return this.m[k] || null; }, setItem(k, v) { this.m[k] = v; } };
  let displayId = null;
  try {
    await t('e2e same-id: form display = response = stored = relay reference/idempotency/body', async () => {
      const v = await form.submitFeedback({
        endpoint: base, storage,
        payload: { content: '合成反馈内容', platform: 'web', source: 'profile', appVersion: '3.0.0-test', clientRequestId: 'req-1', ownerId: 'spoofed-owner' },
      });
      assert.strictEqual(v.state, 'accepted');
      displayId = v.displayId;
      assert.ok(displayId && form.renderViewHtml(v).includes(displayId));
      const stored = JSON.parse(fs.readFileSync(path.join(dir, 'feedback.jsonl'), 'utf8').trim().split('\n')[0]);
      assert.strictEqual(stored.id, displayId);
      assert.strictEqual(stored.reference, displayId);
      assert.strictEqual(stored.ownerId, 'owner-a'); // body.ownerId 被忽略，会话为准
      const cap = state.captures[0];
      assert.ok(cap.url.endsWith('/relay'));
      assert.strictEqual(cap.body.reference, displayId);
      assert.strictEqual(cap.headers['Idempotency-Key'], displayId);
      assert.ok(cap.body.description.includes('反馈编号：' + displayId));
      assert.ok(!JSON.stringify(v).includes('relay-target')); // 收件地址不进表单层
      assert.ok(!v.detail.includes('已送达') && !v.detail.includes('收件箱')); // accepted 不越级
    });

    await t('reconcile: 8451 accepted without providerId is NOT a discrepancy (round5 fix)', async () => {
      const rec = await built.relay.reconcile();
      assert.strictEqual(rec.ok, true, JSON.stringify(rec.discrepancies));
      assert.strictEqual(rec.rows[0].providerId, null);
      assert.strictEqual(rec.rows[0].providerIdOptional, true);
      assert.strictEqual(rec.rows[0].relayState, 'accepted');
    });

    await t('owner-only lookup: owner sees, other owner generic not-found', async () => {
      currentOwner = 'owner-a';
      const mine = await form.lookupFeedback({ endpoint: base, id: displayId, storage });
      assert.strictEqual(mine.state, 'found'); assert.strictEqual(mine.displayId, displayId);
      currentOwner = 'owner-b';
      const other = await form.lookupFeedback({ endpoint: base, id: displayId, storage: { getItem: () => null } });
      assert.strictEqual(other.state, 'not-found'); assert.strictEqual(other.displayId, null);
      assert.ok(!JSON.stringify(other).includes('合成反馈内容'));
      currentOwner = 'owner-a';
    });

    await t('idempotent resubmit: same owner+clientRequestId same display id, no second relay', async () => {
      const before = state.captures.length;
      const v = await form.submitFeedback({ endpoint: base, storage,
        payload: { content: '合成反馈内容', clientRequestId: 'req-1' } });
      assert.strictEqual(v.displayId, displayId);
      assert.strictEqual(state.captures.length, before);
    });

    await t('relay-failed explicit: 502 keeps id, form shows forwarding failed not delivered', async () => {
      state.mode = 'fail';
      const v = await form.submitFeedback({ endpoint: base, storage,
        payload: { content: '第二条合成反馈', clientRequestId: 'req-2' } });
      assert.strictEqual(v.state, 'recorded-relay-pending');
      assert.strictEqual(v.relayStatus, 'relay-failed');
      assert.ok(v.displayId && v.detail.includes(v.displayId));
      assert.ok(v.detail.includes('转发未成功'));
      const rec = await built.relay.reconcile();
      assert.strictEqual(rec.relayFailed, 1);
      assert.ok(!rec.discrepancies.some(d => d.kind === 'accepted-without-provider-id'));
      state.mode = 'ok';
    });

    await t('anonymous claim: claimToken stored locally, lookup by claim, wrong claim not-found', async () => {
      currentOwner = null;
      const v = await form.submitFeedback({ endpoint: base, storage,
        payload: { content: '匿名合成反馈', clientRequestId: 'req-3' } });
      assert.ok(v.displayId && v.claimToken);
      assert.strictEqual(storage.m['qfFeedbackClaim:' + v.displayId], v.claimToken);
      const byClaim = await form.lookupFeedback({ endpoint: base, id: v.displayId, storage });
      assert.strictEqual(byClaim.state, 'found');
      const wrong = await form.lookupFeedback({ endpoint: base, id: v.displayId, claimToken: 'wrong-token' });
      assert.strictEqual(wrong.state, 'not-found');
      // 落盘只存哈希不存 claim 原文
      const raw = fs.readFileSync(path.join(dir, 'feedback.jsonl'), 'utf8');
      assert.ok(!raw.includes(v.claimToken));
      currentOwner = 'owner-a';
    });
  } finally { srv.close(); }

  // 3) 表单层防编造：三字段不一致/缺失/旧通道 {ok:true} 无编号
  await t('form never invents id: mismatch/missing/legacy-ok-only all display null', async () => {
    const u = '123e4567-e89b-42d3-a456-426614174000';
    const u2 = '123e4567-e89b-42d3-a456-426614174001';
    assert.strictEqual(form.submitView({ ok: true, id: u, feedbackId: u2, reference: u, relayStatus: 'relayed-same-id' }).displayId, null);
    assert.strictEqual(form.submitView({ ok: true }).state, 'id-mismatch'); // 旧 forum 通道形态
    assert.strictEqual(form.submitView({ ok: true, id: 'fbabc123', feedbackId: 'fbabc123', reference: 'fbabc123' }).displayId, null);
    const good = form.submitView({ ok: true, id: u, feedbackId: u, reference: u, relayStatus: 'relay-failed' });
    assert.strictEqual(good.displayId, u); assert.ok(good.detail.includes('转发未成功'));
  });

  await t('no mailto / real mailbox in candidate sources or rendered views', async () => {
    for (const f of ['feedback-form-adapter.js', 'wiring.example.js', 'http-relay-8451-adapter.js']) {
      const src = fs.readFileSync(path.join(__dirname, '../../..', 'server', 'ext', 'feedback', f), 'utf8');
      assert.ok(!src.includes('mailto:'), f);
      assert.ok(!/@gmail\.com|@qq\.com|@163\.com/.test(src), f);
    }
  });

  // 4) reconcile 严格性保留：非豁免 transport 无 providerId 仍报 discrepancy
  await t('reconcile strict for non-exempt transport without providerId', async () => {
    const { createFeedbackRelay } = require('../../../server/ext/feedback/feedback-core.js');
    const relay = createFeedbackRelay({
      dataDir: tmpDir(),
      transport: { name: 'strict-fake', send: async m => ({ ok: true, reference: m.reference, providerId: null }) },
      config: { publicFormEnabled: true, relayEnabled: true },
    });
    await relay.submit({ content: '合成' }, { ownerId: 'o1' });
    const rec = await relay.reconcile();
    assert.strictEqual(rec.ok, false);
    assert.strictEqual(rec.discrepancies[0].kind, 'accepted-without-provider-id');
  });

  console.log(`feedback-adapter: ${pass} passed${process.exitCode ? ' (with failures)' : ''}`);
})();
