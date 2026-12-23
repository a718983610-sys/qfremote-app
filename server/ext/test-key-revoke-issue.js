'use strict';
// 收回密钥同步结束试用 + 发放并立即激活（2026-12-13 站长实测两 bug）
// 运行：node server/ext/test-key-revoke-issue.js
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createLicenseCore } = require('./license-core');
const T = Date.parse('2026-12-13T06:00:00Z');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-keyfix-'));
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
let pass = 0, fail = 0;
const ok = (n, c) => { c ? (pass++, console.log('ok  -', n)) : (fail++, console.log('FAIL-', n)); };

// 1 发放并立即激活：free
const k1 = lic.issueKey('alice', 'd7', 'free', T, { actor: 'admin' });
ok('发放默认未激活', k1.lifecycle === 'unactivated');
const a1 = lic.activateIssuedKey('alice', k1.id, T, { actor: 'admin' });
ok('立即激活 lifecycle', a1.ok && a1.lifecycle === 'activated');
ok('激活到期 T+7d', a1.expiresMs === T + 7 * 86400000);
ok('激活后软件放行', lic.evaluate('alice', T + 1000, { channel: 'software' }).allow === true);
ok('重复激活幂等', lic.activateIssuedKey('alice', k1.id, T + 1000, {}).alreadyActivated === true);

// 2 paid grantPurchase 后激活（新发）
const g = lic.grantPurchase('bob', 'd30', 'paid', T, { actor: 'admin', orderId: 'ord_test1' });
const a2 = lic.activateIssuedKey('bob', g.key.id, T, { actor: 'admin' });
ok('paid 发放激活+网页放行', a2.lifecycle === 'activated' && lic.evaluate('bob', T + 1000, { channel: 'web' }).allow === true);

// 3 永久激活
const k3 = lic.issueKey('carol', 'permanent', 'paid', T, { actor: 'admin' });
const a3 = lic.activateIssuedKey('carol', k3.id, T, { actor: 'admin' });
ok('永久激活无到期', a3.lifecycle === 'activated' && a3.expiresMs === null);

// 4 收回：试用在期+付费钥，收回后试用结束、双渠道拒
lic.state().accounts['dave'] = { username: 'dave', createdAt: T, legacy: false, trial: { startAt: T, expiresMs: T + 72 * 3600000 }, trialSlots: { pc: ['h1'], mobile: [] }, contactEmail: null };
const k4 = lic.issueKey('dave', 'd7', 'paid', T, { actor: 'admin' });
lic.activateIssuedKey('dave', k4.id, T, { actor: 'admin' });
ok('收回前网页放行', lic.evaluate('dave', T + 1000, { channel: 'web' }).allow === true);
const r = lic.reclaimAccountKeys('dave', T + 2000, { actor: 'admin' });
ok('收回 ok+trialEnded', r.ok && r.trialEnded === true);
ok('收回后网页拒', lic.evaluate('dave', T + 3000, { channel: 'web' }).allow === false);
ok('收回后软件拒（试用已结束）', lic.evaluate('dave', T + 3000, { channel: 'software' }).allow === false);
ok('试用槽已清', lic.state().accounts['dave'].trialSlots.pc.length === 0);

// 5 仅试用无钥也可收回结束试用
lic.state().accounts['erin'] = { username: 'erin', createdAt: T, legacy: false, trial: { startAt: T, expiresMs: T + 72 * 3600000 }, contactEmail: null };
ok('仅试用软件放行', lic.evaluate('erin', T + 1000, { channel: 'software' }).allow === true);
const r2 = lic.reclaimAccountKeys('erin', T + 2000, { actor: 'admin' });
ok('仅试用收回 ok', r2.ok && r2.trialEnded === true && r2.reclaimed.length === 0);
ok('仅试用收回后软件拒', lic.evaluate('erin', T + 3000, { channel: 'software' }).allow === false);

// 6 已收回钥不误激活
const a6 = lic.activateIssuedKey('dave', k4.id, T + 4000, { actor: 'admin' });
ok('已收回不激活', a6.ok === false && a6.lifecycle === 'revoked');


// 7 付费永久发放并激活 → 网页开通（站长 16:49 截图套餐）
const g7 = lic.grantPurchase('frank', 'permanent', 'paid', T, { actor: 'admin', orderId: 'ord_perm7', keepLegacyPermanent: true });
lic.activateIssuedKey('frank', g7.key.id, T, { actor: 'admin' });
ok('付费永久 webEnabled', lic.buildStatusView('frank', T + 1).webEnabled === true);
ok('付费永久网页放行', lic.evaluate('frank', T + 1, { channel: 'web' }).allow === true);

// 8 付费叠加到免费未激活钥：来源不改标，网页须开通
const k8 = lic.issueKey('grace', 'd7', 'free', T, { actor: 'admin' });
const g8 = lic.grantPurchase('grace', 'd30', 'paid', T + 1000, { actor: 'admin', orderId: 'ord_stack8' });
ok('叠加同钥且来源仍 free', g8.key.id === k8.id && g8.key.source === 'free');
lic.activateIssuedKey('grace', g8.key.id, T + 1000, { actor: 'admin' });
ok('付费叠加免费钥 webEnabled', lic.buildStatusView('grace', T + 2000).webEnabled === true);
ok('付费叠加免费钥网页放行', lic.evaluate('grace', T + 2000, { channel: 'web' }).allow === true);
ok('叠加钥仍不可转赠（来源未改标）', lic.initiateTransfer('grace', k8.id, 'frank', T + 2000).code === 'FREE_NOT_TRANSFERABLE');

// 9 付费叠加到免费已激活钥：网页须开通
const k9 = lic.issueKey('heidi', 'd7', 'free', T, { actor: 'admin' });
lic.activateIssuedKey('heidi', k9.id, T, {});
lic.grantPurchase('heidi', 'd30', 'paid', T + 1000, { actor: 'admin', orderId: 'ord_stack9' });
ok('付费叠加已激活免费钥 webEnabled', lic.buildStatusView('heidi', T + 2000).webEnabled === true);

// 10 已有免费永久未激活，付费发放永久：升级开通+激活，不再 alreadyPermanent 卡死
const k10 = lic.issueKey('ivan', 'permanent', 'free', T, { actor: 'admin' });
const g10 = lic.grantPurchase('ivan', 'permanent', 'paid', T + 1000, { actor: 'admin', orderId: 'ord_perm10', keepLegacyPermanent: true });
ok('免费永久付费升级回原钥', !g10.alreadyPermanent && g10.key.id === k10.id && g10.upgradedWeb === true);
lic.activateIssuedKey('ivan', g10.key.id, T + 1000, { actor: 'admin' });
ok('升级永久已激活+webEnabled', lic.buildStatusView('ivan', T + 2000).webEnabled === true
  && lic.buildStatusView('ivan', T + 2000).keyLifecycle === 'activated');
ok('已付费永久重复发放仍拒', lic.grantPurchase('ivan', 'permanent', 'paid', T + 3000, { actor: 'admin', orderId: 'ord_perm10b', keepLegacyPermanent: true }).alreadyPermanent === true);

// 11 免费叠加不误开通网页
const k11 = lic.issueKey('judy', 'd7', 'free', T, { actor: 'admin' });
lic.activateIssuedKey('judy', k11.id, T, {});
ok('纯免费 webEnabled=false', lic.buildStatusView('judy', T + 1).webEnabled === false);

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
