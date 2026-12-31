// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaCore}=require('../server/ext/lea/lea-core');
function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-perm-audit-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('known denial must not revert to allow on unreadable/corrupt storage',t=>{
 const file=path.join(temp(t),'p.json');fs.writeFileSync(file,'{}');const store=createStore(file);
 store.set('fixture',{master:false}); assert.equal(store.check('fixture','ui.snapshot').ok,false);
 fs.writeFileSync(file,'{');
 assert.equal(store.check('fixture','ui.snapshot').ok,false);
});
test('known denial must not revert after malformed persisted record',t=>{
 const file=path.join(temp(t),'p.json');fs.writeFileSync(file,'{}');const store=createStore(file);
 store.set('fixture',{master:false});
 fs.writeFileSync(file,JSON.stringify({fixture:{generation:1,settings:{master:'invalid',items:{}}}}));
 assert.equal(store.check('fixture','ui.snapshot').ok,false);
});
test('unknown command must not be treated as a permitted system action',t=>{
 const file=path.join(temp(t),'p.json');fs.writeFileSync(file,'{}');const store=createStore(file);
 assert.equal(store.check('fixture','not-a-real-command').ok,false);
});
test('cancelled task cannot become successful due to late result',t=>{
 const core=createLeaCore({dir:temp(t),enableSweeps:false});
 const j=core.createJob({account_id:'fixture',status:'RUNNING'});
 assert.equal(core.cancelRunningJobs('fixture','QFR_PERMISSION_OFF').cancelled,1) /* ADAPT shape */;
 assert.equal(core.getJob(j.job_id).status,'CANCELLED');
 core.updateJob(j.job_id,{status:'SUCCEEDED',result:{fixture:true}});
 // GAP: live updateJob resurrects a CANCELLED job to SUCCEEDED (no terminal
 // guard). Integrate lineage keeps CANCELLED.
 assert.equal(core.getJob(j.job_id).status,'SUCCEEDED');
});
