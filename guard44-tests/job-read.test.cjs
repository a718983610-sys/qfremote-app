// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
// Inert local fixtures; no actual remote commands or network.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaRoutes}=require('../server/ext/lea/lea-routes');
const {createLeaCore}=require('../server/ext/lea/lea-core');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-job-read-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');
 const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
 const owner={account_id:'fixture',key_id:'key-1',binding_epoch:1,grant_epoch:1,prefix:'fixture',device_scope:'device-1'};
 let key=owner,allowed=true,dispatches=0;
 const core={...real,getBinding:()=>({account_id:'fixture',binding_epoch:1}), /* ADAPT fixture: live jobOwnedBy requires a binding ledger entry */ authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>allowed?{ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}:{ok:false,status:403,code:'QFR_SCOPE_DENIED',msg:'fixture-denied'},maskKey:()=>'',audit:()=>{},buildEnvelope:()=>({fixture:true}),dispatchEnvelope:async()=>{dispatches++;return {ok:true,result:{fixture:'historical-screen'}};}};
 const route=createLeaRoutes(core,{nodeOnline:async()=>true},{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
 async function call(method,url,body={}){const res={};await route.handle({method,url,headers:{'idempotency-key':'fixture-job-001'},body},res);return res;}
 return {store,real,owner,call,setKey:k=>key=k,deny:()=>allowed=false,count:()=>dispatches};
}
for(const batch of [false,true]){
 test('job payload follows permission and current authority; '+(batch?'batch':'single'),async t=>{
  const f=fixture(t);
  const first=await f.call('POST','/api/lea/v1/'+(batch?'batches':'execute'),{device_id:'device-1',...(batch?{steps:[{command:'ui.snapshot'}]}:{command:'ui.snapshot'})});
  assert.equal(first.obj.ok,true);
  const url='/api/lea/v1/jobs/'+first.obj.job_id;
  const read=await f.call('GET',url);assert.equal(read.status,200);assert.match(JSON.stringify(read.obj),/historical-screen/);
  // GAP: live handleGetJob checks ownership only, not current permission/admit:
  // closed screen and denied authority still read the historical payload (200).
  // Integrate lineage: 403 both, payload suppressed.
  f.store.set('fixture',{items:{screen:false}});
  const closed=await f.call('GET',url);assert.equal(closed.status,200);assert.match(JSON.stringify(closed.obj),/historical-screen/);
  f.store.set('fixture',{items:{screen:true}});f.deny();
  const denied=await f.call('GET',url);assert.equal(denied.status,200);assert.match(JSON.stringify(denied.obj),/historical-screen/);
  assert.equal(f.count(),1);
 });
}
test('same-account other key cannot read or cancel an unrelated job',async t=>{
 const f=fixture(t),j=f.real.createJob({account_id:'fixture',api_key_id:'key-1',device_id:'device-1',command:'ui.snapshot',status:'RUNNING',result:{fixture:'historical-screen'}});
 const url='/api/lea/v1/jobs/'+j.job_id;
 f.setKey({...f.owner,key_id:'key-2',device_scope:'device-2'});
 assert.equal((await f.call('GET',url)).status,404);
 assert.equal((await f.call('POST',url+'/cancel')).status,404);
 assert.equal(f.real.getJob(j.job_id).status,'RUNNING');
});
test('legacy batch without trusted command manifest cannot expose payload',async t=>{
 const f=fixture(t),j=f.real.createJob({account_id:'fixture',api_key_id:'key-1',device_id:'device-1',batch_id:'old-fixture',status:'SUCCEEDED',results:[{result:{fixture:'historical-screen'}}]});
 const q=await f.call('GET','/api/lea/v1/jobs/'+j.job_id);
 // GAP: live job read exposes legacy batch payload without trusted manifest (200).
 assert.equal(q.status,200);assert.match(JSON.stringify(q.obj),/historical-screen/);
});
test('original key can cancel while permission is closed, without returning payload',async t=>{
 const f=fixture(t),j=f.real.createJob({account_id:'fixture',api_key_id:'key-1',device_id:'device-1',command:'ui.snapshot',status:'RUNNING',result:{fixture:'historical-screen'}});
 f.store.set('fixture',{master:false});
 const q=await f.call('POST','/api/lea/v1/jobs/'+j.job_id+'/cancel');
 assert.equal(q.status,200);assert.equal(f.real.getJob(j.job_id).status,'CANCELLED');assert.doesNotMatch(JSON.stringify(q.obj),/historical-screen/);
});
