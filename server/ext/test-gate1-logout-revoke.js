'use strict';
// 第一门真实链三缺陷回归（2026-12-31）：
// 1) 正常登出吊销旧 xid，旧 cookie ext me 须 401；
// 2) 验真正缓存定版 5 秒（MC 停机至多放行 5 秒）、负缓存 30 秒；
// 3) 原生专用 TLS 监听候选：只放行原生路径+健康检查。
const fs = require('fs'); const os = require('os'); const path = require('path');
const crypto = require('crypto'); const http = require('http'); const https = require('https');
const { execFileSync } = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfext-gate1-'));
process.env.QFEXT_NO_LISTEN = '1';
process.env.QFEXT_DATA_DIR = path.join(tmp, 'data');
process.env.QFEXT_DB_FILE = path.join(tmp, 'no-such.db');
process.env.QFEXT_LEDGER_FILE = path.join(tmp, 'no-ledger.json');
fs.mkdirSync(path.join(tmp, 'lic'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'lic', 'state.json'), JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} }));
process.env.QFLIC_DIR = path.join(tmp, 'lic');
// 自签证书供原生 TLS 监听候选测试
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=app.qfremote.top', '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
process.env.QFR_NATIVE_TLS_PORT = '18446';
process.env.QFR_NATIVE_TLS_CERT_FILE = path.join(tmp, 'cert.pem');
process.env.QFR_NATIVE_TLS_KEY_FILE = path.join(tmp, 'key.pem');

const ext = require('./server');
let passed = 0, failed = 0;
function t(name, cond) { if (cond) { passed++; console.log('ok  -', name); } else { failed++; console.log('FAIL-', name); } }
function req(port, method, p, cookie, tls) {
  return new Promise((resolve, reject) => {
    const lib = tls ? https : http;
    const r = lib.request({ hostname: '127.0.0.1', port, path: p, method, rejectUnauthorized: false,
      headers: cookie ? { Cookie: cookie } : {} }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString() }));
    });
    r.on('error', reject); r.end();
  });
}
(async () => {
  t('正缓存定版 5000ms', ext.VALIDATE_CACHE_POSITIVE_MS === 5000);
  t('负缓存定版 30000ms', ext.VALIDATE_CACHE_NEGATIVE_MS === 30000);
  const server = ext.createExtServer(undefined, undefined, undefined, null);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const xid = 'gate1testxid', sig = 'gate1testsig';
  const key = crypto.createHash('sha256').update(xid + '.' + sig).digest('hex');
  ext.validateCache.set(key, { at: Date.now(), user: 'gate1user', siteadmin: 0 });
  const cookie = 'xid=' + xid + '; xid.sig=' + sig;
  const me1 = await req(port, 'GET', '/license/api/me', cookie);
  t('登出前 me 200', me1.status === 200);
  const lo = await req(port, 'POST', '/license/api/logout', cookie);
  t('登出 200', lo.status === 200);
  t('revokedXids 已登记', !!(ext.revokedXids()[key] && ext.revokedXids()[key].exp > Date.now()));
  const me2 = await req(port, 'GET', '/license/api/me', cookie);
  t('登出后旧 cookie me 401', me2.status === 401);
  // 原生 TLS 监听候选
  t('nativeTlsServer 已装配', !!server.nativeTlsServer);
  await new Promise((r) => server.nativeTlsServer.listen(0, '127.0.0.1', r));
  const tport = server.nativeTlsServer.address().port;
  const health = await req(tport, 'GET', '/health', null, true);
  t('TLS health 200', health.status === 200);
  const other = await req(tport, 'GET', '/license/api/me', cookie, true);
  t('TLS 非原生路径 404', other.status === 404);
  const native = await req(tport, 'POST', '/license/api/qfcore/native/v1', null, true);
  t('TLS 原生路径进 dispatch（未装配 503，非 403 恒拒）', native.status === 503);
  server.close(); server.nativeTlsServer.close();
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
