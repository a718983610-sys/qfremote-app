'use strict';
// Pro 全链路：购买写入/积分档定义/到期降级/槽位不限/幂等/状态口径一致
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createLicenseCore, PLANS, PRO_POINTS_COST } = require('./license-core');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-'));
fs.writeFileSync(path.join(dir,'config.json'), JSON.stringify({shadow:false}));
const lic = createLicenseCore({ dir, mirrorFile: path.join(dir,'mirror.json'), allowEmptyState: true });
const now = Date.now();
let pass = 0; const ok = (n, c) => { assert(c, n); pass++; console.log('PASS', n); };
// 档位口径
ok('pro tiers', PLANS.pro1.price === 2 && PLANS.pro7.price === 6 && PLANS.pro30.price === 18 && !PLANS.proPermanent);
ok('points cost 2000', PRO_POINTS_COST === 2000);
// 购买订单链
lic.ensureAccount('u1', now, {});
const o = lic.createOrder('u1', 'pro7', now);
const cb = lic.simPayCallback(o.id, 6, now);
ok('order grant pro', cb.ok && cb.pro && cb.proUntil > now + 6 * 86400000);
ok('proActive true', lic.proState('u1', now).proActive === true);
ok('dup callback idempotent', lic.simPayCallback(o.id, 6, now).duplicated === true);
// 续购叠加
const before = lic.proState('u1', now).proUntil;
lic.grantPro('u1', 'pro1', 'paid', now, { orderId: 'ord-x1' });
ok('stack extends', lic.proState('u1', now).proUntil === before + 86400000);
ok('grant idempotent', lic.grantPro('u1', 'pro1', 'paid', now, { orderId: 'ord-x1' }).duplicated === true);
// 槽位不限：先给普通钥绑满2台PC，Pro下第3台可绑
lic.ensureAccount('u2', now, {});
const g = lic.grantPurchase('u2', 'd30', 'paid', now, { orderId: 'ord-u2' });
ok('bind pc1', lic.bindKey('u2', g.key.str, 'dev1', 'pc', now).ok);
ok('bind pc2', lic.bindKey('u2', g.key.str, 'dev2', 'pc', now).ok);
ok('bind pc3 blocked normal', lic.bindKey('u2', g.key.str, 'dev3', 'pc', now).ok === false);
lic.grantPro('u2', 'pro7', 'points', now, { redemptionId: 'r1' });
ok('bind pc3 allowed pro', lic.bindKey('u2', g.key.str, 'dev3', 'pc', now).ok);
ok('bind mobile3 allowed pro', lic.bindKey('u2', g.key.str, 'm1', 'mobile', now).ok && lic.bindKey('u2', g.key.str, 'm2', 'mobile', now).ok && lic.bindKey('u2', g.key.str, 'm3', 'mobile', now).ok);
// 状态口径一致
const v = lic.buildStatusView('u2', now);
ok('entitlement unlimited', v.entitlement.proActive && v.entitlement.pcMax === null && v.slots.pcMax === null && v.slots.mobileMax === null);
// 到期降级
const later = now + 8 * 86400000;
ok('expired downgrade', lic.proState('u2', later).proActive === false && lic.proState('u2', later).pcMax === 2);
const v2 = lic.buildStatusView('u2', later);
ok('view downgrade', v2.entitlement.proActive === false && v2.slots.pcMax === 2);
// Pro档不走发钥
assert.throws(() => lic.issueKey('u1', 'pro7', 'paid', now), /bad-plan/); pass++; console.log('PASS issueKey rejects pro');
console.log(`TOTAL ${pass} PASS`);
