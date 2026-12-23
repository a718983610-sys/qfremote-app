'use strict';
// 删除设备用户面（2026-12-13 详版实查 D）：decideDeviceDeleteOwned 归属判定 +
// 端点/UI 接线静态断言。后端 deleteNode 此前只有卸载注销一条路。
// 运行：node server/ext/test-device-delete.js（退出码 0=通过）。
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfext-devdel-'));
process.env.QFEXT_NO_LISTEN = '1';
process.env.QFEXT_DATA_DIR = path.join(tmp, 'data');
process.env.QFEXT_DB_FILE = path.join(tmp, 'no-such.db');
process.env.QFEXT_LEDGER_FILE = path.join(tmp, 'no-ledger.json');
fs.mkdirSync(path.join(tmp, 'lic'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'lic', 'state.json'), JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} }));
process.env.QFLIC_DIR = path.join(tmp, 'lic');

const S = require('./server');
let passed = 0, failed = 0;
function t(name, cond) {
  if (cond) { passed++; console.log('ok  -', name); }
  else { failed++; console.log('FAIL-', name); }
}

const docs = new Map([
  ['node//abc', { _id: 'node//abc', type: 'node', meshid: 'mesh//m1', links: { 'user//alice': { rights: 0x8000 } } }],
  ['mesh//m1', { _id: 'mesh//m1', type: 'mesh', links: { 'user//alice': { rights: 0xFFFFFFFF } } }],
  ['node//shared', { _id: 'node//shared', type: 'node', meshid: 'mesh//m2', links: { 'user//bob': { rights: 0xFFFFFFFF }, 'user//alice': { rights: 0x1 } } }],
  ['mesh//m2', { _id: 'mesh//m2', type: 'mesh', links: { 'user//bob': { rights: 0xFFFFFFFF } } }],
  ['node//nolinks', { _id: 'node//nolinks', type: 'node' }],
]);
t('本人归属（卸载权）可删', S.decideDeviceDeleteOwned(docs, 'alice', 'abc').ok === true);
t('node// 前缀归一后可删', S.decideDeviceDeleteOwned(docs, 'alice', 'node//abc').nodeid === 'abc');
t('共享可见但非归属 404 不放行', (() => {
  const v = S.decideDeviceDeleteOwned(docs, 'alice', 'shared');
  return v.ok === false && v.status === 404 && v.code === 'NOT_FOUND';
})());
t('归属数据源不可用 fail-closed 503', S.decideDeviceDeleteOwned(null, 'alice', 'abc').status === 503);
t('节点无 links 证据 503 不放行', S.decideDeviceDeleteOwned(docs, 'alice', 'nolinks').status === 503);
t('节点不存在于归属源 503 不放行', S.decideDeviceDeleteOwned(docs, 'alice', 'xyz').status === 503);
t('空 nodeid 400', S.decideDeviceDeleteOwned(docs, 'alice', '').status === 400);

const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
t('端点 POST /api/device/delete 已注册', serverSrc.includes("p === '/api/device/delete'"));
t('端点走 deleteNode 且审计留痕', serverSrc.includes('leaChannel.deleteNode(verdict.nodeid)')
  && serverSrc.includes("ev: 'device-deleted'"));
t('stats 设备带 nodeid 供 UI 删除', serverSrc.includes('devices.push({ nodeid: nid,'));

const homeSrc = fs.readFileSync(path.join(__dirname, 'home-page.js'), 'utf8');
t('首页设备卡有删除按钮+确认弹窗', homeSrc.includes('data-deldev') && homeSrc.includes('确认删除')
  && homeSrc.includes("api('/api/device/delete'"));

const privacy = fs.readFileSync(path.join(__dirname, '..', 'nginx', 'policy', 'privacy.html'), 'utf8');
t('隐私正文不再与智谱披露矛盾', privacy.includes('已披露的第三方人工智能服务处理')
  && !privacy.includes('<li>除法律法规要求外，我们不会向第三方提供您的信息。</li>'));
t('隐私注销口径同步自助注销+冷静期', privacy.includes('账号安全') && privacy.includes('15 天冷静期'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
