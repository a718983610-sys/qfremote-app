'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {openAccountRuntime}=require('./account-runtime-v3.cjs');
const {DAY}=require('./account-deletion-v3.cjs');
function setup(t,overrides={}){
  const root=mkdtempSync(join(tmpdir(),'qfr-tests-'));
  const file=join(root,'identity.sqlite');
  let now=1800000000000;
  const opts={file,clock:()=>now,intervalMs:20,serverIPs:['8.8.8.8'],
    verifyEnrollment:(receipt,subject)=>receipt==='local-proof'?{subject,device:'home-pc',revision:1,
      expires:now+1000,fingerprint:'a'.repeat(64)}:null,...overrides};
  let runtime=openAccountRuntime(opts);
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();runtime.close();rmSync(root,{recursive:true,force:true});});
  return {db,get service(){return runtime;},tick:ms=>{now+=ms;},restart(){runtime.close();runtime=openAccountRuntime(opts);}};
}
const input={action:'register',account:'owner1',password:'isolated-password',ip:'93.184.216.34'};
test('timer after restart erases sessions, keys, fingerprint, registration and restrictions; same PC and IP register again',async t=>{
  const f=setup(t);
  const {token}=await f.service.signIn(input);
  const subject=f.service.session(token);
  f.service.enroll(token,'local-proof');
  const key=f.service.generate(token,'home-pc');
  assert.ok(f.service.authorize(key.secret,key.device));
  assert.equal((await f.service.requestDeletion(token,'注销')).status,'pending');
  f.db.prepare('INSERT INTO restrictions VALUES(?,?)').run(subject,'test-frozen');
  f.restart();f.tick(15*DAY);
  for(let i=0;i<40&&f.db.prepare('SELECT 1 FROM accounts').get();i++)await delay(25);
  for(const name of ['accounts','sessions','devices','api_keys','restrictions','registration','cancellation']){
    assert.equal(f.db.prepare('SELECT count(*) n FROM '+name).get().n,0,name);
  }
  const again=await f.service.signIn(input);
  f.service.enroll(again.token,'local-proof');
  assert.notEqual(f.service.session(again.token),subject);
  assert.equal(f.service.authorize(key.secret,key.device),false);
});
test('only a verified fresh login cancels and the original deadline never blocks later login',async t=>{
  const f=setup(t);
  const {token}=await f.service.signIn(input);
  assert.equal((await f.service.requestDeletion(token,'no')).status,'invalid_confirmation');
  await f.service.requestDeletion(token,'注销');f.restart();f.tick(15*DAY-1);
  const login={...input,action:'login'};
  await assert.rejects(f.service.signIn({...login,password:'incorrect'}));
  assert.ok(f.db.prepare('SELECT due FROM cancellation').get().due);
  await f.service.signIn(login);f.tick(2);f.restart();
  await f.service.signIn(login);
  assert.equal(f.service.sweep().deleted,0);
});
test('shared exit works, internal and server IPs omitted, foreign key access denied, revoke takes effect immediately',async t=>{
  const f=setup(t);
  const {token}=await f.service.signIn(input);
  const other=await f.service.signIn({...input,account:'another'});
  await f.service.signIn({...input,account:'private',ip:'10.0.0.1'});
  await f.service.signIn({...input,account:'server',ip:'8.8.8.8'});
  assert.deepEqual(f.db.prepare('SELECT ip FROM registration').all().map(r=>r.ip),[input.ip,input.ip]);
  assert.throws(()=>f.service.enroll(token,'unconfirmed'));
  f.service.enroll(token,'local-proof');
  assert.throws(()=>f.service.generate(other.token,'home-pc'));
  const k=f.service.generate(token,'home-pc');
  assert.throws(()=>f.service.revoke(other.token,k.device,k.id));
  assert.ok(f.service.revoke(token,k.device,k.id));
  assert.equal(f.service.authorize(k.secret,k.device),false);
});
test('deadline blocks login even while external deletion remains unconfirmed',async t=>{
  let ok=false;
  const f=setup(t,{intervalMs:60000,purgeExternal:()=>ok});
  const identity=await f.service.authenticate(input);
  identity.recordMapping({account_id:'verified',mapping_revision:1});
  const login={...input,action:'login'};
  const {token}=await f.service.signIn(login);
  await f.service.requestDeletion(token,'注销');f.tick(15*DAY);
  await assert.rejects(f.service.signIn(login));
  assert.deepEqual(f.service.sweep(),{blocked:1,deleted:0});
  ok=true;assert.equal(f.service.sweep().deleted,1);
});
test('an external key store must confirm purge even without a native account mapping',async t=>{
  let ack=false;
  const seen=[];
  const f=setup(t,{intervalMs:60000,purgeExternal:({subject})=>{seen.push(subject);return ack;}});
  const {token}=await f.service.signIn(input);
  const subject=f.service.session(token);
  f.service.enroll(token,'local-proof');
  await f.service.requestDeletion(token,'注销');
  f.tick(15*DAY);
  assert.deepEqual(f.service.sweep(),{blocked:1,deleted:0});
  assert.ok(f.db.prepare('SELECT 1 FROM devices').get());
  ack=true;
  assert.deepEqual(f.service.sweep(),{blocked:0,deleted:1});
  assert.deepEqual(seen,[subject,subject]);
  assert.equal(f.db.prepare('SELECT 1 FROM devices').get(),undefined);
});
test('password recheck signs a local locked reset only for the current owner and leaves cancellation pending',async t=>{
  const {localRecovery}=require('../../windows/lock-v2/host-recovery.cjs');
  const pair=require('node:crypto').generateKeyPairSync('ed25519');
  const f=setup(t,{recoveryKey:pair.privateKey});
  const {token}=await f.service.signIn(input);
  const owner=f.service.session(token);
  const other=await f.service.signIn({...input,account:'owner2'});
  f.service.enroll(token,'local-proof');
  await f.service.requestDeletion(token,'注销');
  let localChanges=0;
  const machine={deviceId:'home-pc',lockId:'local-lock',actualState:'LOCKED',desiredState:'LOCKED'};
  const handler=localRecovery({machine,clock:()=>1800000000000,issuerKey:pair.publicKey,
    identity:()=>({device:machine.deviceId,owner,interactiveSubject:owner,revision:1,fingerprint:'a'.repeat(64)}),
    vault:{set(){localChanges++;}}});
  const request=handler.begin();
  await assert.rejects(f.service.authorizeRecovery(other.token,request,input.password));
  await assert.rejects(f.service.authorizeRecovery(token,request,'wrong-password'));
  await assert.rejects(f.service.authorizeRecovery(token,{...request,revision:2},input.password));
  const approval=await f.service.authorizeRecovery(token,request,input.password);
  assert.deepEqual(handler.reset(approval,'local-temporary'),{locked:true});
  assert.throws(()=>handler.reset(approval,'reused-password'));
  assert.equal(localChanges,1);
  assert.equal(machine.actualState,'LOCKED');
  assert.equal(f.db.prepare('SELECT due FROM cancellation').get().due,1800000000000+15*DAY);
});
