'use strict';
// Pro 双余额细则验收（2026-12-13 补联动）：
//  - 联动消耗：Pro 生效期间普通按天钥暂停计时（普通余额不烧）
//  - 降级时序：Pro 到期后首次观察恢复普通钥计时，暂停区间正确累计
//  - 到期翻转保护：Pro 暂停中的钥不因底期过点被误判过期
//  - 封禁冻结复合：双暂停只记一段，两者都解除才恢复
//  - 槽位降级：Pro 过期后新绑回 2+2 上限，Pro 期超额绑定保留（不误删）
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('./license-core');

const D = 86400000;
const T0 = Date.parse('2026-12-13T00:00:00Z');
let fakeNow = T0;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-link-'));
const lic = createLicenseCore({ dir, allowEmptyState: true, clock: () => fakeNow, mirrorFile: path.join(dir, 'mirror.json') });
let pass = 0;
function ok(name, cond, extra) {
  assert(cond, name + (extra !== undefined ? ' ' + JSON.stringify(extra) : ''));
  pass++;
  console.log('PASS', name);
}
const keysOf = (u) => Object.values(lic.state().keys).filter((k) => k.username === u);
const remainOf = (u, now) => {
  const v = lic.buildStatusView(u, now);
  return v.keyExpiresMs - now;
};
const at = (t, fn) => { fakeNow = t; const r = fn(); return r; };

// ---------- 1. 联动消耗：Pro 生效即暂停普通钥 ----------
at(T0, () => { lic.ensureAccount('u1', T0, {}); });
const g = at(T0, () => lic.grantPurchase('u1', 'd30', 'paid', T0, { orderId: 'ord-u1-1' }));
at(T0, () => lic.activateKey(g.key, T0));
const t1 = T0 + 6 * 3600 * 1000;
at(t1, () => lic.grantPro('u1', 'pro7', 'paid', t1, { orderId: 'ord-u1-pro' }));
const k1 = keysOf('u1')[0];
ok('P1 联动消耗：Pro 生效后普通钥立即暂停计时', k1.timing === 'paused' && k1.proPausedAt === t1 && k1.pauseStartMs === t1);
const remAtGrant = remainOf('u1', t1);
ok('P2 联动消耗：暂停点剩余余额 = 30天-6小时', remAtGrant === 30 * D - 6 * 3600 * 1000, { remAtGrant });
const tMid = t1 + 3 * D;
ok('P3 联动消耗：Pro 中期普通余额不烧（剩余不变）', remainOf('u1', tMid) === remAtGrant);

// ---------- 2. 降级时序：Pro 到期首次观察恢复 ----------
const proUntil = lic.proState('u1', tMid).proUntil;
const tAfter = proUntil + 3600 * 1000; // 到期后 1 小时才被观察到
at(tAfter, () => lic.lazyExpireKeys('u1', tAfter));
const k1r = keysOf('u1')[0];
ok('P4 降级时序：Pro 到期后首次观察恢复计时', k1r.timing === 'active' && k1r.proPausedAt === null);
ok('P5 降级时序：恢复后剩余余额与暂停点一致（不丢时段、不重复计）', remainOf('u1', tAfter) === remAtGrant, { remain: remainOf('u1', tAfter), expect: remAtGrant });
ok('P6 降级时序：键仍 activated', k1r.lifecycle === 'activated');

// ---------- 3. 到期翻转保护：底期在 Pro 期间过点的钥不误判过期 ----------
at(T0, () => { lic.ensureAccount('u2', T0, {}); });
const g2 = at(T0, () => lic.grantPurchase('u2', 'd1', 'paid', T0, { orderId: 'ord-u2-1' }));
at(T0, () => lic.activateKey(g2.key, T0));
const tGrant = T0 + 3600 * 1000; // 1 小时后 Pro 生效（7 天）
at(tGrant, () => lic.grantPro('u2', 'pro7', 'paid', tGrant, { orderId: 'ord-u2-pro' }));
const tProEnd = lic.proState('u2', tGrant).proUntil;
const tResume2 = tProEnd + 3600 * 1000;
at(tResume2, () => lic.lazyExpireKeys('u2', tResume2));
const k2 = keysOf('u2')[0];
ok('P7 到期翻转保护：底期在 Pro 期间过点，恢复后仍 activated 且剩余为正', k2.lifecycle === 'activated' && remainOf('u2', tResume2) > 0, { remain: remainOf('u2', tResume2) });

// ---------- 4. 封禁冻结复合：双暂停只记一段，两者都解除才恢复 ----------
at(T0, () => { lic.ensureAccount('u3', T0, {}); });
const g3 = at(T0, () => lic.grantPurchase('u3', 'd30', 'paid', T0, { orderId: 'ord-u3-1' }));
at(T0, () => lic.activateKey(g3.key, T0));
const tGrant3 = T0 + 2 * 3600 * 1000;
at(tGrant3, () => lic.grantPro('u3', 'pro7', 'paid', tGrant3, { orderId: 'ord-u3-pro' }));
const rem3 = remainOf('u3', tGrant3);
const tBan = tGrant3 + 1 * D;
at(tBan, () => lic.applyBan({ targetType: 'account', target: 'u3', code: 'B1', permanent: false, days: 1, actor: 'test', evidence: 'test' }, tBan));
const tBanEnd = tBan + 1 * D; // 仍处于 Pro 期内
at(tBanEnd + 3600 * 1000, () => lic.expireBans(tBanEnd + 3600 * 1000));
let k3 = keysOf('u3')[0];
ok('P8 封禁复合：封禁到期但 Pro 仍生效，普通钥保持暂停', k3.timing === 'paused');
const tProEnd3 = lic.proState('u3', tBanEnd).proUntil;
at(tProEnd3 + 3600 * 1000, () => lic.lazyExpireKeys('u3', tProEnd3 + 3600 * 1000));
k3 = keysOf('u3')[0];
ok('P9 封禁复合：Pro 到期后恢复，剩余余额与 Pro 前一致', k3.timing === 'active' && remainOf('u3', tProEnd3 + 3600 * 1000) === rem3, { remain: remainOf('u3', tProEnd3 + 3600 * 1000), expect: rem3 });

// ---------- 5. 槽位降级：Pro 过期后新绑回 2+2，超额绑定保留 ----------
at(T0, () => { lic.ensureAccount('u4', T0, {}); });
const g4 = at(T0, () => lic.grantPurchase('u4', 'd30', 'paid', T0, { orderId: 'ord-u4-1' }));
at(T0, () => lic.activateKey(g4.key, T0));
ok('P10 槽位：普通期绑满 2+2', lic.bindKey('u4', g4.key.str, 'pc1', 'pc', T0).ok && lic.bindKey('u4', g4.key.str, 'pc2', 'pc', T0).ok
  && lic.bindKey('u4', g4.key.str, 'm1', 'mobile', T0).ok && lic.bindKey('u4', g4.key.str, 'm2', 'mobile', T0).ok);
ok('P11 槽位：普通期第 3 台 PC 拒绝', lic.bindKey('u4', g4.key.str, 'pc3', 'pc', T0).ok === false);
const tGrant4 = T0 + 3600 * 1000;
at(tGrant4, () => lic.grantPro('u4', 'pro7', 'paid', tGrant4, { orderId: 'ord-u4-pro' }));
ok('P12 槽位：Pro 期超额绑定放行', lic.bindKey('u4', g4.key.str, 'pc3', 'pc', tGrant4).ok && lic.bindKey('u4', g4.key.str, 'm3', 'mobile', tGrant4).ok);
const tEnd4 = lic.proState('u4', tGrant4).proUntil;
const v4 = lic.buildStatusView('u4', tEnd4 + 3600 * 1000);
ok('P13 槽位降级：Pro 过期后名额回 2+2', v4.slots.pcMax === 2 && v4.slots.mobileMax === 2);
ok('P14 槽位降级：Pro 期超额绑定保留（不误删存量）', v4.slots.pc === 3 && v4.slots.mobile === 3, { slots: v4.slots });
ok('P15 槽位降级：Pro 过期后新增第 4 台 PC 拒绝', lic.bindKey('u4', g4.key.str, 'pc4', 'pc', tEnd4 + 3600 * 1000).ok === false);

// ---------- 6. 支付订单链（commerce）同样联动 ----------
at(T0, () => { lic.ensureAccount('u5', T0, {}); });
const g5 = at(T0, () => lic.grantPurchase('u5', 'd30', 'paid', T0, { orderId: 'ord-u5-1' }));
at(T0, () => lic.activateKey(g5.key, T0));
const t5 = T0 + 3600 * 1000;
const o5 = at(t5, () => lic.createOrder('u5', 'pro7', t5));
const cb5 = at(t5, () => lic.simPayCallback(o5.id, 6, t5));
ok('P16 commerce：订单支付发 Pro 并联动暂停普通钥', cb5.ok && cb5.pro && keysOf('u5')[0].timing === 'paused' && keysOf('u5')[0].proPausedAt === t5);

// ---------- 7. Pro 续购叠加：暂停持续、剩余不烧 ----------
const before7 = remainOf('u1', tAfter);
const t7 = tAfter + 2 * D;
at(t7, () => lic.grantPro('u1', 'pro1', 'paid', t7, { orderId: 'ord-u1-pro2' }));
ok('P17 续购：普通钥再次进入联动暂停', keysOf('u1')[0].timing === 'paused');
const tEnd7 = lic.proState('u1', t7).proUntil;
at(tEnd7 + 3600 * 1000, () => lic.lazyExpireKeys('u1', tEnd7 + 3600 * 1000));
ok('P18 续购：再次降级恢复后余额与暂停点一致', remainOf('u1', tEnd7 + 3600 * 1000) === before7, { remain: remainOf('u1', tEnd7 + 3600 * 1000), expect: before7 });

fs.rmSync(dir, { recursive: true, force: true });
console.log(`TOTAL ${pass} PASS`);
