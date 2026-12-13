'use strict';
// 主题生命周期 + 权益矩阵补测（2026-12-13，GO-17/C09 补测；不替代真机/独立签认）
// 主题：切换/持久化(重启)/换号隔离/大小写/Pro到期降级与恢复/自定义到期恢复/损坏回退
// 权益：普通2+2独立矩阵/Pro不限/到期降级后拒绝超额/积分兑换口径/状态视图一致
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createThemeCore } = require('./theme-core');
const { createLicenseCore, PLANS, PRO_POINTS_COST, PRO_POINTS_DAYS } = require('./license-core');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; console.log('PASS', m); };

// ---------- 主题生命周期 ----------
const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-theme-life-'));
let theme = createThemeCore({ dataDir: tdir });
// 目录矩阵：7 款 = 普通4 + Pro3（含自定义），锁定态随权益翻转
ok(theme.list(false).length === 7 && theme.list(false).filter(t => t.tier === 'normal').length === 4, 'catalog 4 normal');
ok(theme.list(false).filter(t => t.locked).length === 3 && theme.list(true).filter(t => t.locked).length === 0, 'locked matrix flips with pro');
// 普通切换链 + 持久化（新实例=重启）
for (const id of ['mono-dark', 'paper', 'graphite', 'classic']) {
  ok(theme.select('alice', id, false).status === 200, 'switch ' + id);
}
theme.select('alice', 'graphite', false);
theme = createThemeCore({ dataDir: tdir });
ok(theme.viewOf('alice', false).selected === 'graphite', 'persist across restart');
// 换号隔离 + 大小写归一
ok(theme.viewOf('bob', false).selected === 'classic', 'account isolation default');
theme.select('Bob', 'paper', false);
ok(theme.viewOf('bob', false).selected === 'paper' && theme.viewOf('alice', false).selected === 'graphite', 'switch account independent');
ok(theme.viewOf('ALICE', false).selected === 'graphite', 'username case-insensitive');
// Pro 选择 -> 到期降级显示 -> 恢复 Pro 后原选择恢复（存储未被降级改写）
ok(theme.select('alice', 'pro-gold-night', true).status === 200, 'pro theme select');
ok(theme.viewOf('alice', true).selected === 'pro-gold-night', 'pro theme active view');
ok(theme.viewOf('alice', false).selected === 'classic', 'pro expiry downgrade view');
ok(theme.viewOf('alice', true).selected === 'pro-gold-night', 'pro renewal restores theme');
// 到期期间改选普通主题，恢复后以最新选择为准
theme.select('alice', 'mono-dark', false);
ok(theme.viewOf('alice', true).selected === 'mono-dark', 'reselect during expiry wins');
// 自定义：上传 -> 到期降级 -> 恢复；JPEG 与超限
const jpg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64');
ok(theme.uploadCustom('carol', jpg, true).status === 200, 'custom jpeg upload');
ok(theme.viewOf('carol', false).selected === 'classic', 'custom expiry downgrade');
ok(theme.viewOf('carol', true).selected === 'custom' && theme.readCustomIcon('carol').mime === 'image/jpeg', 'custom renewal restores');
const big = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(512 * 1024)]).toString('base64');
ok(theme.uploadCustom('carol', big, true).status === 400, 'oversize rejected');
ok(theme.viewOf('carol', true).selected === 'custom', 'oversize does not clobber selection');
// 损坏/未知存储回退
fs.writeFileSync(path.join(tdir, 'theme.json'), '{broken');
ok(createThemeCore({ dataDir: tdir }).viewOf('alice', true).selected === 'classic', 'corrupt store fallback');
fs.writeFileSync(path.join(tdir, 'theme.json'), JSON.stringify({ users: { dave: { themeId: 'no-such' } } }));
ok(createThemeCore({ dataDir: tdir }).viewOf('dave', true).selected === 'classic', 'unknown stored id fallback');

// ---------- 权益矩阵 ----------
const ldir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ent-'));
fs.writeFileSync(path.join(ldir, 'config.json'), JSON.stringify({ shadow: false }));
const lic = createLicenseCore({ dir: ldir, mirrorFile: path.join(ldir, 'mirror.json'), allowEmptyState: true });
const now = Date.now(); const DAY = 86400000;
// 档位口径全矩阵
ok(PLANS.d1.price === 2 && PLANS.d7.price === 6 && PLANS.d30.price === 9.9 && PLANS.permanent.price === 18, 'normal tiers 2/6/9.9/18');
ok(PLANS.pro1.price === 2 && PLANS.pro7.price === 6 && PLANS.pro30.price === 18 && !Object.values(PLANS).some(p => p.pro && p.days === null), 'pro tiers no permanent');
ok(PRO_POINTS_COST === 2000 && PRO_POINTS_DAYS === 7, 'points 2000 -> 7d pro');
// 普通 2+2：pc/mobile 独立计数，第三台拒绝且不计犯封号
lic.ensureAccount('m1', now, {});
const g1 = lic.grantPurchase('m1', 'd30', 'paid', now, { orderId: 'ord-m1' });
ok(lic.bindKey('m1', g1.key.str, 'pc-a', 'pc', now).ok && lic.bindKey('m1', g1.key.str, 'pc-b', 'pc', now).ok, 'normal pc 2 bound');
const rejPc = lic.bindKey('m1', g1.key.str, 'pc-c', 'pc', now);
ok(rejPc.ok === false, 'normal pc 3rd rejected');
ok(lic.bindKey('m1', g1.key.str, 'mb-a', 'mobile', now).ok && lic.bindKey('m1', g1.key.str, 'mb-b', 'mobile', now).ok, 'normal mobile 2 bound (independent)');
ok(lic.bindKey('m1', g1.key.str, 'mb-c', 'mobile', now).ok === false, 'normal mobile 3rd rejected');
ok(lic.bindKey('m1', g1.key.str, 'pc-a', 'pc', now).already === true, 'rebind same device already');
let v = lic.buildStatusView('m1', now);
ok(v.slots.pcUsed === 2 && v.slots.pcMax === 2 && v.slots.mobileUsed === 2 && v.slots.mobileMax === 2, 'status view 2+2');
// Pro 不限：积分兑换发放，多台全绑，视图 null
lic.grantPro('m1', 'pro7', 'points', now, { redemptionId: 'pts-m1' });
ok(lic.proState('m1', now).proActive && lic.proState('m1', now).pcMax === null, 'pro unlimited state');
for (let i = 0; i < 5; i++) ok(lic.bindKey('m1', g1.key.str, 'pc-x' + i, 'pc', now).ok, 'pro pc extra ' + i);
for (let i = 0; i < 5; i++) ok(lic.bindKey('m1', g1.key.str, 'mb-x' + i, 'mobile', now).ok, 'pro mobile extra ' + i);
v = lic.buildStatusView('m1', now);
ok(v.entitlement.proActive && v.slots.pcMax === null && v.slots.mobileMax === null && v.slots.pcUsed === 7, 'status view pro null max');
// 到期降级：权益回 2+2，已绑超额保留计数，新绑拒绝
const after = now + 8 * DAY;
ok(lic.proState('m1', after).proActive === false && lic.proState('m1', after).pcMax === 2, 'expiry downgrade caps');
ok(lic.bindKey('m1', g1.key.str, 'pc-new', 'pc', after).ok === false, 'post-expiry new bind rejected');
v = lic.buildStatusView('m1', after);
ok(!v.entitlement.proActive && v.slots.pcMax === 2 && v.slots.pcUsed === 7, 'view downgrade keeps used count');
// 续费恢复不限
lic.grantPro('m1', 'pro30', 'paid', after, { orderId: 'ord-m1-pro30' });
ok(lic.proState('m1', after).proActive && lic.bindKey('m1', g1.key.str, 'pc-new', 'pc', after).ok, 'renewal restores unlimited');
// 无权益账号矩阵
lic.ensureAccount('m2', now, {});
ok(lic.proState('m2', now).proActive === false && lic.proState('m2', now).pcMax === 2, 'no-entitlement caps 2+2');
console.log(`theme-entitlement matrix PASS ${n}/${n}`);
