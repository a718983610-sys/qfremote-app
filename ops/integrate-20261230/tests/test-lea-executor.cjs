'use strict';
/* round10 lea executor synthetic tests. No network, no production
 * data, no real account/key: temp dirs + fixture keys only. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const pem = require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
const { createStore } = require('../../../server/ext/permission-settings');
const { createLeaCore } = require('../../../server/ext/lea/lea-core');
const { createLeaRoutes } = require('../../../server/ext/lea/lea-routes');
const { createApiKeyDesk } = require('../../../server/ext/product-session/api-key-desk.cjs');
const { createLeaExecutor } = require('../../../server/ext/product-session/lea-executor.cjs');

let seq = 0, pass = 0;
async function t(name, fn) { await fn(); pass++; console.log('ok -', name); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rig(opts) {
  opts = opts || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-r10-'));
  const file = path.join(dir, 'p.json'); fs.writeFileSync(file, '{}');
  const store = createStore(file);
  const real = createLeaCore({ dir, enableSweeps: false, signingKeyPem: pem });
  const desk = createApiKeyDesk({ random: () => (++seq).toString(16).padStart(8, '0') + 'synthabcdef0123456789' });
  const deskKey = desk.generateOwned('alice', 'fixture-device', ['fixture-device'],
    { quotaTotal: opts.quotaTotal === undefined ? 100 : opts.quotaTotal });
  assert.equal(deskKey.ok, true, JSON.stringify(deskKey));
  const key = { account_id: 'alice', key_id: 'lea-key-1', binding_epoch: 1, grant_epoch: 1, prefix: 'fx', device_scope: 'fixture-device', scopes: ['muse.execute'] };
  const state = { latest: key, calls: [], concurrent: 0, maxConcurrent: 0, onDispatch: opts.onDispatch || null };
  const core = { ...real,
    authenticate: () => ({ ok: true, key }),
    findKeyById: () => state.latest,
    getBinding: () => ({ account_id: 'alice', state: 'ACTIVE', binding_epoch: 1 }),
    admit: () => ({ ok: true, binding: { binding_epoch: 1 }, grant: { grant_epoch: 1 } }),
    maskKey: () => '', audit: () => {}, buildEnvelope: (e) => ({ fixture: true, command: e.command }),
    dispatchEnvelope: async (channel, env, o) => {
      state.concurrent++; state.maxConcurrent = Math.max(state.maxConcurrent, state.concurrent);
      state.calls.push(env.command);
      if (o && o.beforeTransport && !o.beforeTransport()) { state.concurrent--; return { ok: false, error: new Error('cancelled') }; }
      if (state.onDispatch) await state.onDispatch(env, state);
      state.concurrent--;
      return { ok: true, result: { fixture: 'private-result', command: env.command } };
    } };
  const executor = opts.executorOff ? null : createLeaExecutor({ desk });
  const route = createLeaRoutes(core, { nodeOnline: async () => true },
    { permissionStore: store, leaExecutor: executor,
      sendJson: (res, status, obj) => Object.assign(res, { status, obj }),
      readJsonBody: async (req) => req.body });
  let idem = 0;
  async function exec(body, idemKey) {
    const req = { method: 'POST', url: '/api/lea/v1/execute',
      headers: { 'idempotency-key': idemKey || ('idem-r10-' + (++idem) + '-xxxx') },
      body: Object.assign({ device_id: 'fixture-device', command: 'ui.click' }, body || {}) };
    const res = {}; await route.handle(req, res); return res;
  }
  async function batch(steps, idemKey) {
    const req = { method: 'POST', url: '/api/lea/v1/batches',
      headers: { 'idempotency-key': idemKey || ('batch-r10-' + (++idem) + '-xxxx') },
      body: { device_id: 'fixture-device', steps } };
    const res = {}; await route.handle(req, res); return res;
  }
  const quotaUsed = () => desk.list('alice').items.find((r) => !r.revoked).quotaUsed;
  return { dir, store, desk, deskKey, executor, route, state, key, exec, batch, quotaUsed,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

(async () => {
  await t('FIFO per key serializes async dispatch, order preserved', async () => {
    const r = rig({ onDispatch: async (env) => { await sleep(env.command === 'ui.snapshot' ? 40 : 5); } });
    const [a, b, c] = await Promise.all([
      r.exec({ command: 'ui.snapshot' }), r.exec({ command: 'ui.click' }), r.exec({ command: 'file.read' })]);
    assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(c.status, 200);
    assert.deepEqual(r.state.calls, ['ui.snapshot', 'ui.click', 'file.read']);
    assert.equal(r.state.maxConcurrent, 1);
    assert.equal(r.quotaUsed(), 3);
    r.cleanup();
  });

  await t('ownership: foreign device 403 NOT_OWNED, no quota, no dispatch', async () => {
    const r = rig();
    const res = await r.exec({ device_id: 'other-device' });
    assert.equal(res.status, 403); assert.equal(res.obj.code, 'NOT_OWNED');
    assert.equal(r.state.calls.length, 0); assert.equal(r.quotaUsed(), 0);
    r.cleanup();
  });

  await t('quota exhausted: switch-key prompt, paused, nothing executes; login control unaffected', async () => {
    const r = rig({ quotaTotal: 2 });
    assert.equal((await r.exec()).status, 200);
    assert.equal((await r.exec()).status, 200);
    const third = await r.exec();
    assert.equal(third.status, 402); assert.equal(third.obj.code, 'QUOTA');
    assert.equal(third.obj.switchKey, true); assert.equal(third.obj.aiAction, 'close-old-key');
    assert.match(third.obj.msg, /换新密钥/);
    const fourth = await r.exec();
    assert.equal(fourth.obj.code, 'QUOTA'); assert.equal(fourth.obj.switchKey, true);
    assert.equal(r.state.calls.length, 2); assert.equal(r.quotaUsed(), 2);
    // login control: not queued, not quota-gated, signals ignored
    const login = r.executor.loginControl({ loggedIn: true, account: 'alice', sessionAccount: 'alice',
      owned: true, health: 'severe', freshness: 'stale', expired: true, receipt: null, whitelist: false, blacklist: true });
    assert.equal(login.ok, true);
    assert.equal(r.quotaUsed(), 2); assert.equal(r.state.calls.length, 2);
    const foreign = r.executor.loginControl({ loggedIn: true, account: 'alice', sessionAccount: 'bob', owned: true });
    assert.equal(foreign.ok, false);
    r.cleanup();
  });

  await t('switchKey after QUOTA: migrate, new quota, old desk key dead, pause cleared', async () => {
    const r = rig({ quotaTotal: 1 });
    assert.equal((await r.exec()).status, 200);
    assert.equal((await r.exec()).obj.code, 'QUOTA');
    const sw = r.executor.switchKey({ account: 'alice', keyId: 'lea-key-1', oldDeskId: r.deskKey.id,
      entitlement: { quotaTotal: 5, pro: { active: true } } });
    assert.equal(sw.ok, true, JSON.stringify(sw));
    assert.equal(sw.aiAction, 'close-old-key-reconnect-new-key');
    assert.equal(r.desk.verify('alice', r.deskKey.id, r.deskKey.secret).ok, false);
    assert.equal((await r.exec()).status, 200);
    assert.equal(r.quotaUsed(), 1); // new key quota, reset by entitlement
    r.cleanup();
  });

  await t('ITEM_OFF: user switch off, no pause, no quota; openAll restores', async () => {
    const r = rig();
    r.desk.setSettings('alice', r.deskKey.id, { items: { input: false } });
    const res = await r.exec({ command: 'ui.click' });
    assert.equal(res.status, 403); assert.equal(res.obj.code, 'ITEM_OFF'); assert.equal(res.obj.switchKey, false);
    assert.equal(r.state.calls.length, 0); assert.equal(r.quotaUsed(), 0);
    r.desk.openAll('alice', r.deskKey.id);
    assert.equal((await r.exec({ command: 'ui.click' })).status, 200);
    r.cleanup();
  });

  await t('receipt hidden: lea key revoked during dispatch', async () => {
    const r = rig({ onDispatch: async (env, st) => { st.latest = { ...r.key, revoked_at: Date.now() }; } });
    const res = await r.exec();
    assert.equal(res.status, 409); assert.doesNotMatch(JSON.stringify(res.obj), /private-result/);
    r.cleanup();
  });

  await t('receipt hidden: binding epoch changed (key replaced) during dispatch', async () => {
    const r = rig({ onDispatch: async (env, st) => { st.latest = { ...r.key, binding_epoch: 2 }; } });
    const res = await r.exec();
    assert.equal(res.status, 409); assert.doesNotMatch(JSON.stringify(res.obj), /private-result/);
    r.cleanup();
  });

  await t('receipt hidden: account switch closed during dispatch', async () => {
    const r = rig({ onDispatch: async () => { r.store.set('alice', { master: false }); } });
    const res = await r.exec();
    assert.equal(res.status, 409); assert.doesNotMatch(JSON.stringify(res.obj), /private-result/);
    r.cleanup();
  });

  await t('receipt hidden: desk item switch closed during dispatch', async () => {
    const r = rig({ onDispatch: async () => { r.desk.setSettings('alice', r.deskKey.id, { items: { input: false } }); } });
    const res = await r.exec({ command: 'ui.click' });
    assert.equal(res.status, 409); assert.doesNotMatch(JSON.stringify(res.obj), /private-result/);
    r.cleanup();
  });

  await t('signals never refuse/hide: health/freshness/expiry/host-receipt/lists', async () => {
    const r = rig();
    const res = await r.exec({ signals: { health: 'severe', freshness: 'stale', expired: true,
      hostReceipt: null, whitelist: false, blacklist: true } });
    assert.equal(res.status, 200); assert.match(JSON.stringify(res.obj), /private-result/);
    r.cleanup();
  });

  await t('idempotent replay: cached receipt, quota and dispatch once', async () => {
    const r = rig();
    const a = await r.exec({}, 'idem-replay-0001');
    const b = await r.exec({}, 'idem-replay-0001');
    assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(b.obj.duplicate, true);
    assert.equal(r.state.calls.length, 1); assert.equal(r.quotaUsed(), 1);
    r.cleanup();
  });

  await t('batch: cost per step, success; insufficient quota whole-batch switch prompt', async () => {
    const r = rig({ quotaTotal: 3 });
    const ok = await r.batch([{ command: 'ui.snapshot' }, { command: 'ui.click' }]);
    assert.equal(ok.status, 200); assert.equal(r.quotaUsed(), 2);
    const no = await r.batch([{ command: 'ui.snapshot' }, { command: 'ui.click' }]);
    assert.equal(no.status, 402); assert.equal(no.obj.code, 'QUOTA'); assert.equal(no.obj.switchKey, true);
    assert.equal(r.state.calls.length, 2);
    r.cleanup();
  });

  await t('executor off: original path unchanged, no quota touched', async () => {
    const r = rig({ executorOff: true });
    const res = await r.exec();
    assert.equal(res.status, 200); assert.match(JSON.stringify(res.obj), /private-result/);
    assert.equal(r.quotaUsed(), 0);
    r.cleanup();
  });

  console.log(`TOTAL ${pass}/${pass}`);
})().catch((e) => { console.error(e); process.exit(1); });
