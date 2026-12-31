'use strict';
/*
 * loginshim 登录本体隔离测试（2026-12-31 gate1 补缺）
 * 真跑 server.js 本体（环境覆盖端口/数据目录/上游，缺省生产值不变），
 * 上游为本地 mock MeshCentral（https 自签，垫片 rejectUnauthorized:false）。
 * 合成账号 user-a/user-b/user-c，临时数据目录，不碰生产、不连真 MC。
 * 覆盖：密码登录会话 cookie、记住设备 Max-Age+标记、未勾选清标记、
 *   错密不签发会话、换号新会话且旧 xid 经垫片透传被上游拒（上游单会话
 *   模型：换号登录作废旧 xid；垫片不复活旧 cookie）、登出清标记、
 *   错密 5 次冻结后对密也不签发会话。
 * 回执脱敏：只打印断言名与状态，不打印 cookie 值/密码。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

let pass = 0, fail = 0;
function t(name, cond, extra) {
  if (cond) { pass++; console.log('ok  -', name); }
  else { fail++; console.log('FAIL-', name, extra ? String(extra).slice(0, 200) : ''); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loginshim-test-'));
const dataDir = path.join(tmp, 'data'); fs.mkdirSync(dataDir, { recursive: true });
// mock MC 自签证书（临时）
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(tmp, 'k.pem'),
  '-out', path.join(tmp, 'c.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });

const USERS = { 'user-a': 'pass-a-synth', 'user-b': 'pass-b-synth', 'user-c': 'pass-c-synth' };
const sessions = new Map(); // xid -> username
let seq = 0; let lastLoginBody = '';
const mockMc = https.createServer(
  { key: fs.readFileSync(path.join(tmp, 'k.pem')), cert: fs.readFileSync(path.join(tmp, 'c.pem')) },
  (req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.method === 'POST' && req.url === '/') {
        lastLoginBody = body;
        const p = new URLSearchParams(body);
        const u = String(p.get('username') || ''); const pw = String(p.get('password') || '');
        if (USERS[u] && USERS[u] === pw) {
          // 单会话模型：本次登录携带的旧 xid 作废（换号踢旧会话的上游语义）
          const old = /(?:^|;\s*)xid=([^;]+)/.exec(String(req.headers.cookie || ''));
          if (old) sessions.delete(old[1]);
          const xid = 'sess-' + (++seq) + '-' + u;
          sessions.set(xid, u);
          res.writeHead(200, { 'Content-Type': 'text/html',
            'Set-Cookie': ['xid=' + xid + '; Path=/; Secure', 'xid.sig=sig-' + seq + '; Path=/; Secure'] });
          return res.end('<html><body>console</body></html>');
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end('<html><body><form id="loginpanelform">登录失败</form></body></html>');
      }
      // 通用请求：按 xid 认会话
      const m = /(?:^|;\s*)xid=([^;]+)/.exec(String(req.headers.cookie || ''));
      const user = m ? sessions.get(m[1]) : null;
      if (req.url.startsWith('/logout')) {
        if (m) sessions.delete(m[1]);
        res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('logged-out');
      }
      if (!user) { res.writeHead(401, { 'Content-Type': 'text/plain' }); return res.end('no-session'); }
      res.writeHead(200, { 'Content-Type': 'application/json',
        'Set-Cookie': ['xid=' + m[1] + '; Path=/; Secure'] }); // 模拟 MC 普通请求重发会话 cookie
      res.end(JSON.stringify({ user }));
    });
  });

function req(port, method, urlPath, headers, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: Object.assign({}, headers, body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, (resp) => {
      const cs = []; resp.on('data', (c) => cs.push(c));
      resp.on('end', () => resolve({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(cs).toString('utf8') }));
    });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}
const login = (port, u, pw, remember, cookie) => req(port, 'POST', '/qf-login',
  Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, cookie ? { Cookie: cookie } : {}),
  new URLSearchParams(Object.assign({ username: u, password: pw }, remember ? { qfrememberdevice: 'on' } : {})).toString());
const cookiesOf = (r) => [].concat(r.headers['set-cookie'] || []);
const findCookie = (r, name) => cookiesOf(r).find((c) => c.startsWith(name + '='));
const xidOf = (r) => { const c = findCookie(r, 'xid'); return c ? c.split(';')[0].slice(4) : null; };

(async () => {
  await new Promise((r) => mockMc.listen(0, '127.0.0.1', r));
  const mcPort = mockMc.address().port;
  const shimPort = 18450 + Math.floor(Math.random() * 500);
  const shim = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, {
      QF_SHIM_PORT: String(shimPort), QF_SHIM_MC_PORT: String(mcPort),
      QF_SHIM_DATA_DIR: dataDir, QFLIC_SECRET_FILE: path.join(tmp, 'no-such-secret'),
    }), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let shimLog = ''; shim.stdout.on('data', (c) => { shimLog += c; }); shim.stderr.on('data', (c) => { shimLog += c; });
  try {
    // 等垫片起来
    for (let i = 0; i < 50; i++) {
      try { await req(shimPort, 'GET', '/_qf_whoami', {}); break; }
      catch (e) { await new Promise((r) => setTimeout(r, 100)); }
    }
    // 1) 正确密码 + 记住设备
    let r = await login(shimPort, 'user-a', USERS['user-a'], true);
    const xidA = xidOf(r);
    t('密码登录成功签发 xid 会话 cookie', r.status === 200 && !!xidA, r.status + ' ' + r.body.slice(0,120) + ' cookies=' + cookiesOf(r).map(c=>c.split('=')[0]).join(','));
    t('记住设备：xid 补 Max-Age=2592000', /Max-Age=2592000/.test(findCookie(r, 'xid') || ''));
    t('记住设备：xid.sig 补 Max-Age=2592000', /Max-Age=2592000/.test(findCookie(r, 'xid.sig') || ''));
    t('记住设备：种 qfrem=1 标记', (findCookie(r, 'qfrem') || '').startsWith('qfrem=1'));
    t('自家字段 qfrememberdevice 不转发上游', !lastLoginBody.includes('qfrememberdevice'));
    // 2) 带会话通用请求（记住标记在场，上游重发 xid 仍保 Max-Age）
    r = await req(shimPort, 'GET', '/me', { Cookie: 'xid=' + xidA + '; qfrem=1' });
    t('会话 cookie 经垫片透传上游认 user-a', r.status === 200 && JSON.parse(r.body).user === 'user-a');
    t('普通请求重发 xid 仍补 Max-Age（防冲掉持久 cookie）', /Max-Age=2592000/.test(findCookie(r, 'xid') || ''));
    // 3) 错密不签发会话
    r = await login(shimPort, 'user-a', 'wrong-pass', false);
    t('错密回登录失败且不签发 xid', r.body.includes('登录失败') && !xidOf(r));
    t('未勾选记住设备清 qfrem 标记', /qfrem=;.*Max-Age=0/.test(findCookie(r, 'qfrem') || ''));
    // 4) 换号：user-b 登录（携带 user-a 旧 xid），新会话不同，旧 xid 被踢
    r = await login(shimPort, 'user-b', USERS['user-b'], false, 'xid=' + xidA + '; qfrem=1');
    const xidB = xidOf(r);
    t('换号登录签发新 xid（与旧不同）', !!xidB && xidB !== xidA);
    t('未勾选时新 xid 不带 Max-Age', !/Max-Age=2592000/.test(findCookie(r, 'xid') || ''));
    r = await req(shimPort, 'GET', '/me', { Cookie: 'xid=' + xidA });
    t('换号后旧 xid 经垫片透传被上游拒（401，垫片不复活旧会话）', r.status === 401);
    r = await req(shimPort, 'GET', '/me', { Cookie: 'xid=' + xidB });
    t('换号后新 xid 认 user-b', r.status === 200 && JSON.parse(r.body).user === 'user-b');
    // 5) 登出清标记
    r = await req(shimPort, 'GET', '/logout', { Cookie: 'xid=' + xidB + '; qfrem=1' });
    t('登出清 qfrem 标记', /qfrem=;.*Max-Age=0/.test(findCookie(r, 'qfrem') || ''));
    r = await req(shimPort, 'GET', '/me', { Cookie: 'xid=' + xidB });
    t('登出后 xid 失效（401）', r.status === 401);
    // 6) 错密 5 次冻结，之后对密也不签发会话
    for (let i = 0; i < 5; i++) r = await login(shimPort, 'user-c', 'wrong-' + i, false);
    t('错密满 5 次触发冻结提示', r.body.includes('申诉') || r.body.includes('冻结') || r.body.includes('超过 5 次'));
    r = await login(shimPort, 'user-c', USERS['user-c'], false);
    t('冻结后对密也不签发 xid', !xidOf(r));
    t('冻结状态落盘临时数据目录', fs.existsSync(path.join(dataDir, 'freeze.json')));
  } finally {
    shim.kill('SIGKILL'); mockMc.close();
  }
  console.log('\n通过 ' + pass + ' / ' + (pass + fail) + (fail ? '；失败 ' + fail : '；失败 0'));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试崩溃：', e); process.exit(2); });
