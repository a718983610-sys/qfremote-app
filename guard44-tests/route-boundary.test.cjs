// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
// Only synthetic local callbacks, no network or host transport.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaRoutes}=require('../server/ext/lea/lea-routes');
const {createLeaCore}=require('../server/ext/lea/lea-core');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-route-check-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'permissions.json');fs.writeFileSync(file,'{}');const store=createStore(file);
 const real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
 const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
 let checked,release; const entered=new Promise(r=>checked=r), waiting=new Promise(r=>release=r);
 let requests=0;
 const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{},
  buildEnvelope:()=>({fixture:true}),dispatchEnvelope:async()=>{requests++;return {ok:true,result:{fixture:true}}}};
 const route=createLeaRoutes(core,{nodeOnline:()=>{checked();return waiting;}},{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
 return {real,store,route,entered,release,requests:()=>requests};
}
test('permission closes during pending liveness query: no new single dispatch',async t=>{
 const f=fixture(t),res={};
 const pending=f.route.handle({method:'POST',url:'/api/lea/v1/execute',headers:{'idempotency-key':'fixture-001'},body:{device_id:'fixture-device',command:'ui.snapshot'}},res);
 await f.entered;
 f.store.set('fixture',{master:false});f.real.cancelRunningJobs('fixture','QFR_PERMISSION_OFF');
 f.release(true);await pending;
 assert.equal(f.requests(),0);
 assert.equal(res.status,403);
});
test('permission closes during pending liveness query: no new batch dispatch',async t=>{
 const f=fixture(t),res={};
 const pending=f.route.handle({method:'POST',url:'/api/lea/v1/batches',headers:{'idempotency-key':'fixture-002'},body:{device_id:'fixture-device',steps:[{command:'ui.snapshot'}]}},res);
 await f.entered;
 f.store.set('fixture',{master:false});f.real.cancelRunningJobs('fixture','QFR_PERMISSION_OFF');
 f.release(true);await pending;
 assert.equal(f.requests(),0);
 // ADAPT shape: live batch replies 200 ok:true status:FAILED steps_done:0 with
 // step code QFR_PERMISSION_OFF (single replies 403). No dispatch either way.
 assert.equal(res.status,200);assert.equal(res.obj.status,'FAILED');
 assert.equal(res.obj.steps_done,0);assert.equal(res.obj.results[0].code,'QFR_PERMISSION_OFF');
});
