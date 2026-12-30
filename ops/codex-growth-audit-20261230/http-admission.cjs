'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {start,request,at}=require('./runtime-fixture.cjs');
test('HTTP login-check and device-report agree on the ordinary account final PC/mobile slot and preserve existing devices',async t=>{
  const f=await start(t);
  const admit=(platform,deviceCode)=>request(f.extPort,'/internal/license/login-check',{secret:true,body:{username:'bob12345',platform,deviceCode}});
  for(const platform of ['pc','mobile']){
    assert.equal((await admit(platform,platform+'1')).out.allow,true);
    const pair=await Promise.all(['2','3'].map(id=>admit(platform,platform+id)));
    assert.equal(pair.filter(r=>r.out.allow).length,1);
    const blocked=pair.find(r=>!r.out.allow);
    assert.equal(blocked.out.code,'G3');assert.equal(blocked.out.enforce,true);
    const report=await request(f.extPort,'/license/api/device-report',{user:'bob12345',body:{platform,deviceCode:platform+'4'}});
    assert.equal(report.out.decision.code,'G3');assert.equal(report.out.decision.enforce,true);
    assert.equal((await admit(platform,platform+'1')).out.allow,true);
  }
  for(let n=1;n<=6;n++)assert.equal((await request(f.extPort,'/internal/license/login-check',{
    secret:true,body:{username:'alice123',platform:'mobile',deviceCode:'pro'+n}})).out.allow,true);
  const view=await request(f.extPort,'/license/api/me',{user:'alice123'});
  assert.equal(view.out.entitlement.proActive,true);
  assert.equal(view.out.slots.pcMax,null);assert.equal(view.out.slots.mobileMax,null);
});
test('HTTP simultaneous Pro point redemptions and repeats debit once and leave the other account wallet intact',async t=>{
  const f=await start(t);
  const redeem=()=>request(f.extPort,'/points/api/welfare/redeem',{user:'alice123',body:{plan:'pro7'}});
  const out=await Promise.all([redeem(),redeem()]);
  assert.equal(out.filter(r=>r.out.ok===true).length,1);
  assert.equal(out.find(r=>!r.out.ok).out.code,'PRO_POINTS_MONTH_LIMIT');
  assert.equal((await redeem()).out.code,'PRO_POINTS_MONTH_LIMIT');
  const points=JSON.parse(fs.readFileSync(path.join(f.dir,'data/points.json')));
  assert.equal(points.users.alice123.earn.balance,3000);assert.equal(points.users.bob12345.earn.balance,37);
  const lic=JSON.parse(fs.readFileSync(path.join(f.dir,'lic/state.json')));
  assert.equal(lic.accounts.alice123.proGrants.filter(g=>g.source==='points').length,1);
});
test('HTTP register-success refuses conflicting ledger ownership and preserves committed registration time on retries',async t=>{
  const f=await start(t);
  const call=body=>request(f.extPort,'/internal/license/register-success',{secret:true,body});
  const body={username:'newuser1',deviceHash:'explicit-device-A',ip:'8.8.8.8'};
  const first=await call(body);assert.equal(first.out.ok,true);assert.equal(first.out.registeredAt,at);
  await f.control({clock:at+3600000});
  assert.equal((await call(body)).out.registeredAt,at);
  const file=path.join(f.dir,'lic/state.json'),before=fs.readFileSync(file,'utf8');
  assert.equal((await call({...body,username:'newuser2'})).out.ok,false);
  assert.equal(fs.readFileSync(file,'utf8'),before);
});
test('HTTP corruption after startup preserves the original points file and issues no entitlement while license admission remains available',async t=>{
  const f=await start(t),file=path.join(f.dir,'data/points.json');fs.writeFileSync(file,'{torn');
  const r=await request(f.extPort,'/points/api/welfare/redeem',{user:'alice123',body:{plan:'pro7'}});
  assert.equal(r.status,503);assert.equal(r.out.ok,false);assert.equal(fs.readFileSync(file,'utf8'),'{torn');
  const state=JSON.parse(fs.readFileSync(path.join(f.dir,'lic/state.json')));
  assert.equal(state.accounts.alice123.proGrants.filter(g=>g.source==='points').length,0);
  const connection=await request(f.extPort,'/internal/license/login-check',{secret:true,body:{username:'alice123',deviceCode:'still-normal',platform:'pc'}});
  assert.equal(connection.out.allow,true);
});
test('HTTP a changed on-disk wallet is not silently replaced with the old cached balances',async t=>{
  const f=await start(t),file=path.join(f.dir,'data/points.json');
  const changed=JSON.parse(fs.readFileSync(file));changed.users.bob12345.earn.balance=99;
  const raw=JSON.stringify(changed);fs.writeFileSync(file,raw);
  assert.equal((await request(f.extPort,'/points/api/me',{user:'alice123'})).status,503);
  assert.equal(fs.readFileSync(file,'utf8'),raw);
});
