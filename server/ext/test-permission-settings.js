'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ITEMS, defaults, normalize, allows, itemOf, createStore } = require('./permission-settings');

assert.equal(defaults().master, true);
assert.deepEqual(ITEMS, ['screen', 'input', 'clipboard', 'files', 'audio', 'system',
  'mouse','keyboard','screenshot','snapshot','video','touch','command','dangerousConfirmation']);
assert.equal(defaults().items.dangerousConfirmation,false);
for (const item of ITEMS.filter(k => k !== 'dangerousConfirmation')) {
  assert.equal(defaults().items[item], true, item + ' must default on');
  assert.deepEqual(allows(null, item, { owner: true, credentialValid: true }), { ok: true, approval: 'none', item });
}
assert.equal(allows({ master: false }, 'input', { owner: true, credentialValid: true }).reason, 'master-off');
assert.equal(allows({ items: { system: false } }, 'system', { owner: true, credentialValid: true }).reason, 'item-off');
assert.equal(allows(null, 'input', { owner: false, credentialValid: true }).ok, false);
assert.equal(allows(null, 'input', { owner: true, credentialValid: false }).ok, false);
assert.equal(allows(null, 'input', { owner: true, credentialValid: true, expired: true }).ok, false);
assert.equal(allows(null, 'input', { owner: true, credentialValid: true, revoked: true }).ok, false);
assert.equal(allows(null, 'not-a-feature', { owner: true, credentialValid: true }).ok, false);
assert.deepEqual(normalize({ master: 'yes', items: { input: 0, extra: false } }), defaults());
assert.equal(itemOf('ui.click'), 'input');
assert.equal(itemOf('script.run'), 'system');
assert.equal(itemOf('clipboard.read'), 'clipboard');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-permission-'));
const file = path.join(dir, 'permissions.json');
// GAP-FIX: ledger provisioning is explicit; a missing file fails closed.
assert.equal(createStore(file).check('alice', 'ui.click').ok, false, 'missing ledger -> fail closed');
fs.writeFileSync(file, '{}');
let store = createStore(file);
assert.equal(store.get('alice').generation, 0);
assert.equal(store.check('alice', 'ui.click').ok, true, 'provisioned empty ledger -> default on');
let changed = store.set('alice', { items: { input: false } });
assert.equal(changed.settings.items.input, false);
assert.equal(changed.turnedOff, true);
assert.equal(changed.generation, 1);
assert.equal(store.check('alice', 'ui.click').ok, false, 'off is immediate');
assert.equal(store.check('alice', 'ui.snapshot').ok, true, 'unrelated feature stays on');
store = createStore(file);
assert.equal(store.get('alice').settings.items.input, false, 'setting survives reload');
changed = store.set('alice', { items: { input: true }, master: false });
assert.equal(changed.turnedOff, true);
assert.equal(store.check('alice', 'ui.snapshot').ok, false);
assert.equal(store.set('alice', { master: true }).settings.master, true);
assert.equal(store.check('alice', 'ui.snapshot').approval, 'none');
assert.equal(store.check('alice', 'unknown-command').reason, 'unknown-command');
assert.equal(store.check('alice', 'ui.click').generation, 3);
assert.equal(store.get('bob').settings.master, true, 'other account unaffected');
store.set('alice',{items:{screenshot:false}});
assert.equal(store.check('alice','ui.snapshot').ok,false);
assert.equal(store.check('alice','screen.snapshot').ok,true);
assert.equal(store.check('alice','screen.video').ok,true);
store.set('alice',{items:{screen:false}});
for(const command of ['ui.snapshot','screen.snapshot','screen.video'])assert.equal(store.check('alice',command).ok,false);
fs.writeFileSync(file, '{invalid', 'utf8');
assert.equal(store.check('alice', 'ui.click').reason, 'permission-store-unavailable');
fs.rmSync(dir,{recursive:true,force:true});
console.log('permission-settings: all pass');
