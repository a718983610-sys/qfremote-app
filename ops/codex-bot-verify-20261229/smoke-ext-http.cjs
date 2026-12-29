'use strict';
// Audit only: real ext dispatcher, loopback listener and explicit synthetic stores.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-ext-http-'));
const data = path.join(dir, 'ext'), licenseDir = path.join(dir, 'license');
fs.mkdirSync(data);
Object.assign(process.env, { QFEXT_NO_LISTEN: '1', QFEXT_DATA_DIR: data, QFLIC_DIR: licenseDir,
  QFEXT_MC_URL: 'wss://127.0.0.1:9/control.ashx', QFEXT_DB_FILE: path.join(dir, 'no-db'),
  QFEXT_LEDGER_FILE: path.join(dir, 'no-ledger'), QFREMOTE_AI_CONFIG_PATH: path.join(dir, 'no-ai-config'),
  QFREMOTE_GLM_KEY_FILE: path.join(dir, 'no-ai-key') });
require(path.join(root, 'server/ext/license-core')).createLicenseCore({ dir: licenseDir, allowEmptyState: true }).save();
const cookie = 'synthetic-local-ext-cookie';
fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify({ [crypto.createHash('sha256').update(cookie).digest('hex')]: { user: 'alice', siteadmin: 0, exp: Date.now()+60000 } }));
const token = 'synthetic-local-device-token', deviceId = crypto.createHash('sha256').update(token).digest('hex');
const desk = require(path.join(root, 'server/ext/product-session/api-key-desk.cjs')).createApiKeyDesk({ dataDir: data,
  lookupDevice: () => ({ lookup: true, bound: true, owner: 'alice', deviceId, tokenHash: deviceId }) });
const issued = desk.generate('alice', deviceId, token);
assert.equal(issued.ok, true);
const server = require(path.join(root, 'server/ext/server')).createExtServer();
let checks = 0;
function check(actual, expected) { assert.deepEqual(actual, expected); checks++; }
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const request = async (route, body, authenticated = true) => {
    const res = await fetch(base+route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(authenticated ? { cookie: 'qfr_ext='+cookie } : {}) }, ...(body ? {body:JSON.stringify(body)}:{}) });
    return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
  };
  check((await request('/license/api/feedback', null, false)).status, 401);
  check((await request('/license/api/feedback', { text: 'valid feedback', ticket: 'audit_01', account: 'bob' })).body.code, 'ACCOUNT_MISMATCH');
  check((await request('/license/api/feedback', { text: 'x', ticket: 'audit_01' })).status, 400);
  check((await request('/license/api/feedback', { text: 'valid feedback', ticket: 'audit_01' })).status, 200);
  check((await request('/license/api/feedback?id=audit_01')).body.item.status, 'stored');
  check((await request('/license/api/self-api-key/status', null, false)).status, 401);
  check((await request('/license/api/self-api-key/status')).body.items.length, 1);
  const settings = await request('/license/api/self-api-key/settings', { id: issued.id, master: false, quotaTotal: 999 });
  check(settings.status, 200); check(settings.body.quotaSource, 'NO_TABLE');
  const next = await request('/license/api/self-api-key/replace', { id: issued.id });
  check(next.status, 200); check(next.cache, 'no-store'); check(next.body.manual.includes(next.body.secret), false);
  const manual = await request('/license/api/self-api-key/manual?id='+next.body.id);
  check(manual.status, 200); check(JSON.stringify(manual.body).includes(next.body.secret), false);
  const status = await request('/license/api/self-api-key/status');
  check(status.body.items.find(row => !row.revoked).settings.master, false);
  check(JSON.stringify(status.body).includes(next.body.secret), false);
  console.log(JSON.stringify({ ok: true, checks, realExtDispatcher: true, loopbackOnly: true }));
  server.closeAllConnections(); server.close(); fs.rmSync(dir, {recursive:true,force:true}); process.exit(0);
})().catch(e => { console.error(e); try { server.closeAllConnections(); server.close(); } catch (_) {} fs.rmSync(dir,{recursive:true,force:true}); process.exit(1); });
