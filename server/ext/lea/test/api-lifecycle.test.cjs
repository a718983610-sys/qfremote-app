'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setImmediate:next}=require('node:timers/promises');
const {createLeaCore}=require('../lea-core');
const {keyPlanSource}=require('../key-plans');
const {fixture,device,ok}=require('./ai-session-fixture.cjs');

test('self-service issuance, current device and manual match; personal data stays account scoped', async t=>{
  const {issue,call,core,state}=fixture(t);
  const k=await issue({quota_limit:10,pro:true});
  assert.equal(k.record.quota_limit,null,'client may not supply a plan');
  assert.equal(k.record.pro,true);
  assert.ok(k.manual.includes(k.record.key_id) && k.manual.includes(device));
  assert.equal(k.manual.includes(k.key),false);
  for (const cmd of Object.keys(core.COMMANDS)) assert.ok(k.manual.includes(cmd),cmd);
  for(const method of ['connect','input','keepalive','stream','frame','receipt','close']) {
    assert.ok(k.manual.includes('/control/'+method),method);
  }
  assert.ok(k.manual.includes('X-QFR-Control-Id'));
  assert.ok(k.manual.includes('关旧钥、填新钥、重连、验证'));
  const url='/keys/'+k.key_id+'/manual';
  const inventory=await call('/keys');
  assert.deepEqual(inventory.json.devices,[{device_id:device}]);
  assert.ok(!JSON.stringify(inventory).includes(k.key));
  assert.equal((await call(url,{user:'bob'})).status,404);
  assert.equal((await call(url,{user:null})).status,401);
  assert.equal((await call('/keys',{user:'bob',body:{replace_key_id:k.key_id}})).status,403);
  state.pro={proUntil:Date.now()-1};
  const me=(await call('/me',{key:k.key})).json;
  assert.equal(me.record.pro,false);
  assert.equal(me.record.status,'active');
  assert.equal(me.manual,(await call(url)).json.manual);
  assert.ok(!JSON.stringify(me).includes(k.key));
  state.pro={proUntil:Date.now()+10000};
  assert.equal((await call('/me',{key:k.key})).json.record.pro,true);
  assert.equal((await call('/keys/'+k.key_id+'/revoke',{body:{}})).status,200);
  assert.equal((await call('/me',{key:k.key})).status,401);
  assert.equal((await call(url)).status,404);
});

test('legacy six-item settings migrate without silently enabling an old disabled control', async t=>{
  const {issue,exec,call,dir,permissionStore}=fixture(t);
  fs.writeFileSync(path.join(dir,'permissions.json'),JSON.stringify({alice:{generation:1,settings:{master:true,
    items:{input:false,screen:true,clipboard:true,files:true,audio:true,system:true}}}}));
  const {key}=await issue();
  assert.equal((await exec(key)).json.code,'QFR_PERMISSION_OFF');
  assert.equal((await call('/permissions',{body:{items:{input:true,mouse:false}}})).status,200);
  assert.equal((await exec(key)).status,403);
  assert.equal(permissionStore.check('alice','ui.input').ok,true);
  assert.equal((await call('/permissions',{body:{items:{misspelt:true}}})).status,400);
  await call('/permissions',{body:{items:{mouse:true,dangerousConfirmation:true}}});
  const body={device_id:device,command:'ui.click',params:{dangerous:true}};
  assert.equal((await exec(key,{body})).json.code,'QFR_CONFIRMATION_REQUIRED');
  assert.equal((await exec(key,{body:{...body,confirmed:true}})).status,200);
  await call('/permissions',{body:{items:{keyboard:false,snapshot:false,video:false,touch:false,command:false}}});
  assert.equal(permissionStore.check('alice','ui.snapshot').ok,true);
  for (const cmd of ['ui.input','screen.snapshot','ui.tree','screen.video','ui.touch','script.run']) {
    assert.equal(permissionStore.check('alice',cmd).ok,false,cmd);
  }
  assert.equal(permissionStore.check('bob','ui.click').ok,true);
});

test('paid order cannot be claimed twice; quota exhaustion, final result, expiration and replacement',async t=>{
  let provider;
  const {issue,exec,call,dir,coreOptions,state}=fixture(t,{plan:(...args)=>provider(...args)});
  const file=path.join(dir,'orders.json');
  provider=keyPlanSource(file);
  const order={device_id:device,account_id:'alice',order_id:'paid1',quota_limit:2,
    expires_at:state.now+60000,status:'paid'};
  const write=()=>fs.writeFileSync(file,JSON.stringify({orders:[order]}));
  write();
  const first=await issue({expires_in_days:10,quota_limit:123456});
  assert.equal(first.record.expires_at,order.expires_at);
  assert.equal((await call('/keys',{body:{}})).json.code,'QFR_KEY_PLAN_UNAVAILABLE');
  const idem='repeat-once';
  const sent=await exec(first.key,{idem});
  assert.equal(sent.status,200);
  assert.equal((await exec(first.key,{idem})).json.duplicate,true);
  const last=await exec(first.key);
  assert.equal(last.status,200);
  assert.equal((await exec(first.key)).status,402);
  assert.equal((await call('/jobs/'+last.json.job_id,{key:first.key})).json.job.status,'SUCCEEDED');
  const me=await call('/me',{key:first.key});
  assert.equal(me.json.record.quota_remaining,0);
  assert.equal(me.json.record.status,'quota_exhausted');
  assert.equal(state.sent.length,2);
  await call('/permissions',{body:{items:{mouse:false}}});
  state.now+=61000;
  assert.equal((await exec(first.key)).json.code,'QFR_API_KEY_EXPIRED');
  order.replace_key_id=first.key_id;
  order.expires_at=state.now+120000;
  write();
  const replace={replace_key_id:first.key_id};
  assert.equal((await call('/keys',{body:replace})).status,503,'reusing paid1 must fail');
  order.order_id='paid2';
  write();
  const second=await issue(replace);
  assert.equal(second.record.quota_remaining,2);
  assert.equal(second.record.pro,true);
  assert.equal(second.permissions.items.mouse,false);
  assert.equal(second.record.device_scope,device);
  assert.ok(second.manual.includes(second.key_id) && !second.manual.includes(first.key_id));
  assert.equal((await exec(first.key)).json.code,'QFR_API_KEY_REVOKED');
  assert.equal((await exec(second.key)).json.code,'QFR_PERMISSION_OFF');
  assert.equal((await call('/jobs/'+last.json.job_id,{key:second.key})).status,404);
  assert.equal(createLeaCore(coreOptions).findKeyById(first.key_id).replaced_by,second.key_id);
});

test('concurrent requests sharing one idempotency key can only execute and charge once',async t=>{
  const {issue,exec,channel,core,state}=fixture(t,{plan:()=>({quotaLimit:5})});
  const {key,key_id}=await issue();
  const latch=Promise.withResolvers();
  let count=0;
  channel.nodeOnline=async()=>{ if (++count===2) latch.resolve(true); return latch.promise; };
  const run=()=>exec(key,{idem:'duplicate-call'});
  const replies=await Promise.all([run(),run()]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(state.sent,['ui.click']);
  assert.equal(core.findKeyById(key_id).quota_used,1);
});

test('API 202 returns before host reply and polling stays scoped to the original key',async t=>{
  const {issue,exec,call,state,core}=fixture(t,{plan:()=>({quotaLimit:1})});
  const a=await issue(), b=await issue();
  const host=Promise.withResolvers();
  state.onSend=()=>host.promise;
  const r=await exec(a.key,{async:true});
  assert.equal(r.status,202);
  assert.equal(r.json.confirmed,false);
  const url='/jobs/'+r.json.job_id;
  await next();
  assert.equal((await call(url,{key:a.key})).json.job.status,'RUNNING');
  assert.equal((await call(url,{key:b.key})).status,404);
  host.resolve(ok);
  await next();
  assert.equal(core.getJob(r.json.job_id).status,'SUCCEEDED');
  assert.equal((await call(url,{key:a.key})).json.job.status,'SUCCEEDED');
  assert.equal((await exec(a.key)).json.code,'QFR_QUOTA_EXHAUSTED');
});

for (const reason of ['cancel','permission','rotate','expire','revoke']) {
  test('during handshake: '+reason+' prevents the queued click, leaves no debit',async t=>{
    const {issue,call,exec,state,core}=fixture(t,{plan:()=>({quotaLimit:2,expiresAt:Date.now()+10000})});
    const k=await issue();
    const wait=Promise.withResolvers();
    state.onHandshake=()=>wait.promise;
    const r=await exec(k.key,{async:true});
    assert.equal(r.status,202);
    await next();
    assert.equal(state.handshakes,1);
    if (reason==='cancel') await call('/jobs/'+r.json.job_id+'/cancel',{key:k.key,body:{}});
    if (reason==='permission') await call('/permissions',{body:{items:{mouse:false}}});
    if (reason==='rotate') await issue({replace_key_id:k.key_id});
    if (reason==='expire') state.now+=60000;
    if (reason==='revoke') await call('/keys/'+k.key_id+'/revoke',{body:{}});
    wait.resolve(ok);
    await next();
    assert.deepEqual(state.sent,[]);
    assert.equal(core.findKeyById(k.key_id).quota_used,0);
    assert.ok(['FAILED','CANCELLED'].includes(core.getJob(r.json.job_id).status));
  });
}

test('batch debit is per step and exhausted quota stops further sends',async t=>{
  const {issue,state,call}=fixture(t,{plan:()=>({quotaLimit:2})});
  const {key}=await issue();
  const body={device_id:device,steps:['ui.click','ui.input','ui.snapshot'].map(command=>({command}))};
  const r=await call('/batches',{body,key,async:true});
  assert.equal(r.status,202);
  await next();
  const job=(await call('/jobs/'+r.json.job_id,{key})).json.job;
  assert.equal(job.status,'FAILED');
  assert.equal(job.error_code,'QFR_QUOTA_EXHAUSTED');
  assert.deepEqual(state.sent,['ui.click','ui.input']);
  assert.equal((await call('/me',{key})).json.record.quota_used,2);
});

test('a lost response or socket close does not cause a second click',async t=>{
  const {issue,exec,state}=fixture(t);
  const {key}=await issue();
  state.onSend=()=>{throw Object.assign(Error('svc-response-lost'),{uncertain:true});};
  const r=await exec(key);
  assert.equal(r.status,202);
  assert.equal(r.json.status,'DISPATCH_TIMEOUT');
  assert.deepEqual(state.sent,['ui.click']);
});

test('large image history stays out of both indexes and survives restart, dedup and independent expiry',async t=>{
  const {issue,exec,state,dir,coreOptions,core}=fixture(t);
  const {key,key_id}=await issue();
  const data='abc'.repeat(60000);
  state.onSend=()=>JSON.stringify({ok:true,result:{data,_blobs:{result:'user field'}}});
  const body={device_id:device,command:'ui.snapshot'};
  const idem='picture-1';
  const r=await exec(key,{body,idem});
  assert.equal(r.status,200);
  assert.equal((await exec(key,{body,idem})).json.result.result.data,data);
  assert.equal(state.sent.length,1);
  for (const file of ['jobs.json','idem-seen.json']) {
    assert.ok(fs.statSync(path.join(dir,file)).size<4096);
  }
  const fresh=createLeaCore(coreOptions);
  const lookup=()=>fresh.idemLookup('alice',key_id,idem,core.IDEM_NS.EXEC);
  assert.deepEqual(fresh.getJob(r.json.job_id).result,r.json.result);
  assert.equal(lookup().result.result.result.data,data);
  state.now+=2*86400000;
  fresh.pruneJobs();
  assert.equal(fresh.getJob(r.json.job_id),null);
  assert.equal(lookup().result.result.result.data,data);
  state.now+=10*86400000;
  fresh.pruneJobs();
  assert.equal(lookup(),null);
  assert.deepEqual(fs.readdirSync(path.join(dir,'job-payloads')),[]);
});

test('legacy inline jobs are migrated without losing late replies or interpreting nested input as paths',t=>{
  const {dir,core}=fixture(t);
  const old={job_id:'job_A',status:'RUNNING',results:[{data:'z'.repeat(90000),_blobs:{result:'../keys.json'}}]};
  fs.writeFileSync(path.join(dir,'jobs.json'),JSON.stringify({jobs:{job_A:old}}));
  assert.deepEqual(core.getJob('job_A'),old);
  core.updateJob('job_A',{status:'SUCCEEDED'});
  assert.deepEqual(core.getJob('job_A'),{...old,status:'SUCCEEDED',updated_at:core.getJob('job_A').updated_at});
  core.updateJob('job_A',{results:[]});
  assert.deepEqual(core.getJob('job_A').results,[]);
});

test('a verified login signs an immediately usable binding for the first key, without restoring revoked grants', async t=>{
  let visible=false;
  const {core,channel,issue,call,exec}=fixture(t,{deps:{listVisibleDeviceIds:async()=>visible?[device]:[]}});
  channel.listNodes=async()=>[{_id:'node//'+device}];
  const rebind=()=>call('/devices/'+device+'/rebind',{body:{account_id:'alice',binding_epoch:1}});
  assert.equal((await rebind()).status,403);
  assert.ok(!core.getGrant('alice'));
  visible=true;
  const result=await rebind();
  assert.equal(result.status,200);
  const ticket=result.json.ticket;
  assert.equal(core.verifyTicket(ticket),true);
  assert.equal(ticket.grant_muse_execute,1);
  assert.ok(result.json.revocations.sync_signature);
  const first=await issue();
  assert.equal(ticket.grant_epoch,first.record.grant_epoch);
  assert.equal(ticket.binding_epoch,first.record.binding_epoch);
  assert.equal((await rebind()).json.ticket.grant_epoch,ticket.grant_epoch);
  assert.equal((await exec(first.key)).status,200);
  core.revokeGrant('alice','owner');
  const denied=(await rebind()).json.ticket;
  assert.equal(denied.grant_muse_execute,0);
  assert.ok(core.getGrant('alice').revoked_at);
  assert.notEqual((await call('/keys',{body:{}})).status,200);
});

test('owner sees only unspent exported orders, scoped to this device and the specified predecessor',async t=>{
  const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'qfr-export-test-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const file=path.join(folder,'orders.json');
  const {issue,call,state}=fixture(t,{plan:keyPlanSource(file)});
  const base={account_id:'alice',device_id:device,expires_at:state.now+60000,quota_limit:3,status:'paid'};
  const orders=[{...base,order_id:'first'}, {...base,order_id:'other-host',device_id:'OTHERHOST'},
    {...base,order_id:'pending',status:'reviewing'}, {...base,order_id:'another-account',account_id:'bob'},
    {...base,order_id:'expired',expires_at:state.now}];
  const persist=()=>fs.writeFileSync(file,JSON.stringify({orders}));
  persist();
  const list=async()=>(await call('/keys')).json.plans;
  assert.deepEqual((await list()).available.map(r=>r.order_id),['first','other-host']);
  assert.equal((await call('/keys',{body:{order_id:'other-host'}})).status,503);
  const a=await issue({order_id:'first'});
  const next={...base,replace_key_id:a.key_id,order_id:'next',quota_limit:8};
  orders.push(next,{...next,order_id:'last'});
  persist();
  assert.deepEqual((await list()).available.map(r=>r.order_id),['other-host','next','last']);
  assert.equal((await call('/keys',{body:{order_id:'next'}})).status,503);
  assert.equal((await call('/keys',{body:{replace_key_id:a.key_id}})).status,503);
  const b=await issue({replace_key_id:a.key_id,order_id:'next'});
  assert.equal(b.record.quota_remaining,8);
  assert.equal((await call('/me',{key:a.key})).status,401);
  assert.equal((await call('/keys',{body:{replace_key_id:b.key_id,order_id:'last'}})).status,503);
  orders.push({...next,order_id:'last',quota_limit:null});
  persist();
  assert.equal((await list()).ready,false);
  assert.equal((await call('/me',{key:b.key})).status,200);
});
