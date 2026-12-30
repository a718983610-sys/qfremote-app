'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createLicenseCore}=require('../../server/ext/license-core');
const {settleProWelfare}=require('../../server/ext/points-welfare-settlement');
const {proPointsRedeemGate}=require('../../server/ext/points-core');
const {start,request,at}=require('./runtime-fixture.cjs');
test('real Pro grant and debit survive failed final disk receipt, restart and repeated reconciliation without another grant',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'growth-pro-restart-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'points.json'),opts={dir:path.join(dir,'lic'),allowEmptyState:true,mirrorFile:path.join(dir,'mirror'),clock:()=>at};
  let lic=createLicenseCore(opts),failFinal=true;
  fs.writeFileSync(file,JSON.stringify({earn:{balance:5000,days:{},ledger:[],checkinDay:''}}));
  const read=()=>JSON.parse(fs.readFileSync(file,'utf8'));
  const run=()=>settleProWelfare({now:at,username:'alice123',get:read,
    commit:record=>{if(failFinal&&!record.welfarePending)throw Error('fixture final write failure');
      fs.writeFileSync(file+'.tmp',JSON.stringify(record));fs.renameSync(file+'.tmp',file);},
    lookup:id=>lic.lookupProGrant('alice123',id),issue:id=>lic.grantPro('alice123','pro7','points',at,{redemptionId:id})});
  const first=run();assert.equal(first.ok,false);assert.equal(first.code,'WELFARE_PENDING');
  assert.equal(read().earn.balance,3000);
  lic=createLicenseCore({...opts,allowEmptyState:false});failFinal=false;
  assert.equal(run().ok,true);
  const grants=lic.state().accounts.alice123.proGrants;assert.equal(grants.length,1);
  assert.equal(read().earn.balance,3000);assert.equal(read().welfarePending,undefined);
  assert.equal(proPointsRedeemGate(read(),at,grants).code,'PRO_POINTS_MONTH_LIMIT');
});
test('real HTTPS admin duplicate and concurrent create cannot issue a second account trial',async t=>{
  const f=await start(t);
  const body={username:'newadmin1',password:'Local1234',displayName:'Audit User',operator:'fixture-owner'};
  const create=()=>request(f.regPort,'/internal/admin-create',{tls:true,secret:true,body});
  const first=await Promise.all([create(),create()]);
  assert.equal(first.filter(r=>r.out.ok===true).length,1);
  assert.equal((await create()).out.ok,false);
  const state=JSON.parse(fs.readFileSync(path.join(f.dir,'lic/state.json')));
  assert.equal(Object.values(state.keys).filter(k=>k.username==='newadmin1'&&k.plan==='trial').length,1);
});
test('a temporary create outage returns pending, retains a durable claim and refuses a blind retry',async t=>{
  const f=await start(t);
  await f.control({failCreate:true});
  const body={username:'newuser1',password:'Local1234',password2:'Local1234'};
  const r=await request(f.regPort,'/api/register',{tls:true,body});
  assert.equal(r.status,503);assert.equal(r.out.ok,false);assert.equal(r.out.pending,true);
  await f.control({failCreate:false});
  const retry=await request(f.regPort,'/api/register',{tls:true,body});assert.equal(retry.out.ok,false);
  assert.equal((await f.control({})).creates,1);
  const claims=JSON.parse(fs.readFileSync(path.join(f.dir,'register-state.json.pending-registration.json')));
  assert.equal(Object.keys(claims.claims).length,1);
});
