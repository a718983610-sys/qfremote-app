'use strict';
/* round11 deviceId canonicalization + batch slot-hold synthetic tests.
 * No network, no production data: temp dirs + fixture ids only. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const pem = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
const { createStore } = require('../../../server/ext/permission-settings');
const { createLeaCore } = require('../../../server/ext/lea/lea-core');
const { createLeaRoutes } = require('../../../server/ext/lea/lea-routes');
const { createApiKeyDesk, canonicalDeviceId } = require('../../../server/ext/product-session/api-key-desk.cjs');
const { createLeaExecutor } = require('../../../server/ext/product-session/lea-executor.cjs');

let seq = 0, pass = 0;
async function t(name, fn) { await fn(); pass++; console.log('ok -', name); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = () => (++seq).toString(16).padStart(8, '0') + 'synthabcdef0123456789';
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');

function legacyDesk(dataDir) {
  // lookupDevice mimics license-core proveApiDevice: deviceId=token hash.
  return createApiKeyDesk({ random: rnd, dataDir: dataDir || null,
    lookupDevice: (account, deviceId, token) => ({
      lookup: true, bound: true, revoked: false, owner: account,
      deviceId: hash(token), tokenHash: hash(token) }) });
}

(async () => {
  await t('canonical: node// and bare are one identity', async () => {
    assert.equal(canonicalDeviceId('node//dev-a'), 'dev-a');
    assert.equal(canonicalDeviceId(' dev-a '), 'dev-a');
    assert.equal(canonicalDeviceId('node//'), '');
  });

  await t('generateOwned: node// request vs bare owned list not false-refused; row canonical', async () => {
    const desk = createApiKeyDesk({ random: rnd });
    const k = desk.generateOwned('alice', 'node//dev-a', ['dev-a', 'node//dev-b'], { quotaTotal: 10 });
    assert.equal(k.ok, true, JSON.stringify(k));
    assert.equal(k.deviceId, 'dev-a'); assert.equal(k.leaDeviceId, 'dev-a');
    assert.equal(k.deviceIdForm, 'lea-bare');
    assert.match(k.manual, /dev-a/);
    const foreign = desk.generateOwned('alice', 'node//dev-z', ['dev-a']);
    assert.equal(foreign.ok, false); assert.equal(foreign.code, 'NOT_OWNED');
  });

  await t('multi-device: each lea device meters its own desk row (bare and node//)', async () => {
    const desk = createApiKeyDesk({ random: rnd });
    desk.generateOwned('alice', 'dev-a', ['dev-a', 'dev-b'], { quotaTotal: 10 });
    desk.generateOwned('alice', 'node//dev-b', ['dev-a', 'dev-b'], { quotaTotal: 10 });
    let r = desk.aiUseBound('alice', 'node//dev-a', 2, 'ui.click');
    assert.equal(r.metered, true); assert.equal(r.deviceMatch, 'exact'); assert.equal(r.quotaUsed, 2);
    r = desk.aiUseBound('alice', 'dev-b', 3, 'ui.click');
    assert.equal(r.metered, true); assert.equal(r.deviceMatch, 'exact'); assert.equal(r.quotaUsed, 3);
    const items = desk.list('alice').items.filter((i) => !i.revoked);
    assert.equal(items.find((i) => i.leaDeviceId === 'dev-a').quotaUsed, 2);
    assert.equal(items.find((i) => i.leaDeviceId === 'dev-b').quotaUsed, 3);
  });

  await t('legacy token-hash single row: metered via account-single + needsRelink, link backfills, persists', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-r11-'));
    const desk = legacyDesk(dir);
    const tok = 'fixture-device-token-1';
    const k = desk.generate('alice', hash(tok), tok, { quotaTotal: 10 });
    assert.equal(k.ok, true, JSON.stringify(k));
    assert.equal(k.leaDeviceId, null); assert.equal(k.deviceIdForm, 'token-hash');
    let r = desk.aiUseBound('alice', 'node//dev-a', 1, 'ui.click');
    assert.equal(r.metered, true); assert.equal(r.deviceMatch, 'account-single');
    assert.equal(r.needsRelink, true); assert.equal(r.quotaUsed, 1);
    const link = desk.linkLegacyDevice('alice', 'node//dev-a', ['dev-a']);
    assert.equal(link.ok, true); assert.equal(link.alreadyLinked, false);
    r = desk.aiUseBound('alice', 'dev-a', 1, 'ui.click');
    assert.equal(r.deviceMatch, 'exact'); assert.equal(r.needsRelink, false); assert.equal(r.quotaUsed, 2);
    const desk2 = legacyDesk(dir); // reload from disk
    assert.equal(desk2.list('alice').items[0].leaDeviceId, 'dev-a');
    assert.equal(desk2.linkLegacyDevice('alice', 'dev-a', ['dev-a']).alreadyLinked, true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await t('legacy multi-row ambiguous: operation not refused, unmetered+needsRelink; link by deskId then meters', async () => {
    const desk = legacyDesk(null);
    const k1 = desk.generate('alice', hash('tok-11111111'), 'tok-11111111', { quotaTotal: 10 });
    const k2 = desk.generate('alice', hash('tok-22222222'), 'tok-22222222', { quotaTotal: 10 });
    let r = desk.aiUseBound('alice', 'dev-a', 1, 'ui.click');
    assert.equal(r.ok, true); assert.equal(r.metered, false);
    assert.equal(r.deviceMatch, 'ambiguous'); assert.equal(r.needsRelink, true);
    // ambiguous link without deskId refuses only the link
    assert.equal(desk.linkLegacyDevice('alice', 'dev-a', ['dev-a', 'dev-b']).code, 'AMBIGUOUS_LINK');
    // foreign device link refused
    assert.equal(desk.linkLegacyDevice('alice', 'dev-z', ['dev-a', 'dev-b']).code, 'NOT_OWNED');
    assert.equal(desk.linkLegacyDevice('alice', 'dev-a', ['dev-a', 'dev-b'], k1.id).ok, true);
    assert.equal(desk.linkLegacyDevice('alice', 'dev-b', ['dev-a', 'dev-b'], k2.id).ok, true);
    r = desk.aiUseBound('alice', 'node//dev-b', 4, 'ui.click');
    assert.equal(r.metered, true); assert.equal(r.deviceMatch, 'exact'); assert.equal(r.quotaUsed, 4);
    // second row claiming same device refused
    const k3 = desk.generate('alice', hash('tok-33333333'), 'tok-33333333', {});
    assert.equal(desk.linkLegacyDevice('alice', 'dev-a', ['dev-a'], k3.id).code, 'DEVICE_ALREADY_LINKED');
  });

  await t('replaceKey carries leaDeviceId; receipt canonical compare does not hide', async () => {
    const desk = createApiKeyDesk({ random: rnd });
    const k = desk.generateOwned('alice', 'dev-a', ['dev-a'], { quotaTotal: 1 });
    const auth = desk.aiUseBound('alice', 'node//dev-a', 1, 'ui.click');
    assert.equal(desk.checkBoundReceipt('alice', auth.deskId, 'node//dev-a', 'ui.click').visible, true);
    assert.equal(desk.checkBoundReceipt('alice', auth.deskId, 'dev-a', 'ui.click').visible, true);
    const sw = desk.replaceKey('alice', k.id, { quotaTotal: 5 });
    assert.equal(sw.ok, true); assert.equal(sw.leaDeviceId, 'dev-a');
    const r = desk.aiUseBound('alice', 'dev-a', 1, 'ui.click');
    assert.equal(r.deviceMatch, 'exact'); assert.equal(r.quotaUsed, 1);
  });

  // ---- routes-level: ownership presentation + batch slot hold ----
  function rig(onDispatch) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-r11r-'));
    const file = path.join(dir, 'p.json'); fs.writeFileSync(file, '{}');
    const store = createStore(file);
    const real = createLeaCore({ dir, enableSweeps: false, signingKeyPem: pem });
    const desk = createApiKeyDesk({ random: rnd });
    desk.generateOwned('alice', 'fixture-device', ['fixture-device'], { quotaTotal: 100 });
    const key = { account_id: 'alice', key_id: 'lea-key-1', binding_epoch: 1, grant_epoch: 1,
      prefix: 'fx', device_scope: 'fixture-device', scopes: ['muse.execute'] };
    const state = { calls: [], concurrent: 0, maxConcurrent: 0 };
    const core = { ...real,
      authenticate: () => ({ ok: true, key }),
      findKeyById: () => key,
      getBinding: () => ({ account_id: 'alice', state: 'ACTIVE', binding_epoch: 1 }),
      admit: () => ({ ok: true, binding: { binding_epoch: 1 }, grant: { grant_epoch: 1 } }),
      maskKey: () => '', audit: () => {}, buildEnvelope: (e) => ({ command: e.command }),
      dispatchEnvelope: async (channel, env, o) => {
        state.concurrent++; state.maxConcurrent = Math.max(state.maxConcurrent, state.concurrent);
        state.calls.push(env.command);
        if (o && o.beforeTransport && !o.beforeTransport()) { state.concurrent--; return { ok: false, error: new Error('cancelled') }; }
        if (onDispatch) await onDispatch(env, state);
        state.concurrent--;
        return { ok: true, result: { command: env.command } };
      } };
    const executor = createLeaExecutor({ desk });
    const route = createLeaRoutes(core, { nodeOnline: async () => true },
      { permissionStore: store, leaExecutor: executor,
        sendJson: (res, status, obj) => Object.assign(res, { status, obj }),
        readJsonBody: async (req) => req.body });
    let idem = 0;
    const call = async (url, body) => {
      const req = { method: 'POST', url,
        headers: { 'idempotency-key': 'idem-r11-' + (++idem) + '-xxxx' }, body };
      const res = {}; await route.handle(req, res); return res;
    };
    return { dir, desk, executor, state, call,
      quotaUsed: () => desk.list('alice').items.find((r) => !r.revoked).quotaUsed,
      cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  await t('routes: node// device_id presentation passes ownership, meters exact', async () => {
    const r = rig(null);
    const res = await r.call('/api/lea/v1/execute', { device_id: 'node//fixture-device', command: 'ui.click' });
    assert.equal(res.status, 200, JSON.stringify(res.obj));
    assert.equal(r.quotaUsed(), 1);
    const foreign = await r.call('/api/lea/v1/execute', { device_id: 'node//other-device', command: 'ui.click' });
    assert.equal(foreign.status, 403); assert.equal(foreign.obj.code, 'NOT_OWNED');
    assert.equal(r.quotaUsed(), 1);
    r.cleanup();
  });

  await t('batch 202: caller released at 202, FIFO slot held to batch terminal, next command serial after', async () => {
    const r = rig(async (env) => { if (env.command === 'ui.snapshot') await sleep(5300); });
    const t0 = Date.now();
    const batchRes = await r.call('/api/lea/v1/batches',
      { device_id: 'fixture-device', steps: [{ command: 'ui.snapshot' }, { command: 'ui.click' }] });
    const t202 = Date.now() - t0;
    assert.equal(batchRes.status, 202, JSON.stringify(batchRes.obj));
    assert.ok(t202 >= 5000 && t202 < 5300, '202 at ~5s, got ' + t202);
    // next same-key command must not dispatch until batch terminal
    const execP = r.call('/api/lea/v1/execute', { device_id: 'fixture-device', command: 'file.read' });
    await sleep(150);
    assert.deepEqual(r.state.calls, ['ui.snapshot']); // click step + file.read not yet
    const execRes = await execP;
    assert.equal(execRes.status, 200, JSON.stringify(execRes.obj));
    assert.deepEqual(r.state.calls, ['ui.snapshot', 'ui.click', 'file.read']);
    assert.equal(r.state.maxConcurrent, 1);
    assert.equal(r.quotaUsed(), 3); // batch 2 steps + 1, charged once each
    r.cleanup();
  });

  console.log(`TOTAL ${pass}/${pass}`);
})().catch((e) => { console.error(e); process.exit(1); });
