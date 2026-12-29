'use strict';
const fs = require('node:fs');

// Read the current server-owned fulfillment export on issuance only. A
// replacement order is scoped to the old key. The key ledger consumes the
// order id in the very same write that replaces that key.
function keyPlanSource(file) {
  if (!file) return undefined;
  return (account, device, _newId, previousId) => {
    const { orders } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(orders)) throw Error('invalid order source');
    const matches = orders.filter(o => o && o.status === 'paid' &&
      o.account_id === account && o.device_id === device &&
      (o.replace_key_id ?? null) === (previousId ?? null));
    if (matches.length !== 1) throw Error('missing or ambiguous order');
    const o = matches[0];
    if (typeof o.order_id !== 'string' || !o.order_id.trim() ||
        !Object.hasOwn(o, 'quota_limit') || !Object.hasOwn(o, 'expires_at')) throw Error('invalid order');
    return { planId: o.order_id, quotaLimit: o.quota_limit, expiresAt: o.expires_at };
  };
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
        !Object.entries(limits).every(([id,n])=>['d1','d7','d30','permanent'].includes(id) &&
          (n===null || (Number.isSafeInteger(n) && n>0)))) throw Error('invalid AI plan settings');
    const state=lic.state();
    const available=[];
    for (const [id,grant] of Object.entries(state.grantsByOrder || {})) {
      if (used.has(id) || !grant || grant.username!==account || grant.source!=='paid' ||
          !Object.hasOwn(limits,grant.plan)) continue;
      const order=orders.getRaw(id);
      if (!order || order.id!==id || order.username!==account || order.plan!==grant.plan || order.fakeFlag ||
          order.status!=='completed' || order.review1?.decision!=='approve' || order.review2?.decision!=='approve' ||
          !order.keyId || order.keyId!==grant.keyId) continue;
      const license=state.keys[order.keyId];
      if (!license || license.username!==account || license.lifecycle!=='activated') continue;
      const end=lic.effectiveExpiry(license,now);
      if (!(end>now) || (!Number.isSafeInteger(end) && !(end===Infinity && grant.plan==='permanent'))) continue;
      available.push({order_id:id,plan:grant.plan,plan_name:lic.PLANS[grant.plan].name,
        expires_at:end===Infinity?null:end,quota_limit:limits[grant.plan]});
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
