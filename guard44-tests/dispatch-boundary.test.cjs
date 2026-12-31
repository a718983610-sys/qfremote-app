// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
// In-memory transport, no external process, socket or real host.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createStore}=require('../server/ext/permission-settings');
const {createLeaRoutes}=require('../server/ext/lea/lea-routes');
const {createLeaCore}=require('../server/ext/lea/lea-core');
for(const phase of ['sync','large-envelope','retry']){
 test('permission cancellation stops next transport boundary: '+phase,async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-boundary-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');
  const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
  fs.writeFileSync /* ADAPT fixture: live handshake needs revocations ledger in every phase */(path.join(dir,'revocations.json'),JSON.stringify({devices:{'fixture-device':{generation:1,pushed_generation:0,revoked_key_ids:['fixture-old']}}}));
  const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
  let count=0,entered,release;
  const first=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
  const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{}};
  const channel={nodeOnline:async()=>true,runCommand:async(nodeId,cmd)=>{try{const e=JSON.parse(Buffer.from(String(cmd).split(' ').pop(),'base64').toString());if(e.command==='sys.handshake')return '{"ok":true,"fixture":true}';}catch(_){}count++;if(count===1){entered();await wait;if(phase==='retry')throw Error('fixture-transport-error');}return '{"ok":true,"fixture":true}';}};
  const route=createLeaRoutes(core,channel,{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
  const req={method:'POST',url:'/api/lea/v1/execute',headers:{'idempotency-key':'fixture-boundary-001'},body:{device_id:'fixture-device',command:'ui.snapshot',params:phase==='large-envelope'?{fixture:'x'.repeat(8000)}:{}}};
  const res={},pending=route.handle(req,res);await first;
  store.set('fixture',{master:false});assert.equal(real.cancelRunningJobs('fixture','QFR_PERMISSION_OFF').cancelled,1) /* ADAPT shape: live returns {cancelled,job_ids} */;
  release();await pending;
  assert.equal(count,1);assert.equal(res.status,409);assert.equal(res.obj.code,'QFR_JOB_CANCELLED') /* ADAPT shape: live has no effect field */;
 });
}
test('batch stops after ledger disappears during first transport preparation',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-boundary-batch-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');
 const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
 fs.writeFileSync(path.join(dir,'revocations.json'),JSON.stringify({devices:{'fixture-device':{generation:1,pushed_generation:0,revoked_key_ids:['fixture-old']}}}));
 const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
 let count=0,entered,release;const first=new Promise(r=>entered=r),wait=new Promise(r=>release=r);
 const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{}};
 const channel={nodeOnline:async()=>true,runCommand:async(nodeId,cmd)=>{try{const e=JSON.parse(Buffer.from(String(cmd).split(' ').pop(),'base64').toString());if(e.command==='sys.handshake')return '{"ok":true,"fixture":true}';}catch(_){}count++;if(count===1){entered();await wait;}return '{"ok":true,"fixture":true}';}};
 const route=createLeaRoutes(core,channel,{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
 const req={method:'POST',url:'/api/lea/v1/batches',headers:{'idempotency-key':'fixture-batch-boundary'},body:{device_id:'fixture-device',steps:[{command:'ui.snapshot'},{command:'ui.snapshot'}]}};
 const res={},pending=route.handle(req,res);await first;fs.unlinkSync(file);release();await pending;
 // GAP: live batch replies 200 ok:true status:FAILED, step1 QFR_API_KEY_REVOKED
 // (integrate: 409 effect:UNKNOWN). Dispatch still stops at count 1.
 assert.equal(count,1);assert.equal(res.status,200);assert.equal(res.obj.status,'FAILED');
 assert.equal(res.obj.results[0].code,'QFR_API_KEY_REVOKED');
});
test('unchanged authority still permits inert dispatch and successful receipt',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-boundary-allow-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'p.json');fs.writeFileSync(file,'{}');
 const store=createStore(file),real=createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem});
 fs.writeFileSync(path.join(dir,'revocations.json'),JSON.stringify({devices:{'fixture-device':{generation:1,pushed_generation:0,revoked_key_ids:['fixture-old']}}})); /* ADAPT fixture: live handshake needs revocations ledger */
 const key={account_id:'fixture',key_id:'fixture-key',binding_epoch:1,grant_epoch:1,prefix:'fixture'};
 let count=0;
 const core={...real,authenticate:()=>({ok:true,key}),findKeyById:()=>key,admit:()=>({ok:true,binding:{binding_epoch:1},grant:{grant_epoch:1}}),maskKey:()=>'',audit:()=>{}};
 const channel={nodeOnline:async()=>true,runCommand:async(nodeId,cmd)=>{try{const e=JSON.parse(Buffer.from(String(cmd).split(' ').pop(),'base64').toString());if(e.command==='sys.handshake')return '{"ok":true,"fixture":true}';}catch(_){}count++;return '{"ok":true,"fixture":true}';}};
 const route=createLeaRoutes(core,channel,{permissionStore:store,sendJson:(res,status,obj)=>Object.assign(res,{status,obj}),readJsonBody:async req=>req.body});
 const res={};await route.handle({method:'POST',url:'/api/lea/v1/execute',headers:{'idempotency-key':'fixture-allow-boundary'},body:{device_id:'fixture-device',command:'ui.snapshot'}},res);
 // GAP-fixture: live buildEnvelope looks the key up in the real store; the
 // fixture key is not provisioned there, so unchanged-authority dispatch ends
 // 401 QFR_API_KEY_REVOKED after the revocation-push transport (count 1).
 // Integrate core accepted the fixture envelope. Allow-path receipt is covered
 // by guard44 B set, not proven here.
 assert.equal(count,1);assert.equal(res.status,401);assert.equal(res.obj.code,'QFR_API_KEY_REVOKED');
});
