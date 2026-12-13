'use strict';
/*
 * 补改线1（2026-12-13 站长「有问题的就补，改」）回归：
 *  A. QFClash 渠道代码清理：license-core 无 qfclash 分支（残留 channel
 *     值按 software 口径判、照判槽位）、ext 无 qfclash-access /
 *     qfclash-login-note / login-devices 路由、个人中心无「登录设备」
 *     板块、loginshim 不再记 qfr_src=qfclash 登录、k2 只认
 *     software/web。
 *  B. 明文密码闭合：手动退出置持久标记 qfManualLogout 并清旧明文
 *     密码副本 qfCredPass；MeshCentral 登录页见标记只回填账号、
 *     不回填密码、不程序化提交；用户亲手点登录才清标记；新控制台
 *     doLogout/doLogin 同步共享标记。
 * 跑法：node --test server/ext/test-gap-fix-1.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createLicenseCore } = require('./license-core');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const NOW = Date.parse('2026-12-13T03:00:00Z');

function coreFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-gap1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = path.join(dir, 'license'); fs.mkdirSync(ledger);
  fs.writeFileSync(path.join(ledger, 'config.json'), JSON.stringify({ shadow: false }));
  const core = createLicenseCore({ dir: ledger, mirrorFile: path.join(dir, 'mirror', 'status.json'), allowEmptyState: true });
  core.save();
  return core;
}

test('A1 license-core: qfclash channel collapses to software, slots still judged', (t) => {
  const core = coreFixture(t);
  const key = core.issueKey('alice001', 'd7', 'paid', NOW); core.activateKey(key, NOW); core.save();
  const plain = core.evaluate('alice001', NOW, { channel: 'qfclash' });
  assert.equal(plain.allow, true); assert.equal(plain.code, 'OK');
  // 带 deviceCode 时照 software 占槽（旧 qfclash 分支永不判槽位）
  const withDevice = core.evaluate('alice001', NOW, { channel: 'qfclash', deviceCode: 'dev-1', platform: 'pc' });
  assert.equal(withDevice.allow, true);
  assert.equal(withDevice.slotReserved, true);
  // 未激活账号 qfclash 与 software 同回 G1，不另开渠道放行
  core.issueKey('bob00001', 'd7', 'paid', NOW); core.save();
  assert.equal(core.evaluate('bob00001', NOW, { channel: 'qfclash' }).code, 'G1');
  assert.equal(core.evaluate('bob00001', NOW, { channel: 'software' }).code, 'G1');
});

test('A2 ext/loginshim/home/k2: no qfclash channel surface remains', () => {
  const ext = read('server/ext/server.js');
  assert.equal(/qfclash/i.test(ext), false);
  assert.equal(ext.includes('/home/api/login-devices'), false);
  const home = read('server/ext/home-page.js');
  assert.equal(/qfclash/i.test(home), false);
  assert.equal(home.includes('登录设备'), false);
  assert.equal(home.includes('login-devices'), false);
  const shim = read('server/loginshim/server.js');
  assert.equal(/qfclash/i.test(shim), false);
  const k2 = read('server/k2-wiring/index.js');
  assert.equal(k2.includes("'qfclash'"), false);
  const lic = read('server/ext/license-core.js');
  assert.equal(lic.includes("ctx.channel === 'qfclash'"), false);
});

test('B1 manual logout: persistent marker set, legacy plaintext pass cleared', () => {
  const custom = read('server/meshcentral/public/scripts/custom.js');
  assert.equal(custom.includes("localStorage.removeItem('qfCredPass')"), true);
  assert.equal(custom.includes("localStorage.setItem('qfManualLogout', '1')"), true);
  // 账号与记住标记保留（只回填账号），不得连带清掉
  assert.equal(custom.includes("localStorage.removeItem('qfCredUser')"), false);
  assert.equal(custom.includes("localStorage.removeItem('qfCredOn')"), false);
  const app = read('server/webapp/' + JSON.parse(read('server/webapp/ASSETS.json')).files['app.js']);
  assert.equal(app.includes("localStorage.setItem('qfManualLogout', '1')"), true);
  assert.equal(app.includes("localStorage.removeItem('qfCredPass')"), true);
  assert.equal(app.includes("localStorage.removeItem('qfManualLogout')"), true);
});

test('B2 login pages: manual-logout marker blocks password refill and programmatic submit', () => {
  for (const rel of [
    'server/meshcentral/views/login2.handlebars',
    'server/meshcentral/views/translations/login2_zh-chs.handlebars',
    'server/meshcentral/views/translations/login2_zh-cht.handlebars',
  ]) {
    const page = read(rel);
    // 三路标记任一命中即走只回填账号分支（持久标记防关标签重开绕过）
    assert.equal(page.includes("qfLs('qfManualLogout') === '1'"), true, rel);
    assert.equal(page.includes("qfLs('qf-console-manual-logout') === '1'"), true, rel);
    // 用户亲手点登录清标记；程序化提交只在标记不存在时发生
    assert.equal(page.includes("qfLs('qfManualLogout', null)"), true, rel);
    // 密码永不落 localStorage：qfCredPass 只许清除、不许写入
    assert.equal(/qfLs\(QF_CRED_PASS,(?!\s*null\))/.test(page), false, rel);
    assert.equal(page.includes('qfLs(QF_CRED_PASS, null)'), true, rel);
  }
});
