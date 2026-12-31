'use strict';
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {createLicenseCore}=require('../../license-core');
const {createOrdersCore}=require('../../orders-core');
const {orderPlanSource,configuredPlans}=require('../key-plans');
const {createLeaCore}=require('../lea-core');
const {fixture,device}=require('./ai-session-fixture.cjs');

function commerce(t,quotas='{"d1":1,"d7":3}') {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-license-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({shadow:false,shotPayEnabled:true}));
  const lic=createLicenseCore({dir,mirrorFile:path.join(dir,'mirror.json'),allowEmptyState:true});
  const orders=createOrdersCore({dir,lic});
  // Test quantities exercise different allocations, never production defaults.
  const plans=orderPlanSource({orders,lic,quotas});
  const lea=fixture(t,{plan:plans,deps:{proFor:account=>lic.proState(account,lea.state.now)}});
  const now=lea.state.now;
  let seq=0;
  function buy(account,plan) {
    const purchase=orders.createOrder(account,plan,'wechat',now);
    assert.equal(purchase.ok,true,purchase.code);
    const orderId=purchase.order.id;
    const submitted=orders.submitShot(account,orderId,{orderNo:'fixture-payment-'+(++seq).toString().padStart(5,'0'),
      imageBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII='},now+1);
    assert.equal(submitted.ok,true,submitted.code);
    const review=orders.decide(orderId,'approve','test-reviewer',now+2,{expectStage:1});
    assert.equal(review.proofMatched,true);
    assert.equal(review.keyId,null);
    assert.equal(orders.issueKeyIfVerified(orderId,'test-verifier',now+2).code,'PAYMENT_NOT_VERIFIED');
    assert.equal(orders.markPaymentVerified(orderId,'fixture-ledger-'+seq,'test-verifier',now+2).ok,true);
    const receipt=orders.issueKeyIfVerified(orderId,'test-verifier',now+2);
    assert.equal(receipt.ok,true,receipt.code);
    const license=lic.state().keys[receipt.keyId];
    if (lic.PLANS[plan].pro) assert.equal(receipt.keyId,null);
    else if (license.lifecycle!=='activated') lic.activateKey(license,now+3);
    return {id:orderId,license,settle:()=>orders.decide(orderId,'approve','test-owner',now+4,{expectStage:2})};
  }
  return {...lea,lic,orders,plans,now,buy};
}

test('real product ledgers, issued but unsettled, wrong buyer, one completed order, exhaustion, repurchase and restart',async t=>{
  const {buy,call,issue,exec,core,coreOptions,permissionStore}=commerce(t);
  const create=body=>call('/keys',{body});
  const a=buy('alice','d1');
  assert.equal((await create({order_id:a.id})).status,503);
  const foreign=buy('other','d7');
  assert.equal(foreign.settle().ok,true);
  assert.equal((await create({order_id:foreign.id})).status,503);
  assert.equal(a.settle().ok,true);
  const catalog=(await call('/keys')).json;
  assert.equal(catalog.plans.ready,true);
  assert.equal(catalog.plans.available.length,1);
  assert.equal(catalog.plans.available[0].order_id,a.id);
  assert.ok(!JSON.stringify(catalog).includes(a.license.str));
  const first=await issue({order_id:a.id,quota_limit:9999});
  assert.equal(first.record.quota_limit,1);
  assert.ok(first.record.expires_at);
  assert.equal((await exec(first.key)).status,200);
  assert.equal((await exec(first.key)).status,402);
  assert.equal((await create({order_id:a.id,replace_key_id:first.key_id})).status,503);
  permissionStore.set('alice',{items:{keyboard:false}});
  const b=buy('alice','d7');
  assert.equal(b.settle().ok,true);
  const next=await issue({replace_key_id:first.key_id,order_id:b.id});
  assert.equal(next.record.quota_remaining,3);
  assert.equal(next.record.device_scope,device);
  assert.equal(next.permissions.items.keyboard,false);
  assert.equal((await exec(first.key)).status,401);
  assert.equal((await exec(next.key)).status,200);
  assert.equal(core.findKeyById(next.key_id).plan_id,b.id);
  const restart=createLeaCore(coreOptions);
  assert.deepEqual(restart.availableKeyPlans('alice').available,[]);
  assert.throws(()=>restart.generateKey('alice',{orderId:b.id}),{code:'QFR_KEY_PLAN_UNAVAILABLE'});
  const noConfig=createLeaCore({...coreOptions,keyPlanFor:undefined});
  assert.throws(()=>noConfig.generateKey('alice'),{code:'QFR_KEY_PLAN_UNAVAILABLE'});
});

test('multiple orders require an explicit choice, with no silent downgrade on missing or ambiguous plan data',async t=>{
  const {call,buy,lic,orders,plans,now}=commerce(t);
  const first=buy('alice','d1'), second=buy('alice','d7');
  first.settle();second.settle();
  assert.equal((await call('/keys',{body:{}})).status,503);
  assert.equal((await call('/keys',{body:{order_id:second.id}})).json.record.quota_limit,3);
  assert.equal((await call('/keys')).json.plans.available[0].order_id,first.id);
  assert.throws(()=>configuredPlans({file:'ignored',quotas:'{}'}).list('alice',new Set(),now));
  assert.throws(()=>orderPlanSource({orders,lic,quotas:'{"d1":-1}'}).list('alice',new Set(),now));
  first.license.lifecycle='revoked';
  assert.deepEqual(plans.list('alice',new Set([second.id]),now),[]);
});

test('completed Pro orders use the account grant even though commerce issues no second device license',async t=>{
  const {buy,call,issue,exec,lic,orders,coreOptions,permissionStore,now}=commerce(t,{d1:1,pro1:4,pro7:9,pro30:null});
  const base=buy('alice','d1');
  assert.equal(base.settle().ok,true);
  const first=await issue({order_id:base.id});
  assert.equal((await exec(first.key)).status,200);
  assert.equal((await exec(first.key)).status,402);
  const next=buy('alice','pro1');
  const replace={order_id:next.id,replace_key_id:first.key_id};
  assert.equal((await call('/keys',{body:replace})).status,503);
  assert.equal(next.settle().ok,true);
  assert.equal(orders.getRaw(next.id).keyId,null);
  const list=(await call('/keys')).json.plans;
  assert.equal(list.ready,true);
  assert.deepEqual(list.available,[{order_id:next.id,plan:'pro1',plan_name:lic.PLANS.pro1.name,
    expires_at:lic.lookupProGrant('alice',next.id).proUntil,quota_limit:4}]);
  permissionStore.set('alice',{items:{keyboard:false}});
  const bound=await issue({...replace,quota_limit:null,expires_at:now+800*86400000});
  assert.equal(bound.record.quota_remaining,4);
  assert.equal(bound.record.pro,true);
  assert.equal((await call('/me',{key:bound.key})).json.record.pro,true);
  assert.ok(bound.manual.includes(bound.key_id) && bound.manual.includes('quota_remaining 4') && !bound.manual.includes(bound.key));
  assert.equal(bound.record.expires_at,list.available[0].expires_at);
  assert.equal(bound.permissions.items.keyboard,false);
  assert.equal(bound.record.device_scope,device);
  assert.equal((await exec(first.key)).status,401);
  assert.equal((await exec(bound.key)).status,200);
  const restart=createLeaCore(coreOptions);
  assert.deepEqual(restart.availableKeyPlans('alice').available,[]);
  assert.throws(()=>restart.generateKey('alice',{orderId:next.id}),{code:'QFR_KEY_PLAN_UNAVAILABLE'});
});

test('revoked, mismatched, duplicate, foreign and expired Pro orders cannot be exchanged for fresh quota',async t=>{
  const {buy,lic,orders,plans,now,call}=commerce(t,{pro1:2,pro7:4,pro30:7});
  for(const user of ['alice','bob'])assert.equal(buy(user,'d1').settle().ok,true);
  assert.equal(buy('bob','pro30').settle().ok,true);
  const first=buy('alice','pro1');
  first.settle();
  const expires=lic.lookupProGrant('alice',first.id).proUntil;
  const second=buy('alice','pro7');
  second.settle();
  const ids=at=>plans.list('alice',new Set(),at).map(o=>o.order_id);
  assert.deepEqual(ids(now+10),[first.id,second.id]);
  assert.deepEqual(ids(expires),[second.id]);
  assert.deepEqual(ids(lic.proState('alice',now).proUntil),[]);
  const row=orders.getRaw(first.id);
  row.paymentVerified=false;
  assert.deepEqual(ids(now+10),[second.id]);
  row.paymentVerified=true;
  row.fakeFlag=true;
  assert.deepEqual(ids(now+10),[second.id]);
  row.fakeFlag=false;
  const grants=lic.state().accounts.alice.proGrants;
  grants.push({...grants[0]});
  assert.equal((await call('/keys')).json.plans.ready,false);
  grants.pop();
  grants[0].days++;
  assert.deepEqual(ids(now+10),[second.id]);
  grants[0].days--;
  assert.equal(lic.revokeDaysGrant('alice',first.id,now+10,{}).ok,true);
  assert.deepEqual(ids(now+11),[second.id]);
  assert.equal(plans.list('alice',new Set(),now+11)[0].expires_at,lic.proState('alice',now+11).proUntil);
  assert.equal((await call('/keys',{body:{order_id:first.id}})).status,503);
});
