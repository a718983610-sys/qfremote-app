'use strict';
// Protocol witness beside APK UI chain: register A/B/C, shim login/logout
// old-cookie 401, native login + directory via TLS 443, http directory 403,
// ext logout revokes native ticket (old ticket directory 401).
const https = require('https'), http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const S = process.env.GATE1CI_STACK, EV = path.join(process.env.GITHUB_WORKSPACE, 'gate1-evidence');
const { A, B, C } = JSON.parse(fs.readFileSync(path.join(S, 'accounts.json'), 'utf8'));
const log = [];
function rec(step, status, detail) { const r = { at: new Date().toISOString(), step, status, detail }; log.push(r); console.log(JSON.stringify(r)); }
function req(o, body) {
  return new Promise((resolve, reject) => {
    const lib = o.proto === 'https' ? https : http;
    const r = lib.request({ hostname: '127.0.0.1', port: o.port, path: o.path, method: o.method || 'GET', headers: o.headers || {}, rejectUnauthorized: false, servername: o.servername, timeout: 20000 }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString('utf8') }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', reject);
    if (body) r.write(body); r.end();
  });
}
async function register(u) {
  const body = JSON.stringify({ username: u.user, password: u.pass, password2: u.pass });
  const r = await req({ proto: 'https', port: 18445, path: '/api/register', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'CF-Connecting-IP': u.ip, Cookie: 'qfr_did=' + u.did } }, body);
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec('register ' + u.user, r.status, { ok: j.ok, code: j.code || null }); return r.status;
}
async function shimLogin(u) {
  const body = new URLSearchParams({ username: u.user, password: u.pass, qfrememberdevice: '1' }).toString();
  const r = await req({ port: 18450, path: '/qf-login', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, body);
  const cookies = (r.headers['set-cookie'] || []).map(c => c.split(';')[0]);
  rec('shim-login ' + u.user, r.status, { cookieNames: cookies.map(c => c.split('=')[0]) });
  return cookies.join('; ');
}
async function me(cookie, label) {
  const r = await req({ port: 8448, path: '/license/api/me', headers: { Cookie: cookie } });
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec('ext-me ' + label, r.status, { ok: j.ok, username: j.username || j.user || null, code: j.code || null }); return r.status;
}
async function nativeLogin(u) {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const proofKey = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const body = JSON.stringify({ username: u.user, password: u.pass, application: 'android', proofKey });
  const r = await req({ proto: 'https', port: 18446, servername: 'app.qfremote.top', path: '/license/api/qfcore/native-login/v1', method: 'POST', headers: { Host: 'app.qfremote.top', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, body);
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec('native-tls443-login ' + u.user, r.status, { ok: j.ok, code: j.code || null, ticketSha256: j.compactTicket ? crypto.createHash('sha256').update(j.compactTicket).digest('hex') : null });
  return { j, kp };
}
async function directory(sess, label, proto, port) {
  const body = Buffer.from('{"action":"directory"}');
  const nonce = crypto.randomBytes(32).toString('hex'), stamp = Math.floor(Date.now() / 1000);
  const compactHash = crypto.createHash('sha256').update(sess.j.compactTicket).digest('hex');
  const bodyHash = crypto.createHash('sha256').update(body).digest('hex');
  const input = Buffer.from(['qfr.native-request/1', 'https://app.qfremote.top', '/license/api/qfcore/native/v1', 'POST', compactHash, bodyHash, nonce, String(stamp), ''].join('\n'));
  const sig = crypto.sign('sha256', input, { key: sess.kp.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const r = await req({ proto, port, servername: 'app.qfremote.top', path: '/license/api/qfcore/native/v1', method: 'POST', headers: { Host: 'app.qfremote.top', 'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: 'QFRNative1 ' + sess.j.compactTicket, 'x-qfr-native-proof': 'v1.' + nonce + '.' + stamp + '.' + sig } }, body);
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec('native-directory ' + label, r.status, { ok: j.ok, code: j.code || null, devices: Array.isArray(j.devices) ? j.devices.length : null });
  return r.status;
}
(async () => {
  let fail = 0; const expect = (name, got, want) => { if (got !== want) { fail = 1; rec('EXPECT-FAIL ' + name, got, { want }); } };
  expect('registerA', await register(A), 200);
  expect('registerB', await register(B), 200);
  expect('registerC', await register(C), 200);
  const cookieC = await shimLogin(C);
  expect('meC', await me(cookieC, 'C before logout'), 200);
  const sess = await nativeLogin(C);
  if (sess.j.ok) {
    expect('dirTls', await directory(sess, 'C via TLS443', 'https', 18446), 200);
    expect('dirHttp403', await directory(sess, 'C via http8448 expect403', 'http', 8448), 403);
  } else fail = 1;
  const lo = await req({ port: 18450, path: '/logout', headers: { Cookie: cookieC } });
  rec('shim-logout C', lo.status, {});
  expect('oldCookie401', await me(cookieC, 'C old cookie after logout expect401'), 401);
  if (sess.j.ok) expect('oldTicket401', await directory(sess, 'C old ticket after logout expect401', 'https', 18446), 401);
  fs.writeFileSync(path.join(EV, 'witness.json'), JSON.stringify(log, null, 1));
  rec('witness-overall', fail ? 0 : 200, { fail });
  fs.writeFileSync(path.join(EV, 'witness.json'), JSON.stringify(log, null, 1));
  process.exit(fail);
})().catch(e => { rec('fatal', 0, { err: String(e && e.message || e) }); fs.writeFileSync(path.join(EV, 'witness.json'), JSON.stringify(log, null, 1)); process.exit(1); });
