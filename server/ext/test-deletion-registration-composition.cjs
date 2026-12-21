'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createDeletionV3,STEPS,DAY}=require('./account-deletion-v3.cjs');
const {createLicenseCore}=require('./license-core.js');

test('expired isolated deletion removes both actual registration indexes allows reuse of the same account name and leaves the other account intact',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-deletion-ledger-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const account='fixture01',subject='subject-A',neighbor='fixture02';
 const address='93.184.216.34',otherAddress='93.184.216.35';
 const device='fixture-machine-A',otherDevice='fixture-machine-B';
 const createdAt=1_800_000_000_000;
 let now=createdAt,stored=null,attested=null,disabled=false;
 const openLedger=()=>createLicenseCore({dir:root,allowEmptyState:true,
  mirrorFile:path.join(root,'mirror.json'),registrationServerIPs:['203.0.113.24'],
  clock:()=>now,verifyClosedRegistrationRows:ref=>
   disabled&&ref.account===account&&ref.subject===subject?attested:null});
 const original=openLedger();
 original.registerSuccess(account,device,address,createdAt);
 original.registerSuccess(neighbor,otherDevice,otherAddress,createdAt);
 const d=createDeletionV3({now:()=>now,read:()=>stored,
  write:(_name,prior,next)=>{a.deepEqual(prior,stored);stored=next;},
  verifyRequest:async()=>({subject}),currentSubject:async()=>subject});
 const executed=[];
 const steps=Object.fromEntries(STEPS.map(id=>[id,async()=>{executed.push(id);return {ok:true};}]));
 steps['disable-account']=async()=>{disabled=true;executed.push('disable-account');return {ok:true};};
 steps['registration-ledger']=ref=>openLedger().purgeRegistrationLedger(ref);

 a.equal((await d.request({account,confirmText:'注销'})).status,'pending');
 now+=15*DAY-1;
 a.deepEqual(await d.runDue(account,steps),{status:'not_due'});
 a.deepEqual(executed,[]);
 now++;
 a.deepEqual(await d.runDue(account,steps),{status:'incomplete',step:'registration-ledger'});
 a.equal(d.status(account).status,'cleanup_pending');
 a.equal(openLedger().registerCheck(device,address).reason,'device');
 a.equal(openLedger().registerCheck('',address).reason,'ip');
 a.equal(executed.includes('delete-account'),false);

 attested={account,subject,rows:[
  {bucket:'byDevice',key:device,at:createdAt},{bucket:'byIp',key:address,at:createdAt},
 ]};
 a.equal((await d.runDue(account,steps)).status,'executed');
 const next=openLedger();
 a.equal(next.registerCheck(device,address).allow,true);
 a.equal(next.registerCheck(otherDevice,'').reason,'device');
 a.equal(next.registerCheck('',otherAddress).reason,'ip');
 const beforeNewRegistration=next.state().regLedger;
 a.equal(beforeNewRegistration.byDevice[device],undefined);
 a.equal(beforeNewRegistration.byIp[address],undefined);
 next.registerSuccess(account,device,address,now);
 const reopened=openLedger();
 a.deepEqual(reopened.state().regLedger.byDevice[device],{username:account,at:now});
 a.deepEqual(reopened.state().regLedger.byIp[address],{username:account,at:now});
 a.deepEqual(reopened.state().regLedger.byDevice[otherDevice],{username:neighbor,at:createdAt});
 a.deepEqual(reopened.state().regLedger.byIp[otherAddress],{username:neighbor,at:createdAt});
 a.equal(executed.filter(id=>id==='disable-account').length,1);
});
