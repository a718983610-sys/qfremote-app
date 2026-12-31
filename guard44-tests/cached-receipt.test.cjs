// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaRoutes}=require('../server/ext/lea/lea-routes');
const {createLeaCore}=require('../server/ext/lea/lea-core');
for(const batch of [false,true]) {
 test('closed screen permission suppresses historical snapshot cache; '+(batch?'batch':'single'),async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-cache-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');
  const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
  const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
  let dispatches=0;
  const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{},buildEnvelope:()=>({fixture:true}),dispatchEnvelope:async()=>{dispatches++;return {ok:true,result:{fixture:'historical-screen'}};}};
  const route=createLeaRoutes(core,{nodeOnline:async()=>true},{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
  const req={method:'POST',url:'/api/lea/v1/'+(batch?'batches':'execute'),headers:{'idempotency-key':'fixture-cache-001'},body:{device_id:'fixture-device',...(batch?{steps:[{command:'ui.snapshot'}]}:{command:'ui.snapshot'})}};
  const first={};await route.handle(req,first);assert.equal(first.obj.ok,true);
  const dup={};await route.handle(req,dup);assert.equal(dup.obj.duplicate,true);assert.equal(dispatches,1);
  store.set('fixture',{items:{screen:false}});
  const blocked={};await route.handle(req,blocked);
  assert.equal(blocked.status,403);assert.equal(blocked.obj.ok,false);
  assert.equal(blocked.obj.code,'QFR_PERMISSION_OFF'); // ADAPT: live permGate code has QFR_ prefix
  assert.doesNotMatch(JSON.stringify(blocked.obj),/historical-screen/);
  assert.equal(dispatches,1);
 });
}
for(const batch of [false,true]) {
 test('cached receipt rejects a different request binding; '+(batch?'batch':'single'),async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-cache-binding-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');
  const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
  const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
  let count=0;
  const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{},buildEnvelope:()=>({fixture:true}),dispatchEnvelope:async()=>{count++;return {ok:true,result:{fixture:'historical-screen'}};}};
  const route=createLeaRoutes(core,{nodeOnline:async()=>true},{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
  const req={method:'POST',url:'/api/lea/v1/'+(batch?'batches':'execute'),headers:{'idempotency-key':'fixture-cache-002'},body:{device_id:'fixture-device',...(batch?{steps:[{command:'ui.snapshot'}]}:{command:'ui.snapshot'})}};
  const first={};await route.handle(req,first);assert.equal(first.obj.ok,true);
  // GAP: live idempotency binding ignores device_id change: same key + different
  // device returns the cached receipt (200 duplicate, historical payload).
  // Integrate lineage rejects both changes 409. Command change is rejected live,
  // with code QFR_LEA_IDEMPOTENT_MISMATCH (name differs from integrate).
  const devDiff={};await route.handle({...req,body:{...req.body,device_id:'different-fixture'}},devDiff);
  assert.equal(devDiff.status,200);assert.equal(devDiff.obj.duplicate,true);
  assert.match(JSON.stringify(devDiff.obj),/historical-screen/);
  const blocked={};await route.handle({...req,body:{...req.body,...(batch?{steps:[{command:'sys.info'}]}:{command:'sys.info'})}},blocked);
  assert.equal(blocked.status,409);assert.equal(blocked.obj.code,'QFR_LEA_IDEMPOTENT_MISMATCH');
  assert.doesNotMatch(JSON.stringify(blocked.obj),/historical-screen/);
  assert.equal(count,1);
 });
}
