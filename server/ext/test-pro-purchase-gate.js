'use strict';
// 买 Pro 前置校验（会员合同 RF-Q09 / 登记册 M-01）：首次付费 Pro 须有效
// 付费普通会员；试用/免费/积分/邀请不替代；续购不重复卡；永久 Pro 不再
// 开放限期购买；下单入口（orders-core）即拦。
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createLicenseCore } = require('./license-core');
const { createOrdersCore } = require('./orders-core');
let pass = 0; const ok = (n, c) => { assert(c, n); pass++; console.log('PASS', n); };
const DAY = 86400000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'progate-'));
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false, shotPayEnabled: true }));
const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
const T0 = Date.parse('2027-01-01T10:00:00+08:00');

// 只有试用：拦
lic.registerSuccess('trialonly', 'dev-t', 'ip-t', T0);
ok('试用不能买Pro', lic.proPurchaseGate('trialonly', T0).code === 'PRO_REQUIRES_PAID_STANDARD');
// 免费钥：拦
lic.ensureAccount('freeuser', T0, {});
lic.issueKey('freeuser', 'd30', 'free', T0, { actor: 'admin' });
ok('免费普通不能买Pro', lic.proPurchaseGate('freeuser', T0).ok === false);
// 积分钥：拦
lic.ensureAccount('pointsuser', T0, {});
lic.issueKey('pointsuser', 'd30', 'points', T0, { actor: 'points-welfare' });
ok('积分普通不能买Pro', lic.proPurchaseGate('pointsuser', T0).ok === false);
// 邀请 Pro 在期但无付费普通：仍拦（豁免不推导付费规则）
lic.ensureAccount('invitepro', T0, {});
lic.grantProDays('invitepro', 10, 'invite', T0, { grantId: 'inv-pro-1' });
ok('邀请Pro不能替代付费前置', lic.proPurchaseGate('invitepro', T0).ok === false);
// 付费普通在期：放行
lic.ensureAccount('paiduser', T0, {});
const paidKey = lic.grantPurchase('paiduser', 'd30', 'paid', T0, { orderId: 'ord-paid-1' });
lic.bindKey('paiduser', paidKey.key.str, 'dev-paid', 'pc', T0); // 激活起算，40天后已过期
ok('付费普通在期可买Pro', lic.proPurchaseGate('paiduser', T0).ok === true
  && lic.proPurchaseGate('paiduser', T0).basis === 'paid-standard');
// 付费普通过期且从未买 Pro：拦
lic.ensureAccount('expiredpaid', T0, {});
const g = lic.grantPurchase('expiredpaid', 'd1', 'paid', T0, { orderId: 'ord-exp-1' });
lic.bindKey('expiredpaid', g.key.str, 'dev-exp', 'pc', T0);
ok('付费普通过期后不能首次买Pro', lic.proPurchaseGate('expiredpaid', T0 + 2 * DAY).ok === false);
// 已买过付费 Pro、普通已过期：续购放行（取得后独立生效）
lic.grantPro('paiduser', 'pro7', 'paid', T0, { orderId: 'ord-pro-1' });
lic.syncAccountLinkage('paiduser', T0 + 7 * DAY); // Pro到期时联动恢复普通计时（evaluate同口径）
ok('付费Pro续购不重复卡前置', lic.proPurchaseGate('paiduser', T0 + 40 * DAY).ok === true
  && lic.proPurchaseGate('paiduser', T0 + 40 * DAY).basis === 'paid-pro-renewal');
// 永久付费普通：放行
lic.ensureAccount('permuser', T0, {});
lic.grantPurchase('permuser', 'permanent', 'paid', T0, { orderId: 'ord-perm-1', keepLegacyPermanent: true });
ok('永久付费普通可买Pro', lic.proPurchaseGate('permuser', T0).ok === true);
// 已有永久 Pro：不再开放限期购买
lic.grantPermanentPro('permuser', 'invite', T0, { grantId: 'perm-pro-1' });
ok('永久Pro不再买限期Pro', lic.proPurchaseGate('permuser', T0).code === 'ALREADY_PERMANENT_PRO');
// 封禁中：拦
lic.ensureAccount('bannedpaid', T0, {});
lic.grantPurchase('bannedpaid', 'd30', 'paid', T0, { orderId: 'ord-ban-1' });
lic.applyBan({ targetType: 'account', target: 'bannedpaid', code: 'B8', days: 7, reason: 'test' }, T0);
ok('冻结中不能买Pro', lic.proPurchaseGate('bannedpaid', T0).code === 'ACCOUNT_BANNED');

// orders-core 下单入口即拦（不让付款后才发现）
const orders = createOrdersCore({ dir, lic });
const blocked = orders.createOrder('trialonly', 'pro7', 'wechat', T0);
ok('下单入口拦无前置Pro', blocked.ok === false && blocked.code === 'PRO_REQUIRES_PAID_STANDARD');
const allowed = orders.createOrder('paiduser', 'pro7', 'wechat', T0);
ok('下单入口放行有前置Pro', allowed.ok === true);
const normalOrder = orders.createOrder('trialonly', 'd7', 'wechat', T0);
ok('普通套餐下单不受Pro前置影响', normalOrder.ok === true);
ok('reward3不可下单', orders.createOrder('paiduser', 'reward3', 'wechat', T0).code === 'VALIDATION');
console.log('TOTAL', pass, 'PASS');
