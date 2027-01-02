'use strict';
// Post-UI diagnostic + positive-ownership recheck: native login A/B from
// host and directory counts (expect A=1 preset device, B=0) after the UI
// chain, proving the binding survived logout/switch/offline/recovery.
// Desensitized: A/B labels + username sha256 only.
const https = require('https'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const S = process.env.GATE1CI_STACK, EV = path.join(process.env.GITHUB_WORKSPACE, 'gate1-evidence');
const { A, B } = JSON.parse(fs.readFileSync(path.join(S, 'accounts.json'), 'utf8'));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function post(pathname, body, headers) {
  return new Promise((resolve) => {
    const r = https.request({ hostname: '127.0.0.1', port: 18446, path: pathname, method: 'POST', rejectUnauthorized: false, servername: 'app.qfremote.top', headers: { Host: 'app.qfremote.top', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...(headers || {}) } }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, j }); });
    });
    r.on('error', e => resolve({ status: 0, j: { code: String(e.message) } }));
    r.write(body); r.end();
  });
}
async function check(label, u) {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const proofKey = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const login = await post('/license/api/qfcore/native-login/v1',
    JSON.stringify({ username: u.user, password: u.pass, application: 'android', proofKey }));
  const out = { label, userSha256: sha(u.user), loginStatus: login.status, ok: !!login.j.ok, code: login.j.code || null, directoryStatus: null, devices: null };
  if (login.j.ok && login.j.compactTicket) {
    const body = Buffer.from('{"action":"directory"}');
    const nonce = crypto.randomBytes(32).toString('hex'), stamp = Math.floor(Date.now() / 1000);
    const input = Buffer.from(['qfr.native-request/1', 'https://app.qfremote.top', '/license/api/qfcore/native/v1', 'POST', sha(login.j.compactTicket), sha(body), nonce, String(stamp), ''].join('\n'));
    const sig = crypto.sign('sha256', input, { key: kp.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const dir = await post('/license/api/qfcore/native/v1', body, {
      Authorization: 'QFRNative1 ' + login.j.compactTicket,
      'x-qfr-native-proof': 'v1.' + nonce + '.' + stamp + '.' + sig,
    });
    out.directoryStatus = dir.status;
    out.devices = Array.isArray(dir.j.devices) ? dir.j.devices.length : null;
    out.deviceNames = Array.isArray(dir.j.devices) ? dir.j.devices.map(d => d.name) : null;
  }
  return out;
}
(async () => {
  const out = [await check('A', A), await check('B', B)];
  fs.writeFileSync(path.join(EV, 'witness-post.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out));
  const ok = out[0].devices === 1 && out[1].devices === 0;
  process.exit(ok ? 0 : 1);
})();
