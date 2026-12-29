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

function commerce(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-license-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({shadow:false,shotPayEnabled:true}));
  const lic=createLicenseCore({dir,mirrorFile:path.join(dir,'mirror.json'),allowEmptyState:true});
  const orders=createOrdersCore({dir,lic});
  // Test quantities exercise different allocations, never production defaults.
  const plans=orderPlanSource({orders,lic,quotas:'{"d1":1,"d7":3}'});
  const lea=fixture(t,{plan:plans});
  const now=lea.state.now;
  let seq=0;
  function buy(account,plan) {
    const purchase=orders.createOrder(account,plan,'wechat',now);
    assert.equal(purchase.ok,true,purchase.code);
    const orderId=purchase.order.id;
    const submitted=orders.submitShot(account,orderId,{orderNo:'fixture-payment-'+(++seq).toString().padStart(5,'0'),
      imageBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII='},now+1);
    assert.equal(submitted.ok,true,submitted.code);
    const receipt=orders.decide(orderId,'approve','test-reviewer',now+2,{expectStage:1});
    assert.equal(receipt.ok,true,receipt.code);
    const license=lic.state().keys[receipt.keyId];
    if (license.lifecycle!=='activated') lic.activateKey(license,now+3);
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
