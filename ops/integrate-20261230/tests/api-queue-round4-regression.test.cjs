'use strict';
// Synthetic only. Fake desk mirrors round3 api-key-desk.cjs aiUse /
// replaceKey semantics read as text (quota bound to key, ITEM_OFF,
// QUOTA/KEY_EXPIRED/KEY_STOPPED switchKey, migration, old key dead).
const assert = require('assert');
const { createApiQueue, createPayVerifyHook } = require('../../../server/ext/product-session/api-queue.cjs');

let pass = 0;
async function t(name, fn) { await fn(); pass++; console.log('ok -', name); }

function fakeDesk() {
  const keys = new Map();
  return {
    keys,
    add(id, o) { keys.set(id, Object.assign({ id, settings: { openAll: true }, deviceId: 'dev-1', quotaTotal: 2, quotaUsed: 0, stopped: '', revoked: false, pro: { active: false } }, o)); },
    aiUse(account, id, secret, cost, command) {
      const row = keys.get(id);
      if (!row || row.revoked || secret !== 's-' + id) return { ok: false, code: 'KEY_STOPPED', switchKey: true };
      if (row.stopped) return { ok: false, code: row.stopped === 'quota' ? 'QUOTA' : 'KEY_EXPIRED', switchKey: true };
      if (command === 'off-cmd') return { ok: false, code: 'ITEM_OFF', item: 'mouse', switchKey: false, reason: '开关已关闭，一键全开后立即生效，不用换钥。' };
      const n = cost || 1;
      if (row.quotaTotal != null && row.quotaUsed + n > row.quotaTotal) {
        row.stopped = 'quota';
        return { ok: false, code: 'QUOTA', switchKey: true, quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal, quotaRemaining: row.quotaTotal - row.quotaUsed };
      }
      row.quotaUsed += n;
      return { ok: true, quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal, quotaRemaining: row.quotaTotal - row.quotaUsed, deviceId: row.deviceId, settings: row.settings, pro: row.pro };
    },
    replaceKey({ oldId, entitlement }) {
      const old = keys.get(oldId);
      if (!old) return { ok: false, code: 'NOT_FOUND' };
      const id = 'k-new';
      keys.set(id, { id, settings: old.settings, deviceId: old.deviceId, quotaTotal: entitlement.quotaTotal, quotaUsed: 0, stopped: '', revoked: false, pro: entitlement.pro });
      old.revoked = true; old.stopped = 'replaced';
      return { ok: true, id, secret: 's-' + id, manual: 'manual-' + id + '-dev-1', migratedFrom: oldId };
    },
  };
}
function rig(desk) {
  const executed = [];
  const q = createApiQueue({
    authorize: (j) => desk.aiUse(j.account, j.id, j.secret, j.cost, j.command),
    execute: (j) => { executed.push(j.command); return 'done:' + j.command; },
    replaceKey: (a) => desk.replaceKey(a),
  });
  return { q, executed };
}
const job = (id, command, cost) => ({ account: 'u1', id, secret: 's-' + id, command, cost });

(async () => {
  await t('quota exhausts exactly, next command QUOTA prompt, not executed', async () => {
    const desk = fakeDesk(); desk.add('k1'); const { q, executed } = rig(desk);
    assert.strictEqual((await q.enqueue(job('k1', 'snapshot'))).ok, true);
    assert.strictEqual((await q.enqueue(job('k1', 'snapshot'))).quotaRemaining, 0);
    const r = await q.enqueue(job('k1', 'snapshot'));
    assert.strictEqual(r.code, 'QUOTA'); assert.strictEqual(r.switchKey, true);
    assert.strictEqual(r.executed, false); assert.strictEqual(r.aiAction, 'close-old-key');
    assert.match(r.reason, /购买新密钥并重新绑定/); assert.match(r.reason, /关闭旧密钥后重连/);
    assert.deepStrictEqual(executed, ['snapshot', 'snapshot']);
  });

  await t('paused old key: later commands same prompt, no execution, no double deduct', async () => {
    const desk = fakeDesk(); desk.add('k1', { quotaTotal: 1 }); const { q, executed } = rig(desk);
    await q.enqueue(job('k1', 'a'));
    await q.enqueue(job('k1', 'b'));
    const r = await q.enqueue(job('k1', 'c'));
    assert.strictEqual(r.code, 'QUOTA'); assert.strictEqual(r.queued, true);
    assert.strictEqual(desk.keys.get('k1').quotaUsed, 1);
    assert.deepStrictEqual(executed, ['a']); assert.strictEqual(q.isPaused('k1'), true);
  });

  await t('over-quota single command whole-rejected, no partial deduct', async () => {
    const desk = fakeDesk(); desk.add('k1', { quotaTotal: 2 }); const { q, executed } = rig(desk);
    const r = await q.enqueue(job('k1', 'big', 3));
    assert.strictEqual(r.code, 'QUOTA'); assert.strictEqual(desk.keys.get('k1').quotaUsed, 0);
    assert.deepStrictEqual(executed, []);
  });

  await t('ITEM_OFF is user switch: no switchKey, queue not paused, one-click all-on recovers', async () => {
    const desk = fakeDesk(); desk.add('k1'); const { q } = rig(desk);
    const r = await q.enqueue(job('k1', 'off-cmd'));
    assert.strictEqual(r.code, 'ITEM_OFF'); assert.strictEqual(r.switchKey, false);
    assert.strictEqual(q.isPaused('k1'), false);
    assert.strictEqual((await q.enqueue(job('k1', 'snapshot'))).ok, true);
  });

  await t('switchKey migrates settings/device, quota on new key, manual together, old key dead', async () => {
    const desk = fakeDesk(); desk.add('k1', { quotaTotal: 1, settings: { openAll: false, items: { mouse: true } } });
    const { q, executed } = rig(desk);
    await q.enqueue(job('k1', 'a')); await q.enqueue(job('k1', 'b')); // QUOTA
    const sw = q.switchKey({ account: 'u1', oldId: 'k1', entitlement: { quotaTotal: 5, pro: { active: true } } });
    assert.strictEqual(sw.ok, true); assert.strictEqual(sw.id, 'k-new');
    assert.deepStrictEqual(sw.deliverTogether, ['secret', 'manual', 'aiSwitchPrompt']);
    assert.match(sw.manual, /k-new/);
    const nk = desk.keys.get('k-new');
    assert.deepStrictEqual(nk.settings, { openAll: false, items: { mouse: true } });
    assert.strictEqual(nk.deviceId, 'dev-1'); assert.strictEqual(nk.quotaTotal, 5); assert.strictEqual(nk.quotaUsed, 0);
    // old key: queued + fresh both refused, never executed
    assert.strictEqual((await q.enqueue(job('k1', 'c'))).code, 'KEY_STOPPED');
    assert.strictEqual(desk.aiUse('u1', 'k1', 's-k1', 1, 'c').code, 'KEY_STOPPED');
    // new key works, quota counts on new key only
    const r = await q.enqueue(job('k-new', 'c'));
    assert.strictEqual(r.ok, true); assert.strictEqual(r.quotaRemaining, 4);
    assert.deepStrictEqual(executed, ['a', 'c']);
  });

  await t('expired key prompts switch, other key unaffected (per-key FIFO isolation)', async () => {
    const desk = fakeDesk(); desk.add('k1', { stopped: 'expired' }); desk.add('k2');
    const { q, executed } = rig(desk);
    const [a, b] = await Promise.all([q.enqueue(job('k1', 'a')), q.enqueue(job('k2', 'b'))]);
    assert.strictEqual(a.code, 'KEY_EXPIRED'); assert.strictEqual(a.switchKey, true);
    assert.strictEqual(b.ok, true); assert.deepStrictEqual(executed, ['b']);
  });

  await t('missing injections fail closed, nothing executes', async () => {
    const q = createApiQueue({});
    const r = await q.enqueue(job('k1', 'a'));
    assert.strictEqual(r.code, 'UNAVAILABLE'); assert.strictEqual(r.executed, false);
    assert.strictEqual(q.switchKey({ oldId: 'k1' }).code, 'UNAVAILABLE');
  });

  await t('pay-verify hook A: onIssued binds once, replay duplicated, no rebind', async () => {
    let binds = 0;
    const hook = createPayVerifyHook({ bind: () => { binds++; return { ok: true, id: 'k-new' }; } });
    assert.strictEqual(hook.onIssued({ orderId: 'o1' }).ok, true);
    assert.strictEqual(hook.onIssued({ orderId: 'o1' }).duplicated, true);
    assert.strictEqual(binds, 1); assert.strictEqual(hook.pendingCount(), 0);
  });

  await t('pay-verify hook: bind failure stays pending, sweep B retries and binds', async () => {
    let fail = true;
    const hook = createPayVerifyHook({
      bind: () => (fail ? { ok: false, code: 'DEVICE_REQUIRED' } : { ok: true, id: 'k-new' }),
      isBound: () => false,
    });
    assert.strictEqual(hook.onIssued({ orderId: 'o2' }).ok, false);
    assert.strictEqual(hook.pendingCount(), 1);
    fail = false;
    const out = hook.sweep([{ orderId: 'o2' }]);
    assert.strictEqual(out[0].ok, true); assert.strictEqual(hook.pendingCount(), 0);
  });

  await t('sweep B skips already-bound orders (findByPurchaseOrder hit)', async () => {
    let binds = 0;
    const hook = createPayVerifyHook({ bind: () => { binds++; return { ok: true }; }, isBound: (o) => o.orderId === 'o3' });
    hook.sweep([{ orderId: 'o3' }, { orderId: 'o4' }]);
    assert.strictEqual(binds, 1);
  });

  console.log(pass + '/' + pass + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
