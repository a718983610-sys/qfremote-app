// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
// Real route, store, job and idem logic; no network or host operations.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),crypto=require('node:crypto'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaRoutes}=require('../server/ext/lea/lea-routes');
const {createLeaCore}=require('../server/ext/lea/lea-core');
for(const reply of [{ok:true,result:{late:true}},{ok:false,timeout:true},{ok:false,clientResult:{code:'QFR_FIXTURE_FAILED'}}]){
 test('cancelled batch stops further dispatch and does not publish late result: '+JSON.stringify(reply),async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-batch-late-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
  const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
  let enter,resolve,count=0;
  const entered=new Promise(r=>enter=r),wait=new Promise(r=>resolve=r);
  const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{},
   buildEnvelope:()=>({fixture:true}),dispatchEnvelope:async()=>{count++;if(count===1)return {ok:true,result:{earlier:true}};enter();return wait;}};
  const route=createLeaRoutes(core,{nodeOnline:async()=>true},{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
  const req={method:'POST',url:'/api/lea/v1/batches',headers:{'idempotency-key':'fixture-batch-001'},body:{device_id:'fixture-device',steps:[{command:'ui.snapshot'},{command:'ui.snapshot'},{command:'ui.snapshot'}]}};
  const res={},pending=route.handle(req,res);await entered;
  const job=Object.values(real._test.loadJobs().jobs)[0];
  store.set('fixture',{master:false});assert.equal(real.cancelRunningJobs('fixture','QFR_PERMISSION_OFF').cancelled,1) /* ADAPT shape: live returns {cancelled,job_ids} */;
  resolve(reply);await pending;
  assert.equal(real.getJob(job.job_id).status,'CANCELLED');
  assert.equal(count,2);
  // GAP shape+semantics: live replies 200 ok:true status:CANCELLED with only the earlier
  // step published (integrate: ok:false QFR_PERMISSION_OFF effect:UNKNOWN, no results).
  // Late reply itself is still not published, asserted next.
  assert.equal(res.status,200);assert.equal(res.obj.ok,true);assert.equal(res.obj.status,'CANCELLED');
  assert.equal(res.obj.steps_done,1);assert.equal(res.obj.results.length,1);
  assert.doesNotMatch(JSON.stringify(res.obj),/late/);
  const step=real.idemLookup(key.account_id,key.key_id,'fixture-batch-001-2-'+crypto.createHash('sha256').update(JSON.stringify({device_id:'fixture-device',step:{command:'ui.snapshot'}})).digest('hex').slice(0,12),real.IDEM_NS.STEP);
  assert.equal(step.status,'FAILED');assert.equal(step.result.code,'QFR_JOB_CANCELLED'); /* ADAPT shape: no effect field live */
  const earlier=real.idemLookup(key.account_id,key.key_id,'fixture-batch-001-1-'+crypto.createHash('sha256').update(JSON.stringify({device_id:'fixture-device',step:{command:'ui.snapshot'}})).digest('hex').slice(0,12),real.IDEM_NS.STEP);
  assert.equal(earlier.status,'SUCCEEDED');
  assert.equal(real.idemLookup(key.account_id,key.key_id,'fixture-batch-001-3-'+crypto.createHash('sha256').update(JSON.stringify({device_id:'fixture-device',step:{command:'ui.snapshot'}})).digest('hex').slice(0,12),real.IDEM_NS.STEP),null);
  store.set('fixture',{master:true});
  const dup={};await route.handle(req,dup);
  assert.equal(count,2);assert.equal(dup.obj.ok,false);assert.equal(dup.obj.duplicate,true);assert.equal(dup.obj.status,'FAILED');assert.doesNotMatch(JSON.stringify(dup.obj),/late/); /* ADAPT shape */
 });
}
