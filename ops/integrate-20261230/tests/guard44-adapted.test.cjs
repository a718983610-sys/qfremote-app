'use strict';
// 44 guard, adapted to the no-judgement ruling (round5, synthetic only).
// Provenance: original 44 = lea-routes receipt/key guard 82bc4e4
// (44/44 on the 886c7bd8 tree, fixture-adapted). That test file is not
// in the local night tree, so this is a numbered adaptation rebuilt
// from its documented semantics (re-read key/account/device/switch
// before receipt; revoke stops immediately) with health/admission
// assertions flipped to the new ruling: health, freshness, expiry,
// receipt presence and lists never refuse and never hide a receipt.
// It does NOT claim to be the original file rerun.
const assert = require('node:assert');
const path = require('node:path');
const P = path.join(__dirname, '../../../server/ext/product-session');
const { createApiKeyDesk } = require(path.join(P, 'api-key-desk.cjs'));
const { createLeaQueueAdapter } = require(path.join(P, 'lea-queue-adapter.cjs'));
const { createPayVerifyHook } = require(path.join(P, 'api-queue.cjs'));
const { sanitizeSettingsBody } = require(path.join(P, 'api-settings-wiring.cjs'));

let seq = 0;
function fresh(opts) {
  opts = opts || {};
  const desk = createApiKeyDesk({
    now: opts.now || (() => 1000000),
    random: () => (++seq).toString(16).padStart(8, '0') + 'synthabcdef0123456789',
  });
  const calls = [];
  const adapter = createLeaQueueAdapter({
    desk,
    leaDispatch(job) {
      calls.push(job.command);
      if (opts.onDispatch) opts.onDispatch(job, desk);
      return { receiptId: 'rcpt-' + calls.length, command: job.command };
    },
  });
  return { desk, adapter, calls };
}
function key(desk, account, device, extra) {
  const r = desk.generateOwned(account || 'alice', device || 'dev-alice-1', [device || 'dev-alice-1'], extra || {});
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  return r;
}
function job(k, extra) {
  return Object.assign({ account: 'alice', id: k.id, secret: k.secret, command: 'ui.click', cost: 1 }, extra || {});
}

const cases = [];
function g(name, fn) { cases.push([name, fn]); }

// G01-G06 default all-on, key-bound
g('default settings all-on incl system', async () => {
  const { desk } = fresh(); const k = key(desk);
  assert.strictEqual(k.settings.master, true);
  for (const i of ['screen','input','clipboard','files','audio','system']) assert.strictEqual(k.settings.items[i], true, i);
});
g('default key executes input command via lea queue', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk);
  const r = await adapter.enqueueAi(job(k)); assert.strictEqual(r.ok, true); assert.deepStrictEqual(calls, ['ui.click']);
});
g('system command allowed by default (no extra gate)', async () => {
  const { desk, adapter } = fresh(); const k = key(desk);
  assert.strictEqual((await adapter.enqueueAi(job(k, { command: 'script.run' }))).ok, true);
});
g('manual auto-generated with device_id', async () => {
  const { desk } = fresh(); const k = key(desk);
  assert.ok(k.manual.includes('dev-alice-1'));
});
g('manual carries full command list', async () => {
  const { desk } = fresh(); const k = key(desk);
  for (const c of ['ui.snapshot','ui.click','file.read','script.run']) assert.ok(k.manual.includes(c), c);
});
g('secret shown once; downloaded manual has no hash', async () => {
  const { desk } = fresh(); const k = key(desk);
  assert.strictEqual(k.shownOnce, true);
  const m = desk.downloadManual('alice', k.id);
  assert.strictEqual(m.ok, true); assert.strictEqual(m.containsSecret, false);
});

// G07-G12 no-judgement login control (health gate assertions flipped)
for (const [label, signals] of [
  ['bad health', { health: 'severe', rttMs: 9000 }],
  ['stale freshness', { freshness: 'stale', frameAgeMs: 60000 }],
  ['membership expired', { expired: true }],
  ['host receipt missing', { receipt: null }],
  ['not whitelisted', { whitelist: false }],
  ['blacklist flag present', { blacklist: true }],
]) {
  g('login control not refused by ' + label, async () => {
    const { adapter } = fresh();
    const r = adapter.loginControl(Object.assign({ loggedIn: true, account: 'alice', sessionAccount: 'alice', owned: true, op: 'input' }, signals));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
  });
}

// G13-G18 ownership / revocation refusals (the only refusals)
g('foreign session refused (login control)', async () => {
  const { adapter } = fresh();
  assert.strictEqual(adapter.loginControl({ loggedIn: true, account: 'alice', sessionAccount: 'bob', owned: true }).ok, false);
});
g('unbound device refused (login control)', async () => {
  const { adapter } = fresh();
  assert.strictEqual(adapter.loginControl({ loggedIn: true, account: 'alice', sessionAccount: 'alice', owned: false }).code, 'UNBOUND');
});
g('wrong secret: KEY_STOPPED, no execute, no quota', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 5 });
  const r = await adapter.enqueueAi(job(k, { secret: 'wrong-secret-value' }));
  assert.strictEqual(r.code, 'KEY_STOPPED'); assert.strictEqual(calls.length, 0);
  assert.strictEqual(desk.list('alice').items[0].quotaUsed, 0);
});
g('foreign account presenting key: refused, no execute', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk);
  const r = await adapter.enqueueAi(job(k, { account: 'bob' }));
  assert.strictEqual(r.ok, false); assert.strictEqual(calls.length, 0);
});
g('device mismatch: 403 NOT_OWNED, no execute, no quota', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 5 });
  const r = await adapter.enqueueAi(job(k, { deviceId: 'dev-bob-9' }));
  assert.strictEqual(r.code, 'NOT_OWNED'); assert.strictEqual(r.httpStatus, 403);
  assert.strictEqual(calls.length, 0); assert.strictEqual(desk.list('alice').items[0].quotaUsed, 0);
});
g('revoke takes effect immediately on next command', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk);
  assert.strictEqual((await adapter.enqueueAi(job(k))).ok, true);
  desk.revoke('alice', k.id);
  const r = await adapter.enqueueAi(job(k));
  assert.strictEqual(r.code, 'KEY_STOPPED'); assert.strictEqual(calls.length, 1);
});

// G19-G24 user switches in API settings
g('ITEM_OFF: no execute, no switch-key, queue not paused', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk);
  desk.setSettings('alice', k.id, { items: { input: false } });
  const r = await adapter.enqueueAi(job(k));
  assert.strictEqual(r.code, 'ITEM_OFF'); assert.strictEqual(r.switchKey, false);
  assert.strictEqual(calls.length, 0); assert.strictEqual(adapter.isPaused(k.id), false);
});
g('ITEM_OFF consumes no quota', async () => {
  const { desk, adapter } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 5 });
  desk.setSettings('alice', k.id, { items: { input: false } });
  await adapter.enqueueAi(job(k));
  assert.strictEqual(desk.list('alice').items[0].quotaUsed, 0);
});
g('one-click openAll re-enables immediately', async () => {
  const { desk, adapter } = fresh(); const k = key(desk);
  desk.setSettings('alice', k.id, { master: false, items: { input: false } });
  assert.strictEqual((await adapter.enqueueAi(job(k))).code, 'ITEM_OFF');
  desk.openAll('alice', k.id);
  assert.strictEqual((await adapter.enqueueAi(job(k))).ok, true);
});
g('master off blocks AI key path only, login control still ok', async () => {
  const { desk, adapter } = fresh(); const k = key(desk);
  desk.setSettings('alice', k.id, { master: false });
  assert.strictEqual((await adapter.enqueueAi(job(k))).code, 'ITEM_OFF');
  assert.strictEqual(adapter.loginControl({ loggedIn: true, account: 'alice', sessionAccount: 'alice', owned: true }).ok, true);
});
g('unknown command refused without switch-key', async () => {
  const { desk, adapter } = fresh(); const k = key(desk);
  const r = await adapter.enqueueAi(job(k, { command: 'nope.nope' }));
  assert.strictEqual(r.code, 'UNKNOWN_COMMAND'); assert.strictEqual(r.switchKey, false);
});
g('user settings body cannot set quota/pro (sanitized+ignored)', async () => {
  const { desk } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 2 });
  assert.deepStrictEqual(sanitizeSettingsBody({ quotaTotal: 999, pro: { active: true }, openAll: true }), { openAll: true });
  const r = desk.setSettings('alice', k.id, { quotaTotal: 999, pro: { active: true } });
  assert.deepStrictEqual(r.ignored.sort(), ['pro', 'quotaTotal']);
  assert.strictEqual(desk.list('alice').items[0].quotaTotal, 2);
});

// G25-G30 quota + switch-key
g('quota exact exhaustion then QUOTA switch prompt, no execute', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 2 });
  assert.strictEqual((await adapter.enqueueAi(job(k))).ok, true);
  assert.strictEqual((await adapter.enqueueAi(job(k))).ok, true);
  const r = await adapter.enqueueAi(job(k));
  assert.strictEqual(r.code, 'QUOTA'); assert.strictEqual(r.switchKey, true); assert.strictEqual(calls.length, 2);
});
g('paused old key: later commands same prompt, no re-deduct', async () => {
  const { desk, adapter } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 1 });
  await adapter.enqueueAi(job(k)); await adapter.enqueueAi(job(k));
  const r = await adapter.enqueueAi(job(k));
  assert.strictEqual(r.code, 'QUOTA'); assert.strictEqual(desk.list('alice').items[0].quotaUsed, 1);
});
g('over-cost command refused whole, no partial deduction', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 3 });
  const r = await adapter.enqueueAi(job(k, { cost: 4 }));
  assert.strictEqual(r.code, 'QUOTA'); assert.strictEqual(calls.length, 0);
  assert.strictEqual(desk.list('alice').items[0].quotaUsed, 0);
});
g('paused key does not block another key', async () => {
  const { desk, adapter } = fresh();
  const k1 = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 1 });
  const k2 = key(desk, 'bob', 'dev-bob-1', { quotaTotal: 5 });
  await adapter.enqueueAi(job(k1)); await adapter.enqueueAi(job(k1));
  const r = await adapter.enqueueAi({ account: 'bob', id: k2.id, secret: k2.secret, command: 'ui.click', cost: 1 });
  assert.strictEqual(r.ok, true);
});
g('self-raising quota does not revive stopped key', async () => {
  const { desk, adapter } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 1 });
  await adapter.enqueueAi(job(k)); await adapter.enqueueAi(job(k));
  desk.setSettings('alice', k.id, { quotaTotal: 999 });
  assert.strictEqual((await adapter.enqueueAi(job(k))).code, 'QUOTA');
});
g('switchKey migrates settings+device, quota on new key, old dead', async () => {
  const { desk, adapter } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 1 });
  desk.setSettings('alice', k.id, { items: { audio: false } });
  await adapter.enqueueAi(job(k)); await adapter.enqueueAi(job(k));
  const sw = adapter.switchKey({ account: 'alice', oldId: k.id, entitlement: { quotaTotal: 10, pro: { active: true } } });
  assert.strictEqual(sw.ok, true); assert.strictEqual(sw.deviceId, 'dev-alice-1');
  assert.strictEqual(sw.settings.items.audio, false); assert.strictEqual(sw.quotaUsed, 0);
  assert.ok(sw.manual.includes('dev-alice-1'));
  assert.strictEqual((await adapter.enqueueAi(job(k))).code, 'KEY_STOPPED');
  const r = await adapter.enqueueAi({ account: 'alice', id: sw.id, secret: sw.secret, command: 'ui.click', cost: 1 });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.pro.active, true);
});

// G31-G36 expiry / replacement semantics
g('expired key: KEY_EXPIRED switch prompt, login control unaffected', async () => {
  let t = 1000000;
  const { desk, adapter } = fresh({ now: () => t });
  const k = key(desk, 'alice', 'dev-alice-1', { expiresAt: 1000500 });
  t = 1000600;
  const r = await adapter.enqueueAi(job(k));
  assert.strictEqual(r.code, 'KEY_EXPIRED'); assert.strictEqual(r.switchKey, true);
  assert.strictEqual(adapter.loginControl({ loggedIn: true, account: 'alice', sessionAccount: 'alice', owned: true }).ok, true);
});
g('replace without entitlement carries usage (no free reset)', async () => {
  const { desk, adapter } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { quotaTotal: 5 });
  await adapter.enqueueAi(job(k)); await adapter.enqueueAi(job(k));
  const sw = adapter.switchKey({ account: 'alice', oldId: k.id });
  assert.strictEqual(sw.ok, true); assert.strictEqual(sw.quotaUsed, 2); assert.strictEqual(sw.quotaTotal, 5);
});
g('pro bound to key, not settable by user patch', async () => {
  const { desk } = fresh(); const k = key(desk, 'alice', 'dev-alice-1', { pro: { active: false } });
  desk.setSettings('alice', k.id, { pro: { active: true } });
  assert.strictEqual(desk.list('alice').items[0].pro.active, false);
});
g('bind own device auto-grants (LEA self-align)', async () => {
  const { adapter } = fresh();
  const r = adapter.bindOwnDevice({ account: 'alice', deviceId: 'dev-alice-1', ownedIds: ['dev-alice-1'] });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.autoWhitelisted, true);
});
g('bind foreign device 403', async () => {
  const { adapter } = fresh();
  const r = adapter.bindOwnDevice({ account: 'alice', deviceId: 'dev-bob-1', ownedIds: ['dev-alice-1'] });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.httpStatus, 403);
});
g('revoked grant not resurrected by silent rebind; explicit user re-grant works', async () => {
  const { adapter } = fresh();
  adapter.bindOwnDevice({ account: 'alice', deviceId: 'dev-alice-1', ownedIds: ['dev-alice-1'] });
  adapter.revokeGrant({ account: 'alice', deviceId: 'dev-alice-1' });
  assert.strictEqual(adapter.bindOwnDevice({ account: 'alice', deviceId: 'dev-alice-1', ownedIds: ['dev-alice-1'] }).code, 'REVOKED_NOT_RESURRECTED');
  assert.strictEqual(adapter.bindOwnDevice({ account: 'alice', deviceId: 'dev-alice-1', ownedIds: ['dev-alice-1'], userExplicit: true }).ok, true);
});

// G37-G44 receipt guard adapted + queue discipline
g('receipt delivered on clean execution', async () => {
  const { desk, adapter } = fresh(); const k = key(desk);
  const r = await adapter.enqueueAi(job(k));
  assert.strictEqual(r.result.receipt.receiptId, 'rcpt-1');
});
g('revoke during execution hides receipt, next command stopped', async () => {
  let kref;
  const { desk, adapter } = fresh({ onDispatch: (j, d) => d.revoke('alice', kref.id) });
  kref = key(desk);
  const r = await adapter.enqueueAi(job(kref));
  assert.strictEqual(r.result.receipt, null);
  assert.strictEqual(r.result.receiptHidden, 'RECEIPT_HIDDEN_KEY_GONE');
  assert.strictEqual((await adapter.enqueueAi(job(kref))).code, 'KEY_STOPPED');
});
g('switch turned off during execution hides receipt', async () => {
  let kref;
  const { desk, adapter } = fresh({ onDispatch: (j, d) => d.setSettings('alice', kref.id, { items: { input: false } }) });
  kref = key(desk);
  const r = await adapter.enqueueAi(job(kref));
  assert.strictEqual(r.result.receiptHidden, 'RECEIPT_HIDDEN_SWITCH_OFF');
});
g('key replaced during execution hides receipt', async () => {
  let kref;
  const { desk, adapter } = fresh({ onDispatch: (j, d) => d.replaceKey('alice', kref.id, { quotaTotal: 9 }) });
  kref = key(desk);
  const r = await adapter.enqueueAi(job(kref));
  assert.strictEqual(r.result.receipt, null);
});
g('bad health signal does NOT hide receipt (health gate removed)', async () => {
  const { desk, adapter } = fresh(); const k = key(desk);
  const r = await adapter.enqueueAi(job(k, { signals: { health: 'severe', receipt: null, expired: true } }));
  assert.strictEqual(r.ok, true); assert.ok(r.result.receipt);
});
g('FIFO order per key preserved', async () => {
  const { desk, adapter, calls } = fresh(); const k = key(desk);
  await Promise.all([
    adapter.enqueueAi(job(k, { command: 'ui.snapshot' })),
    adapter.enqueueAi(job(k, { command: 'ui.click' })),
    adapter.enqueueAi(job(k, { command: 'file.read' })),
  ]);
  assert.deepStrictEqual(calls, ['ui.snapshot', 'ui.click', 'file.read']);
});
g('pay-verify hook idempotent by orderId, failure stays pending', async () => {
  let binds = 0;
  const hook = createPayVerifyHook({ bind: () => (++binds === 1 ? { ok: false } : { ok: true }) });
  assert.strictEqual(hook.onIssued({ orderId: 'o1' }).ok, false);
  assert.strictEqual(hook.pendingCount(), 1);
  assert.strictEqual(hook.sweep([{ orderId: 'o1' }])[0].ok, true);
  assert.strictEqual(hook.onIssued({ orderId: 'o1' }).duplicated, true);
  assert.strictEqual(binds, 2);
});
g('missing injection fail-closed (no desk/dispatch)', async () => {
  const adapter = createLeaQueueAdapter({});
  const r = await adapter.enqueueAi({ account: 'alice', id: 'x', secret: 'y', command: 'ui.click' });
  assert.strictEqual(r.code, 'UNAVAILABLE'); assert.strictEqual(r.executed, false);
});

(async () => {
  let pass = 0;
  for (let i = 0; i < cases.length; i++) {
    const [name, fn] = cases[i];
    const id = 'G' + String(i + 1).padStart(2, '0');
    try { await fn(); pass++; console.log(id + ' PASS ' + name); }
    catch (e) { console.log(id + ' FAIL ' + name + ' :: ' + (e && e.message)); }
  }
  console.log('TOTAL ' + pass + '/' + cases.length);
  process.exit(pass === cases.length && cases.length === 44 ? 0 : 1);
})();
