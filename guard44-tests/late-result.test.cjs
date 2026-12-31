// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
// No real remote or network: exercise route and stored jobs with inert callback.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaRoutes}=require('../server/ext/lea/lea-routes');
const {createLeaCore}=require('../server/ext/lea/lea-core');
for(const reply of [{ok:true,result:{fixture:true}},{ok:false,timeout:true}]){
 test('cancelled single request suppresses late response and repeat dispatch, reply='+JSON.stringify(reply),async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-late-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
  const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
  let enter,resolve,count=0;
  const entered=new Promise(r=>enter=r),wait=new Promise(r=>resolve=r);
  const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{},
   buildEnvelope:()=>({fixture:true}),dispatchEnvelope:async()=>{count++;enter();return wait;}};
  const route=createLeaRoutes(core,{nodeOnline:async()=>true},{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
  const req={method:'POST',url:'/api/lea/v1/execute',headers:{'idempotency-key':'fixture-003'},body:{device_id:'fixture-device',command:'ui.snapshot'}};
  const res={},pending=route.handle(req,res);await entered;
  const job=Object.values(real._test.loadJobs().jobs)[0];
  store.set('fixture',{master:false});assert.equal(real.cancelRunningJobs('fixture','QFR_PERMISSION_OFF').cancelled,1) /* ADAPT shape: live returns {cancelled,job_ids} */;
  resolve(reply);await pending;
  assert.equal(real.getJob(job.job_id).status,'CANCELLED');
  assert.equal(res.obj.ok,false);
  assert.equal(res.obj.code,'QFR_JOB_CANCELLED'); /* ADAPT shape: live code, no effect field */
  store.set('fixture',{master:true});
  const dup={};await route.handle(req,dup);
  assert.equal(count,1);assert.equal(dup.obj.ok,false);assert.equal(dup.obj.code,'QFR_JOB_CANCELLED'); /* ADAPT shape */
 });
}
