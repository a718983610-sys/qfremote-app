'use strict';
const fs = require('node:fs');

// Read the current server-owned fulfillment export on issuance only. A
// replacement order is scoped to the old key. The key ledger consumes the
// order id in the very same write that replaces that key.
function keyPlanSource(file) {
  if (!file) return undefined;
  function list(account,used,now) {
    const {orders}=JSON.parse(fs.readFileSync(file,'utf8'));
    if (!Array.isArray(orders)) throw Error('invalid order source');
    const ids=new Set(), available=[];
    const validId=id=>typeof id==='string' && id.length>0 && id.length<=256 &&
      !/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(id);
    for (const row of orders) {
      if (!row || row.status!=='paid' || row.account_id!==account) continue;
      const {order_id,device_id,replace_key_id=null,quota_limit,expires_at}=row;
      if (!validId(order_id) || ids.has(order_id) || !validId(device_id) || device_id.startsWith('node//') ||
          (replace_key_id!==null && !validId(replace_key_id)) ||
          (quota_limit!==null && (!Number.isSafeInteger(quota_limit) || quota_limit<=0)) ||
          (expires_at!==null && !Number.isSafeInteger(expires_at))) throw Error('invalid or duplicate order');
      ids.add(order_id);
      if (used.has(order_id) || (expires_at!==null && expires_at<=now)) continue;
      available.push({order_id,plan_name:'API',device_id,replace_key_id,quota_limit,expires_at});
    }
    return available;
  }
  // Never guess among several orders. Recheck eligibility from disk when
  // issuing, including after the customer has changed their device or key.
  const source=(account,device,_newId,previousId,{orderId,used=new Set(),now=Date.now()}={})=>{
    const matches=list(account,used,now).filter(o=>o.device_id===device &&
      o.replace_key_id===(previousId ?? null) && (orderId==null || o.order_id===orderId));
    if (matches.length!==1) throw Error('missing or ambiguous order');
    const o=matches[0];
    return {planId:o.order_id,quotaLimit:o.quota_limit,expiresAt:o.expires_at};
  };
  source.list=list;
  return source;
}


// Optional direct fulfillment from the product's existing ledger. Prices,
// durations, buyers and grant IDs always come from the commerce services.
// The quota map is provisioned separately because the normal plans describe
// device slots and time, not numbers of AI operations.
function orderPlanSource({orders,lic,quotas}) {
  if (quotas == null || quotas === '') return undefined;
  function list(account,used,now) {
    if (!orders.healthy()) throw Error('order ledger unavailable');
    const limits=typeof quotas==='string' ? JSON.parse(quotas) : quotas;
    if (!limits || typeof limits!=='object' || Array.isArray(limits) || !Object.keys(limits).length ||
        !Object.entries(limits).every(([id,n])=>['d1','d7','d30','permanent','pro1','pro7','pro30'].includes(id) &&
          (n===null || (Number.isSafeInteger(n) && n>0)))) throw Error('invalid AI plan settings');
    const state=lic.state();
    const available=[];
    function completed(id,plan) {
      const order=orders.getRaw(id);
      if (!order || order.id!==id || order.username!==account || order.plan!==plan || order.fakeFlag ||
          order.status!=='completed' || order.paymentVerified!==true || order.review1?.decision!=='approve' || order.review2?.decision!=='approve') return null;
      return order;
    }
    for (const [id,grant] of Object.entries(state.grantsByOrder || {})) {
      if (used.has(id) || !grant || grant.username!==account || grant.source!=='paid' ||
          !Object.hasOwn(limits,grant.plan)) continue;
      if (lic.PLANS[grant.plan]?.pro) continue;
      const order=completed(id,grant.plan);
      if (!order?.keyId || order.keyId!==grant.keyId) continue;
      const license=state.keys[order.keyId];
      if (!license || license.username!==account || license.lifecycle!=='activated') continue;
      const end=lic.effectiveExpiry(license,now);
      if (!(end>now) || (!Number.isSafeInteger(end) && !(end===Infinity && grant.plan==='permanent'))) continue;
      available.push({order_id:id,plan:grant.plan,plan_name:lic.PLANS[grant.plan].name,
        expires_at:end===Infinity?null:end,quota_limit:limits[grant.plan]});
    }
    // Pro purchases extend the account directly. They do not issue a
    // separate device key or populate grantsByOrder. A later renewal must
    // not revive an expired allocation or stretch it to the new end date.
    if (Object.keys(limits).some(id=>lic.PLANS[id]?.pro)) {
      const entitlement=lic.proState(account,now);
      if (!entitlement.proActive) return available;
      const grants=state.accounts[account]?.proGrants ?? [];
      if (!Array.isArray(grants)) throw Error('invalid Pro grant ledger');
      const seen=new Set();
      for (const grant of grants) {
        if (!grant?.id) continue;
        if (seen.has(grant.id)) throw Error('duplicate Pro grant');
        seen.add(grant.id);
        const {id,plan,proUntil}=grant;
        if (typeof id!=='string' || used.has(id) || !Object.hasOwn(limits,plan) || !lic.PLANS[plan]?.pro ||
            grant.source!=='paid' || grant.status==='revoked' || grant.retained || grant.days!==lic.PLANS[plan].days ||
            !Number.isSafeInteger(proUntil) || proUntil<=now) continue;
        const order=completed(id,plan);
        if (!order || order.keyId!==null || state.grantsByOrder?.[id]) continue;
        const end=entitlement.permanent ? proUntil : Math.min(proUntil,entitlement.proUntil);
        if (!Number.isSafeInteger(end) || end<=now) continue;
        available.push({order_id:id,plan,plan_name:lic.PLANS[plan].name,
          expires_at:end,quota_limit:limits[plan]});
      }
    }
    return available;
  }
  const source=(account,_device,_newId,_previous,{orderId,used,now})=>{
    const matches=list(account,used,now).filter(row=>orderId==null || orderId===row.order_id);
    if (matches.length!==1) throw Error('missing or ambiguous order');
    const row=matches[0];
    return {planId:row.order_id,quotaLimit:row.quota_limit,expiresAt:row.expires_at};
  };
  source.list=list;
  return source;
}

function configuredPlans({file,quotas,orders,lic}) {
  if (file && quotas) {
    const conflict=()=>{ throw Error('conflicting key plan sources'); };
    conflict.list=conflict;
    return conflict;
  }
  return keyPlanSource(file) || orderPlanSource({orders,lic,quotas});
}

module.exports={keyPlanSource,orderPlanSource,configuredPlans};
