'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '../../..');
const { decideOwnedGrant, decidePhoneConnect, decideSessionHold } = require('./direct-use.cjs');
const { createBoundDevices } = require('./bound-devices.cjs');
const { createApiKeyDesk } = require('./api-key-desk.cjs');
const { createFeedbackStore } = require('../account-feedback.cjs');
const { decideHeldResume } = require('./web-keepalive-policy.cjs');
const policy = require(path.join(root, 'windows/reconnect-policy.js'));

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

test('phone connect does not ask for a pair code, device code, port, or plugin', () => {
  const ready = decidePhoneConnect({ loggedIn: true, account: 'A@B.C', owned: true, online: true });
  assert.equal(ready.ok, true);
  assert.equal(ready.needsPair, false);
  assert.equal(ready.needsDeviceCode, false);
  assert.equal(ready.needsPort, false);
  assert.equal(ready.needsPlugin, false);
  const offline = decidePhoneConnect({ loggedIn: true, account: 'a@b.c', owned: true, online: false });
  assert.equal(offline.ok, false);
  assert.equal(offline.needsDeviceCode, false);
  const app = read('server/webapp/app.js');
  const desk = app.slice(app.indexOf('Views.apikeys'), app.indexOf('const box = $(\'#akBody\''));
  assert.equal(desk.includes('placeholder="device_id"'), false);
  assert.equal(desk.includes('placeholder="设备令牌"'), false);
  assert.match(desk, /必须和这份说明书一起交给 AI/);
  assert.match(desk, /不经站长审批/);
  assert.match(desk, /撤销后立即失效/);
  assert.match(read('server/webapp/app.js'), /没点断开就一直连/);
});

test('a bound computer gets a manual without the user typing a device code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-bound-'));
  const book = createBoundDevices({ dataDir: dir });
  const hash = crypto.createHash('sha256').update('machine-local-code').digest('hex');
  assert.equal(book.record('A@B.C', hash).ok, true);
  assert.equal(book.record('A@B.C', 'not-a-hash').ok, false);
  const none = decideOwnedGrant({ account: 'a@b.c', ownedIds: [] });
  assert.equal(none.code, 'NO_BOUND_DEVICE');
  const desk = createApiKeyDesk();
  const issued = desk.generateOwned('A@B.C', '', book.list('a@b.c'));
  assert.equal(issued.ok, true);
  assert.equal(issued.deviceId, hash);
  assert.equal(issued.manual.includes('device_id：' + hash), true);
  assert.equal(issued.manual.includes(issued.secret), true);
  assert.equal(issued.manual.includes('完整命令清单'), true);
  const again = desk.downloadManual(issued.account, issued.id);
  assert.equal(again.manual.includes(issued.secret), false);
  assert.equal(desk.verify(issued.account, issued.id, issued.secret).ok, true);
  assert.equal(desk.revoke(issued.account, issued.id).ok, true);
  assert.equal(desk.verify(issued.account, issued.id, issued.secret).ok, false);
  const kept = desk.generateOwned('a@b.c', '', book.list('a@b.c'));
  assert.equal(kept.deviceId, hash);
  assert.notEqual(kept.secret, issued.secret);
  const stranger = decideOwnedGrant({ account: 'other@b.c', deviceId: hash, ownedIds: book.list('other@b.c') });
  assert.equal(stranger.code, 'NOT_OWNED');
  const server = read('server/ext/server.js');
  assert.match(server, /boundDevices\.record\(auth\.user, r\.deviceHash\)/);
  assert.match(server, /generateOwned/);
});

test('an accidental drop keeps reconnecting until the user disconnects', () => {
  for (let i = 0; i < 12; i++) {
    const held = decideHeldResume({
      deviceId: 'pc-1', authAlive: true, deviceInDirectory: true, deviceOnline: false, attempts: i,
    });
    assert.equal(held.retry, true);
    assert.equal(held.exhausts, false);
    assert.equal(held.action, 'wait-backoff');
    assert.equal(decideSessionHold({ authAlive: true, deviceInDirectory: true, deviceOnline: false }).retry, true);
  }
  const stopped = decideHeldResume({
    deviceId: 'pc-1', userStopped: true, authAlive: true, deviceInDirectory: true, deviceOnline: false, attempts: 0,
  });
  assert.equal(stopped.reason, 'user-disconnect');
  assert.equal(stopped.retry, false);
  assert.equal(policy.holdNetwork(40, 'network').retry, true);
  assert.equal(policy.holdNetwork(40, 'network').exhausts, false);
  assert.equal(policy.holdNetwork(1, 'credential').retry, false);
  assert.equal(policy.holdNetwork(1, 'cancelled').reason, 'user-disconnect');
  const watch = read('windows/watchdog.js');
  assert.match(watch, /没点断开就一直接这台/);
  assert.equal(watch.includes('maxAttempts'), false);
});

test('install source turns autostart on and uninstall removes it', () => {
  const nsi = read('windows/installer.nsi');
  assert.match(nsi, /CurrentVersion\\Run" "QFRemote"/);
  assert.match(nsi, /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "QFRemote"/);
  const main = read('windows/main.js');
  assert.match(main, /setLoginItemSettings\(\{ openAtLogin: true \}\)/);
  assert.match(main, /licenseApi\('device-report'\)/);
  const pkg = JSON.parse(read('windows/package.json'));
  assert.equal(pkg.build.files.includes('agent-heal.js'), true);
  assert.equal(pkg.build.files.includes('qf-agent-heal.ps1'), true);
  assert.equal(main.includes("require('./agent-heal')"), false);
});

test('feedback list is the same account and the web asks for that list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fb2-'));
  const store = createFeedbackStore({ dataDir: dir });
  assert.equal(store.submit('A@B.C', '同号一条').ok, true);
  store.submit('other@b.c', '别人的');
  const mine = store.list('a@b.c');
  assert.equal(mine.length, 1);
  assert.equal(mine[0].text, '同号一条');
  const server = read('server/ext/server.js');
  assert.match(server, /GET' && p === '\/license\/api\/feedback'/);
  assert.match(read('server/webapp/app.js'), /反馈已记在当前账号/);
});

test('web files still have no brand blue', () => {
  const web = ['app.js', 'app.css', 'session.css', 'index.html', 'entry-contract.js', 'tile-plane.js']
    .map((name) => read('server/webapp/' + name)).join('\n');
  assert.equal(web.includes('MeshCentral'), false);
  for (const color of ['#2470E0', '#3F8CFF', '#5B9BFF', '#0B2B5B']) assert.equal(web.includes(color), false);
  assert.equal(read('server/ext/license-core.js').includes('direct-20261228'), false);
});
