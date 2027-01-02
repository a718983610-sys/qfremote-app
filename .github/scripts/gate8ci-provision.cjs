'use strict';
// Gate8 Android same-package CI provision: isolated stack whose public
// identifiers (gateway/authority/deployment/webAsset) align with the
// production vars baked into the formal package; only the issuer signing
// key is isolated (prod private key must not enter CI), so the formal
// package must honestly fail ticket verification. Values never printed.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = process.env.GATE1CI_STACK;
const wt = process.env.GITHUB_WORKSPACE;
const { provisionNativeAuthorityKeys } = require(path.join(wt, 'server/product-session/native-authority-assembly.cjs'));
function w0600(f, d) { fs.writeFileSync(f, d, { mode: 0o600 }); fs.chmodSync(f, 0o600); }
for (const d of ['extdata', 'lic', 'lea', 'reg', 'shimdata', 'keys', 'storage', 'state', 'replay', 'mcdata'])
  fs.mkdirSync(path.join(root, d), { recursive: true, mode: 0o700 });
w0600(path.join(root, 'lic/state.json'), JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} }));
w0600(path.join(root, 'extdata/permissions.json'), '{}');
const pair = crypto.generateKeyPairSync('ed25519');
const pkcs8 = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
const spki = pair.publicKey.export({ format: 'der', type: 'spki' });
w0600(path.join(root, 'lea-signing-key.b64'),
  Buffer.concat([pkcs8.subarray(pkcs8.length - 32), spki.subarray(spki.length - 32)]).toString('base64') + '\n');
const signPair = crypto.generateKeyPairSync('ed25519');
w0600(path.join(root, 'native-signing.pem'), signPair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
provisionNativeAuthorityKeys(path.join(root, 'keys'));
const gateway = process.env.PROD_QFR_NATIVE_GATEWAY, issuer = process.env.PROD_QFR_NATIVE_AUTHORITY;
const deployment = process.env.PROD_QFR_NATIVE_DEPLOYMENT, origin = 'https://app.qfremote.top';
const webAssetSha256 = process.env.PROD_QFR_NATIVE_WEB_ASSET_SHA256;
for (const [k, v] of Object.entries({ gateway, issuer, deployment, webAssetSha256 }))
  if (!v) { console.error('missing prod var for ' + k); process.exit(1); }
w0600(path.join(root, 'native-prod.json'), JSON.stringify({ gateway, issuer, deployment, origin, webAssetSha256 }));
w0600(path.join(root, 'native-authority.json'), JSON.stringify({
  deployment, origin, issuer, mode: 'production', bootstrap: true,
  pins: { kind: 'isolated', coordinator: 'native-head', mapping: 'native-login', login: 'native-login', binding: 'native-acl', revocation: 'native-acl', license: 'native-license' },
  storageRoot: path.join(root, 'storage'), stateDir: path.join(root, 'state'),
  keysDir: path.join(root, 'keys'), replayDir: path.join(root, 'replay'),
}));
const canon = (x) => '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + JSON.stringify(x[k])).join(',') + '}';
const marker = canon({ schema: 'qfr.product-session.v1', capability: 'qfr.readonly.rgba.v1', gateway, authority: issuer, assetSha256: webAssetSha256 });
const markerSha = crypto.createHash('sha256').update(marker).digest('hex');
const issuerSpki = signPair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
const svcPass = 'Gate1CiSvc!' + crypto.randomBytes(6).toString('hex');
w0600(path.join(root, 'reg/config.json'), JSON.stringify({
  port: 18445, bind: '127.0.0.1', tlsKey: path.join(root, 'reg/key.pem'),
  tlsCert: path.join(root, 'reg/cert.pem'), svcUser: 'gate1svc', svcPass,
  mcUrl: 'wss://127.0.0.1:18443/control.ashx',
  stateFile: path.join(root, 'reg/state.json'), logFile: path.join(root, 'reg/register.log'),
  accountsFile: path.join(root, 'reg/accounts.jsonl'),
}));
w0600(path.join(root, 'mcdata/config.json'), JSON.stringify({
  settings: { cert: '127.0.0.1', port: 18443, redirPort: 0, agentPort: 18444, mpsPort: 0, exactPorts: true, webRTC: false, allowLoginToken: true, sessionTime: 60, agentIdleTimeout: 150 },
  domains: { '': { title: 'QFRemote Gate1CI Isolated', newAccounts: false, userNameIsEmail: false, allowedOrigin: true } },
}, null, 1));
const suffix = Date.now().toString(36).slice(-5);
const accounts = {
  A: { user: 'gate1cia' + suffix, pass: 'Gate1CiA!' + suffix, ip: '45.10.20.31', did: crypto.randomBytes(16).toString('hex') },
  B: { user: 'gate1cib' + suffix, pass: 'Gate1CiB!' + suffix, ip: '91.40.50.61', did: crypto.randomBytes(16).toString('hex') },
  C: { user: 'gate1cic' + suffix, pass: 'Gate1CiC!' + suffix, ip: '77.30.40.51', did: crypto.randomBytes(16).toString('hex') },
};
// Positive-ownership device (2027-01-02 authz-original): NO preset
// ledger write. gate1ci-witness.cjs creates a real MC node visible to A
// only and binds it through A's authenticated LEA rebind route; the
// placeholder id below is replaced by the real node id in accounts.json
// and preset.json before the UI chain runs. This run proves the SAME APK
// package positively displays that device for A, hides it from B, and
// B's grab attempts are refused. Expected native directory id/name are
// derived exactly as native-authority-assembly.cjs derives them.
const presetDeviceId = 'gate1pos' + crypto.randomBytes(12).toString('hex');
accounts.preset = { deviceId: presetDeviceId };
w0600(path.join(root, 'accounts.json'), JSON.stringify(accounts));
const presetQfd = 'qfd_' + crypto.createHash('sha256')
  .update('qfr.device/1\n' + deployment + '\n' + presetDeviceId)
  .digest('hex').slice(0, 32);
const evDir = path.join(wt, 'gate1-evidence');
fs.mkdirSync(evDir, { recursive: true });
fs.writeFileSync(path.join(evDir, 'preset.json'), JSON.stringify({
  preset: 'placeholder-replaced-by-real-authz-chain-in-witness',
  deployment,
  deviceIdSha256: crypto.createHash('sha256').update(presetDeviceId).digest('hex'),
  expectedDirectoryIdTrunc: presetQfd.slice(0, 12) + '…' + presetQfd.slice(-4),
  expectedDeviceName: 'QFRemote 设备 ' + presetQfd.slice(-4),
  accountAUserSha256: crypto.createHash('sha256').update(accounts.A.user).digest('hex'),
  accountBUserSha256: crypto.createHash('sha256').update(accounts.B.user).digest('hex'),
}, null, 1));
const env = ['GATE1CI_SVC_PASS=' + svcPass].join('\n') + '\n';
fs.appendFileSync(process.env.GITHUB_ENV, env);
if (markerSha !== process.env.PROD_QFR_NATIVE_MARKER_SHA256) {
  console.error('marker mismatch vs prod var (values not printed)'); process.exit(1);
}
console.log('provisioned marker matches prod var; issuer key isolated');
