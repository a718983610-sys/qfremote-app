'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '../../..');
const { SITES, decideControl } = require('./control-gate.cjs');
const { createApiKeyDesk } = require('./api-key-desk.cjs');
const { createBoundDevices } = require('./bound-devices.cjs');
const { allows } = require('../permission-settings');
const { createAccountSelfService, DELETION_CHECKLIST } = require('../account-selfservice-core');
const { createDeleteSocialStep } = require('../account-social-purge.cjs');

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

test('control keeps only session ownership', () => {
  const refused = ['health', 'freshness', 'expired', 'receipt', 'whitelist', 'blacklist'];
  const ok = decideControl({
    loggedIn: true,
    account: 'A@B.C',
    sessionAccount: 'a@b.c',
    owned: true,
    op: 'ui.click',
    health: 'bad',
    fresh: false,
    expired: true,
    receiptOk: false,
    whitelisted: false,
    blacklisted: true,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.code, 'OWNED');
  assert.deepEqual(ok.ignored, refused);
  assert.equal(decideControl({ loggedIn: false, account: 'a@b.c' }).code, 'LOGIN');
  assert.equal(decideControl({ loggedIn: true, account: 'a@b.c', sessionAccount: 'other@b.c', owned: true }).code, 'FOREIGN');
  assert.equal(decideControl({ loggedIn: true, account: 'a@b.c', owned: false }).code, 'UNBOUND');
  assert.equal(allows(null, 'input', { owner: true, credentialValid: true, expired: true }).ok, true);
  assert.equal(allows(null, 'input', { owner: true, credentialValid: true, revoked: true }).reason, 'revoked');
  const ids = SITES.map((s) => s.id);
  assert.deepEqual(ids, ['view-channel', 'permission-expiry', 'tile-health', 'receipt', 'whitelist', 'fast-lane', 'keepalive-stale']);
  assert.equal(read('server/ext/license-core.js').includes('gate-20261228'), false);
  assert.equal(read('server/webapp/app.js').includes('过期后回到快照'), false);
  assert.match(read('server/webapp/app.js'), /一键全开/);
  assert.match(read('server/ext/server.js'), /self-api-key\/settings/);
  assert.match(read('server/ext/server.js'), /self-api-key\/replace/);
});

test('a new key keeps the device, the settings, and resets the quota', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-keybind-'));
  const book = createBoundDevices({ dataDir: dir });
  const hash = crypto.createHash('sha256').update('pc-local').digest('hex');
  assert.equal(book.record('A@B.C', hash).ok, true);
  const desk = createApiKeyDesk({ dataDir: dir });
  const issued = desk.generateOwned('A@B.C', '', book.list('a@b.c'), {
    pro: { active: true },
    quotaTotal: 2,
    settings: { master: true, items: { screen: true, input: false, clipboard: true, files: true, audio: true, system: true } },
  });
  assert.equal(issued.ok, true);
  assert.equal(issued.deviceId, hash);
  assert.equal(issued.pro.active, true);
  assert.match(issued.manual, /换钥步骤/);
  assert.match(issued.manual, /不用重新绑机/);
  assert.equal(issued.manual.includes(issued.secret), true);
  assert.equal(desk.aiUse('a@b.c', issued.id, issued.secret, 1).ok, true);
  assert.equal(desk.aiUse('a@b.c', issued.id, issued.secret, 1).quotaUsed, 2);
  const stopped = desk.aiUse('a@b.c', issued.id, issued.secret, 1);
  assert.equal(stopped.ok, false);
  assert.equal(stopped.code, 'QUOTA');
  assert.equal(stopped.switchKey, true);
  const clicked = decideControl({ loggedIn: true, account: 'a@b.c', owned: true, op: 'ui.click', expired: true });
  assert.equal(clicked.ok, true);
  const replaced = desk.replaceKey('a@b.c', issued.id);
  assert.equal(replaced.ok, true);
  assert.equal(replaced.deviceId, hash);
  assert.equal(replaced.settings.items.input, false);
  assert.equal(replaced.pro.active, true);
  assert.equal(replaced.migratedFrom, issued.id);
  assert.equal(desk.verify('a@b.c', issued.id, issued.secret).ok, false);
  assert.equal(desk.aiUse('a@b.c', replaced.id, replaced.secret, 1).ok, true);
  assert.equal(desk.downloadManual('a@b.c', replaced.id).manual.includes(replaced.secret), false);
  const opened = desk.openAll('a@b.c', replaced.id);
  assert.equal(opened.settings.items.input, true);
  assert.equal(opened.boundTo, 'key');
  const other = desk.generateOwned('a@b.c', hash, book.list('a@b.c'));
  assert.equal(other.ok, true);
  assert.equal(desk.setSettings('a@b.c', replaced.id, { items: { files: false } }).code, 'NOT_FOUND');
  assert.equal(desk.setSettings('a@b.c', other.id, { items: { audio: false } }).settings.items.audio, false);
  assert.equal(desk.setSettings('other@b.c', other.id, { master: false }).code, 'NOT_FOUND');
});

test('deletion settlement runs only when every purge adapter is armed', async () => {
  const prev = process.env.QFEXT_SOCIAL_DELETE;
  delete process.env.QFEXT_SOCIAL_DELETE;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-settle-'));
  let now = 1_700_000_222_000;
  const svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 1000 });
  const req = await svc.requestDeletion(
    { username: 'A@B.C', password: 'pw', confirmText: '注销', ip: '127.0.0.1' },
    { verifyPassword: async () => true }
  );
  assert.equal(req.ok, true);
  const step = createDeleteSocialStep({
    enabled: () => process.env.QFEXT_SOCIAL_DELETE === '1',
    postFriends: async () => ({ ok: true }),
    postForum: async () => ({ ok: true }),
  });
  const steps = {};
  let calls = 0;
  for (const item of DELETION_CHECKLIST) {
    if (item.kind !== 'purge') continue;
    steps[item.id] = item.id === 'delete-social' ? step : async () => { calls += 1; return { ok: true }; };
  }
  now += 5000;
  const held = await svc.executeDue({ steps });
  assert.equal(held[0].ok, false);
  assert.equal(calls, 0);
  assert.equal(svc.deletionStatus('a@b.c').pending, true);
  process.env.QFEXT_SOCIAL_DELETE = '1';
  try {
    const done = await svc.executeDue({ steps });
    assert.equal(done[0].ok, true);
    assert.equal(svc.deletionStatus('a@b.c').status, 'executed');
    assert.equal(calls, 9);
  } finally {
    if (prev === undefined) delete process.env.QFEXT_SOCIAL_DELETE;
    else process.env.QFEXT_SOCIAL_DELETE = prev;
  }
  assert.equal(read('server/ext/server.js').includes("QFEXT_SOCIAL_DELETE === '1'"), true);
  assert.equal(read('server/ext/server.js').includes("QFEXT_ACCOUNT_DELETE_EXECUTE !== '1'"), true);
  assert.equal(read('server/ext/server.js').includes("runMcdbOp('ban', u)"), false);
  assert.equal(read('windows/installer.nsi').includes('QuietUninstallString'), true);
  assert.equal(read('windows/installer.nsi').includes('DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "QFRemote"'), true);
});
