'use strict';
// Gate8 same-package: register account A on the isolated stack only.
// Evidence desensitized: label + username sha256, no password.
const https = require('https'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const S = process.env.GATE1CI_STACK, EV = path.join(process.env.GITHUB_WORKSPACE, 'gate8-evidence');
const acct = JSON.parse(fs.readFileSync(path.join(S, 'accounts.json'), 'utf8'));
const A = acct.A;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const body = JSON.stringify({ username: A.user, password: A.pass, password2: A.pass });
const r = https.request({
  hostname: '127.0.0.1', port: 18445, path: '/api/register', method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'CF-Connecting-IP': A.ip, Cookie: 'qfr_did=' + A.did },
  rejectUnauthorized: false, timeout: 20000,
}, res => {
  const c = []; res.on('data', d => c.push(d));
  res.on('end', () => {
    let j = {}; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch {}
    const rec = { at: new Date().toISOString(), step: 'register A (isolated stack)', status: res.statusCode, ok: !!j.ok, code: j.code || null, userSha256: sha(A.user) };
    fs.mkdirSync(EV, { recursive: true });
    fs.writeFileSync(path.join(EV, 'register-a.json'), JSON.stringify(rec, null, 1));
    console.log(JSON.stringify(rec));
    process.exit(res.statusCode === 200 && j.ok ? 0 : 1);
  });
});
r.on('timeout', () => r.destroy(new Error('timeout')));
r.on('error', e => { console.error('register error', e.message); process.exit(1); });
r.write(body); r.end();
