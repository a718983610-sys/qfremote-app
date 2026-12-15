'use strict';
// 试用网页版翻门（M-L51/55）：试用仅 Win/Android，网页须真实付费；
// 试用在期网页显示 G4 非 G2。运行：node server/ext/test-trial-web-gate.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLicenseCore } = require('./license-core');
const T = Date.parse('2026-12-13T04:00:00Z');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-trialweb-'));
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
// 注册试用账号（ensureAccount 经 evaluate 触发前先手工落账号试用窗）
lic.state().accounts['trialuser'] = { username: 'trialuser', createdAt: T, legacy: false, trial: { startAt: T, expiresMs: T + 72 * 3600000 }, contactEmail: null };
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('ok  -', name); } else { fail++; console.log('FAIL-', name); } }
const web = lic.evaluate('trialuser', T + 3600000, { channel: 'web' });
ok('试用在期网页 G4 不放行', web.allow === false && web.code === 'G4' && web.msgCode === 'L13' && web.trial === true);
const soft = lic.evaluate('trialuser', T + 3600000, { channel: 'software' });
ok('试用在期软件端放行', soft.allow === true && soft.trial === true);
const view = lic.buildStatusView('trialuser', T + 3600000);
ok('webEnabled 只认付费（试用 false）', view.webEnabled === false && view.webBy === null);
const webAfter = lic.evaluate('trialuser', T + 73 * 3600000, { channel: 'web' });
ok('试用到期网页 G2', webAfter.allow === false && webAfter.code === 'G2');
console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
