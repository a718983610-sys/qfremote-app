'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createLicenseCore} = require('../license-core');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-ledger-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return {dir, mirrorFile:path.join(dir,'mirror.json')};
}
for (const invalid of ['{', '{"version":2,"accounts":{"old":{}},"keys":{}}', '{"version":1,"keys":{}}', '{"version":1,"accounts":{},"keys":{},"bans":{}}']) {
  test('D01 refuses invalid ledger without changing bytes: ' + invalid, t => {
    const opts=fixture(t), file=path.join(opts.dir,'state.json');
    fs.writeFileSync(file,invalid);
    assert.throws(()=>createLicenseCore(opts),{code:'LICENSE_STATE_UNAVAILABLE'});
    assert.equal(fs.readFileSync(file,'utf8'),invalid);
  });
}
test('D01 initializes once, preserves accounts and refuses missing ledger on save/restart', t => {
  const opts=fixture(t), file=path.join(opts.dir,'state.json');
  let core=createLicenseCore(opts);
  core.setContact('old','old@example.invalid',Date.now());
  core=createLicenseCore(opts);
  core.setContact('new','new@example.invalid',Date.now());
  assert.equal(JSON.parse(fs.readFileSync(file)).accounts.old.contactEmail,'old@example.invalid');
  fs.unlinkSync(file);
  assert.throws(()=>core.setContact('third','x@example.invalid',Date.now()),{code:'LICENSE_STATE_UNAVAILABLE'});
  assert.equal(fs.existsSync(file),false);
  assert.throws(()=>createLicenseCore(opts),{code:'LICENSE_STATE_UNAVAILABLE'});
});
test('D01 accepts legacy slot values without dropping records', t => {
  const opts=fixture(t), file=path.join(opts.dir,'state.json');
  fs.writeFileSync(file,JSON.stringify({version:1,accounts:{old:{username:'old'}},keys:{k:{slots:{pc:'pc1',mobile:null}}}}));
  const core=createLicenseCore(opts);
  core.setContact('new','new@example.invalid',Date.now());
  const state=JSON.parse(fs.readFileSync(file));
  assert.equal(state.accounts.old.username,'old');
  assert.deepEqual(state.keys.k.slots.pc,['pc1']);
});
