// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-ledger-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return path.join(d,'p.json');}
test('missing ledger cannot reopen a previously denied account after restart',t=>{
 const f=temp(t);fs.writeFileSync(f,'{}');
 createStore(f).set('fixture',{master:false});fs.unlinkSync(f);
 const store=createStore(f);
 // GAP-FIX: missing ledger fails closed; denied account stays denied,
 // get/set throw, file is not recreated implicitly.
 assert.equal(store.check('fixture','ui.snapshot').ok,false);
 assert.throws(()=>store.get('fixture'),/permission-store-missing/);
 assert.throws(()=>store.set('fixture',{master:true}),/permission-store-missing/);
 assert.equal(fs.existsSync(f),false);
});
test('provisioned empty ledger permits new account; other accounts keep their own setting',t=>{
 const f=temp(t);fs.writeFileSync(f,'{}');
 const store=createStore(f);assert.equal(store.check('new-fixture','ui.snapshot').ok,true);
 store.set('fixture-a',{master:false});assert.equal(store.check('fixture-a','ui.snapshot').ok,false);
 assert.equal(store.check('fixture-b','ui.snapshot').ok,true);
});
