// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaCore}=require('../server/ext/lea/lea-core');
const {createLeaRoutes}=require('../server/ext/lea/lea-routes');
for(const batch of [false,true])for(const mode of ['missing-key','binding-changed','revoked','allowed']){
 test('late receipt follows latest key authority: '+(batch?'batch':'single')+' '+mode,async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-receipt-key-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');
  const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
  const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
  let latest=key,enter,release,count=0;
  const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);
  const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>latest,admit:({key:k})=>k.revoked_at?{ok:false,status:401,code:'QFR_BAD_KEY'}:{ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}},maskKey:()=>'',audit:()=>{},buildEnvelope:(i)=>({fixture:true,command:i.command,params:i.params||{},device_id:i.deviceId}),dispatchEnvelope:async()=>{count++;if(count===1){enter();await wait;}return {ok:true,result:{fixture:'private-result'}}}};
  const route=createLeaRoutes(core,{nodeOnline:async()=>true},{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
  const req={method:'POST',url:'/api/lea/v1/'+(batch?'batches':'execute'),headers:{'idempotency-key':'fixture-receipt-key'},body:{device_id:'fixture-device',...(batch?{steps:[{command:'ui.snapshot'},{command:'ui.snapshot'}]}:{command:'ui.snapshot'})}};
  const res={},pending=route.handle(req,res);await entered;
  if(mode==='missing-key')latest=null;
  if(mode==='binding-changed')latest={...key,binding_epoch:2};
  if(mode==='revoked')latest={...key,revoked_at:Date.now()};
  release();await pending;
  if(mode==='allowed'){assert.equal(res.status,200);assert.match(JSON.stringify(res.obj),/private-result/);return;}
  // GAP-FIX: return boundary re-verifies authority; late receipt is
  // suppressed 409 UNKNOWN, private-result never published.
  assert.equal(res.status,409);assert.doesNotMatch(JSON.stringify(res.obj),/private-result/);
 });
}
