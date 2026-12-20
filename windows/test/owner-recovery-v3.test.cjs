'use strict';
const test=require('node:test');
const a=require('node:assert/strict');
const {generateKeyPairSync}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {LockCoordinator}=require('../lock-v2/lock-coordinator.js');
const {recoveryIssuer}=require('../../server/product-session/host-recovery.cjs');
function fixture(t){
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-recovery-'));
  const host={owner:'alice',interactiveSubject:'alice',device:'pc1',revision:1,fingerprint:'a'.repeat(64)};
  const requests=[];
  const lock=new LockCoordinator({deviceId:host.device,stateDir,bootId:'boot1',
    restartLocked:arg=>requests.push(arg)});
  t.after(()=>{lock.stop();fs.rmSync(stateDir,{recursive:true,force:true});});
  Object.assign(lock.machine,{desiredState:'LOCKED',actualState:'LOCKED',lockId:'lock1'});
  lock.vault.set('first-local-password');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const local=lock.ownerRecovery(()=>host,publicKey);
  const issue=recoveryIssuer({key:privateKey,hostOwner:()=>host,verifyFreshPassword:async p=>({
    method:'password',verified:p==='test-login',subject:'alice'
  })});
  return {host,lock,local,issue,requests};
}
test('fresh password receipt only resets a locked local vault and cannot be reused',async t=>{
  const {local,issue,lock}=fixture(t);
  const request=local.begin();
  await a.rejects(issue(request,'wrong'));
  const receipt=await issue(request,'test-login');
  a.deepEqual(local.reset(receipt,'second-local-password'),{locked:true});
  a.equal(lock.machine.actualState,'LOCKED');
  a.throws(()=>local.reset(receipt,'third-password'));
  a.equal(lock.vault.verify('first-local-password').ok,false);
  a.equal(lock.vault.verify('second-local-password').ok,true);
  a.equal(lock.vault.verify('second-local-password').ok,false);
});
test('owner change, tampering and stale binding all refuse a reset',async t=>{
  const {local,issue,host}=fixture(t);
  const receipt=await issue(local.begin(),'test-login');
  a.throws(()=>local.reset({...receipt,body:receipt.body+'x'},'second'));
  const next=await issue(local.begin(),'test-login');
  host.revision++;
  a.throws(()=>local.reset(next,'second'));
  host.interactiveSubject='somebody';
  a.throws(()=>local.begin());
});
test('five failures persist the locked intent before exactly one restart request',async t=>{
  const {lock,requests}=fixture(t);
  for(let i=0;i<6;i++){
    await lock.unlockWithPassword('incorrect');
    a.equal(requests.length,i>=4?1:0);
  }
  a.equal(lock.machine.actualState,'LOCKED');
  a.equal(lock.store.load().machine.desiredState,'LOCKED');
});
test('silent and default uninstall keep data, purge and deregister need explicit Yes',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../installer.nsi'),'utf8').split('Section "Uninstall"').at(-1);
  a.match(source,/IfSilent deregDone[\s\S]*MB_DEFBUTTON2[\s\S]*IDNO deregDone[\s\S]*--deregister/);
  a.match(source,/StrCmp \$QfrEraseData "-PurgeData" 0 userDataKept[\s\S]*RMDir .*APPDATA[\s\S]*userDataKept:/);
  a.doesNotMatch(source,/Delete .*QFRemote-Setup\*|uninstall\.ps1" -PurgeData/);
});
