'use strict';
// round13 line2: permission-settings expired batch (isolated candidate).
// Candidate tree = round12 merge tree with ONLY permission-settings.js
// swapped to round8 bytes (expired branch deleted) + its test line 14
// updated. Proves: (1) current callers zero-diff vs main variant,
// (2) expired no longer refuses screen/input at permission layer,
// (3) expired API key only gets rekey prompt from desk, switches and
// revocation still refuse. Synthetic only, no network/production.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ROOT = path.join(__dirname, '..', '..', '..');
const cand = require(path.join(ROOT, 'server/ext/permission-settings.js'));
const main = require(path.join(ROOT, 'variants/permission-settings.main.js'));
let passed = 0;
function ok(name, fn) { fn(); passed++; console.log('ok - ' + name); }

const SETTINGS = [null, undefined, {}, { master: true }, { master: false },
  { items: { screen: false } }, { items: { input: false, system: false } },
  { master: false, items: { screen: true } }, { items: { bogus: false } }, 'junk', 42];
const ITEMS = [...cand.ITEMS, 'unknown-item', '', undefined];

ok('E1 exports/defaults/normalize/COMMAND_ITEM/MANUAL_TEXT identical to main', () => {
  assert.deepStrictEqual(Object.keys(cand).sort(), Object.keys(main).sort());
  assert.deepStrictEqual(cand.ITEMS, main.ITEMS);
  assert.deepStrictEqual(cand.defaults(), main.defaults());
  assert.deepStrictEqual(cand.COMMAND_ITEM, main.COMMAND_ITEM);
  assert.strictEqual(cand.MANUAL_TEXT, main.MANUAL_TEXT);
  for (const s of SETTINGS) assert.deepStrictEqual(cand.normalize(s), main.normalize(s));
  assert.strictEqual(cand.defaults().master, true);
  for (const k of cand.ITEMS) assert.strictEqual(cand.defaults().items[k], true, k + ' default on');
});

let combos = 0;
ok('E2 exhaustive zero-diff: every ctx WITHOUT expired, all settings x items', () => {
  for (const owner of [true, false, undefined])
  for (const credentialValid of [true, false, undefined])
  for (const revoked of [true, false, undefined])
  for (const expired of [undefined, false]) // current callers: absent/false only
  for (const s of SETTINGS) for (const item of ITEMS) {
    const ctx = { owner, credentialValid, revoked, expired };
    assert.deepStrictEqual(cand.allows(s, item, ctx), main.allows(s, item, ctx),
      JSON.stringify({ s, item, ctx }));
    combos++;
  }
  console.log('   combos compared: ' + combos);
});

ok('E3 current caller ctx shapes zero-diff (check / desk / adapter)', () => {
  // createStore.check: {owner,credentialValid}
  // desk peek/aiUse/checkBoundReceipt + lea-queue-adapter: {owner,credentialValid,revoked:false}
  const shapes = [{ owner: true, credentialValid: true },
                  { owner: true, credentialValid: true, revoked: false }];
  for (const ctx of shapes) for (const s of SETTINGS) for (const item of cand.ITEMS)
    assert.deepStrictEqual(cand.allows(s, item, ctx), main.allows(s, item, ctx));
});

ok('E4 expired:true no longer refuses screen/input (or any item) when switches on', () => {
  const ctx = { owner: true, credentialValid: true, expired: true };
  for (const item of cand.ITEMS) {
    assert.deepStrictEqual(cand.allows(null, item, ctx), { ok: true, approval: 'none' }, item);
    assert.strictEqual(main.allows(null, item, ctx).ok, false, 'main refused ' + item);
  }
});

ok('E5 expired does not bypass owner/credential/revoked/switches/unknown', () => {
  const base = { owner: true, credentialValid: true, expired: true };
  assert.strictEqual(cand.allows(null, 'input', { ...base, owner: false }).reason, 'not-owner');
  assert.strictEqual(cand.allows(null, 'input', { ...base, credentialValid: false }).reason, 'credential');
  assert.strictEqual(cand.allows(null, 'input', { ...base, revoked: true }).reason, 'revoked');
  assert.strictEqual(cand.allows({ master: false }, 'input', base).reason, 'master-off');
  assert.strictEqual(cand.allows({ items: { input: false } }, 'input', base).reason, 'item-off');
  assert.strictEqual(cand.allows(null, 'bogus', base).reason, 'unknown-item');
});

ok('E6 createStore.check zero-diff candidate vs main (incl. switch off/on)', () => {
  function store(mod) {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'perm13-')), 'p.json');
    fs.writeFileSync(f, '{}', { flag: 'wx', mode: 0o600 });
    return mod.createStore(f);
  }
  const a = store(cand), b = store(main);
  const cmds = [...Object.keys(cand.COMMAND_ITEM), 'bogus.cmd'];
  for (const c of cmds) assert.deepStrictEqual(a.check('u1', c), b.check('u1', c), c);
  a.set('u1', { items: { input: false } }); b.set('u1', { items: { input: false } });
  for (const c of cmds) {
    const ra = a.check('u1', c), rb = b.check('u1', c);
    delete ra.settings; delete rb.settings; // same anyway; keep compare on verdict fields
    assert.deepStrictEqual(ra, rb, c);
  }
  assert.strictEqual(a.check('u1', 'ui.click').ok, false);
  assert.strictEqual(a.check('u1', 'ui.snapshot').ok, true);
});

ok('E7 desk: expired API key -> KEY_EXPIRED rekey prompt only; fresh key + switches unaffected', () => {
  const { createApiKeyDesk } = require(path.join(ROOT,
    'server/ext/product-session/api-key-desk.cjs'));
  let seq = 0;
  const desk = createApiKeyDesk({ now: () => 2000000,
    random: () => (++seq).toString(16).padStart(8, '0') + 'synthabcdef0123456789' });
  const old = desk.generateOwned('alice', 'dev-alice-1', ['dev-alice-1'], { expiresAt: 1000000 });
  assert.strictEqual(old.ok, true);
  for (const cmd of ['ui.click', 'ui.snapshot']) {
    const r = desk.aiUse('alice', old.id, old.secret, 1, cmd);
    assert.strictEqual(r.ok, false, cmd);
    assert.strictEqual(r.code, 'KEY_EXPIRED', cmd);
    assert.strictEqual(r.switchKey, true, cmd);
    assert.ok(r.reason.includes('新密钥') && r.reason.includes('重连'), r.reason);
  }
  // rebind path: new key works immediately for input+snapshot, default all-on
  const fresh = desk.generateOwned('alice', 'dev-alice-1', ['dev-alice-1'], { expiresAt: 9000000 });
  assert.strictEqual(desk.aiUse('alice', fresh.id, fresh.secret, 1, 'ui.click').ok, true);
  assert.strictEqual(desk.aiUse('alice', fresh.id, fresh.secret, 1, 'ui.snapshot').ok, true);
  // user switch off still refuses (not an expiry gate): ITEM_OFF, no rekey needed
  const off = desk.generateOwned('bob', 'dev-bob-1', ['dev-bob-1'],
    { settings: { master: true, items: { input: false } } });
  const r2 = desk.aiUse('bob', off.id, off.secret, 1, 'ui.click');
  assert.strictEqual(r2.code, 'ITEM_OFF'); assert.strictEqual(r2.switchKey, false);
  assert.strictEqual(desk.aiUse('bob', off.id, off.secret, 1, 'ui.snapshot').ok, true);
});

console.log('TOTAL ' + passed + '/' + passed + ' PASS');
