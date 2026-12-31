'use strict';
// Post-UI diagnostic: native login A/B from host (same shape as witness C)
// to separate account/server rejection from APK-side failure.
const https = require('https'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const S = process.env.GATE1CI_STACK, EV = path.join(process.env.GITHUB_WORKSPACE, 'gate1-evidence');
const { A, B } = JSON.parse(fs.readFileSync(path.join(S, 'accounts.json'), 'utf8'));
function nativeLogin(u) {
  return new Promise((resolve) => {
    const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const proofKey = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
    const body = JSON.stringify({ username: u.user, password: u.pass, application: 'android', proofKey });
    const r = https.request({ hostname: '127.0.0.1', port: 18446, path: '/license/api/qfcore/native-login/v1', method: 'POST', rejectUnauthorized: false, servername: 'app.qfremote.top', headers: { Host: 'app.qfremote.top', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch {}
        resolve({ user: u.user, status: res.statusCode, ok: !!j.ok, code: j.code || null }); });
    });
    r.on('error', e => resolve({ user: u.user, status: 0, ok: false, code: String(e.message) }));
    r.write(body); r.end();
  });
}
(async () => {
  const out = [await nativeLogin(A), await nativeLogin(B)];
  fs.writeFileSync(path.join(EV, 'witness-post.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out));
})();
