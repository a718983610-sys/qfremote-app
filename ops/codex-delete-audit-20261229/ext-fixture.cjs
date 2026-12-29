'use strict';
// A test-only subprocess with private stores and pre-authenticated test cookies.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const dir = process.argv[2], dataDir = path.join(dir, 'ext'), licDir = path.join(dir, 'license');
const root = path.resolve(__dirname, '../..');
const { createAccountSelfService } = require(path.join(root, 'server/ext/account-selfservice-core'));
Object.assign(process.env, {
  QFEXT_NO_LISTEN: '1', QFEXT_ACCOUNT_DELETE_EXECUTE: '', QFEXT_SOCIAL_DELETE: '',
  QFEXT_DATA_DIR: dataDir, QFLIC_DIR: licDir, QFEXT_MC_DATA_DIR: path.join(dir, 'mc'),
  QFEXT_MC_URL: 'wss://127.0.0.1:9/control.ashx', QFEXT_DB_FILE: path.join(dir, 'no-db'),
  QFEXT_LEDGER_FILE: path.join(dir, 'no-ledger'), QFEXT_LEA_DIR: path.join(dir, 'lea'),
  QFEXT_AI_CONFIG: path.join(dir, 'no-ai'), QFREMOTE_AI_CONFIG_PATH: path.join(dir, 'no-ai'),
  QFREMOTE_GLM_KEY_FILE: path.join(dir, 'no-ai-key'),
});
fs.mkdirSync(dataDir, { recursive: true });
const lic = require(path.join(root, 'server/ext/license-core')).createLicenseCore({
  dir: licDir, allowEmptyState: true, mirrorFile: path.join(dir, 'mirror'),
});
lic.registerSuccess('alice', 'test-device', '8.8.8.8', Date.now());
lic.save();
fs.writeFileSync(path.join(licDir, 'internal.secret'), 'test-internal-secret');
const session = user => ({ user, siteadmin: user === 'bob' ? 0xffffffff : 0, exp: Date.now() + 60000 });
fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(Object.fromEntries(['alice', 'bob']
  .map(user => [crypto.createHash('sha256').update('test-cookie-' + user).digest('hex'), session(user)]))));
(async () => {
  const service = createAccountSelfService({ dataDir, now: Date.now });
  await service.requestDeletion({ username: 'alice', password: 'test', confirmText: '注销' }, { verifyPassword: () => true });
  const server = require(path.join(root, 'server/ext/server')).createExtServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  process.send({ port: server.address().port });
  process.on('message', () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
})().catch(e => { console.error(e); process.exit(1); });
