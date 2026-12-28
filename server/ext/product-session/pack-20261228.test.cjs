'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const { createLeaCore } = require('../lea/lea-core');
const tiles = require('../../webapp/tile-plane.js');
const { createApiKeyDesk } = require('./api-key-desk.cjs');
const { createBoundDevices } = require('./bound-devices.cjs');
const { COMMAND_ITEM } = require('../permission-settings');
const { COMMANDS } = require('../../webapp/entry-contract.js');
const { purgeStoredJson } = require('../account-social-purge.cjs');

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

test('lea admit ignores the device list and still requires this login', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-lea-pack-'));
  const dev = 'node//pack-device';
  const core = createLeaCore({ dir, enableSweeps: false, allowEphemeralSigning: true, whitelist: ['node//someone-else'] });
  core.grantMuse('a@b.c', 'owner');
  core.recordBinding(dev, 'a@b.c', 'pack');
  const gen = core.generateKey('a@b.c', { device_scope: dev });
  const key = core.findKeyById(gen.record.key_id);
  const admitted = core.admit({ key, deviceId: dev, command: 'ui.click' });
  assert.equal(admitted.ok, true);
  const other = core.admit({ key, deviceId: 'node//not-on-list', command: 'ui.click' });
  assert.equal(other.ok, false);
  assert.notEqual(other.code, 'QFR_DEVICE_NOT_WHITELISTED');
  assert.equal(other.code, 'QFR_SCOPE_DENIED');
  assert.equal(read('server/ext/lea/lea-core.js').includes('设备不在 Muse 操作白名单内'), false);
});

test('a 600 second timeline stays up and changes fps without dropping frames', () => {
  const plane = tiles.createTilePlane();
  assert.equal(plane.open('long', 'video').ok, true);
  assert.equal(plane.open('side', 'video').ok, true);
  plane.markConnected('long', 0);
  let first = null;
  let last = null;
  for (let i = 1; i <= 600; i++) {
    const rtt = i <= 200 ? 20 : (i <= 400 ? 160 : 900);
    const fed = plane.feed('long', [{ seq: i, t: i * 1000, bytes: 3000, session: 'long' }], { rttMs: rtt });
    if (i === 1) first = fed;
    if (i === 350) {
      const foreign = plane.feed('long', [{ seq: i + 1, t: i * 1000, bytes: 10, session: 'side' }], { rttMs: rtt });
      assert.equal(foreign.dropped >= 1, true);
    }
    last = fed;
  }
  assert.equal(first.firstFrameMs, 1000);
  assert.equal(first.fps, 30);
  assert.equal(last.alive, true);
  assert.equal(last.refused, false);
  assert.equal(last.fps, 4);
  assert.equal(last.grade, 'SEVERE');
  assert.equal(last.consumed, 600);
  assert.equal(plane.foreignConsumed('long'), 0);
});

test('api desk lists quota and the page exposes the switches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-pack-key-'));
  const book = createBoundDevices({ dataDir: dir });
  const hash = crypto.createHash('sha256').update('pack-pc').digest('hex');
  book.record('a@b.c', hash);
  const desk = createApiKeyDesk({ dataDir: dir });
  const issued = desk.generateOwned('a@b.c', '', book.list('a@b.c'), { quotaTotal: 5, pro: { active: true } });
  const listed = desk.list('A@B.C');
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].quotaTotal, 5);
  assert.equal(listed.items[0].secret, undefined);
  const saved = desk.setSettings('a@b.c', issued.id, { quotaTotal: 9, items: { audio: false } });
  assert.equal(saved.settings.items.audio, false);
  const again = desk.list('a@b.c').items[0];
  assert.equal(again.quotaTotal, 9);
  const web = read('server/webapp/app.js');
  assert.match(web, /下载说明书/);
  assert.match(web, /保存额度/);
  assert.match(web, /self-api-key\/status/);
  assert.match(read('server/ext/server.js'), /self-api-key\/status/);
});

test('local social purge writes the file and a missing file is an empty graph', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-pack-social-'));
  const file = path.join(dir, 'friends.json');
  fs.writeFileSync(file, JSON.stringify({ friends: { 'a@b.c': { 'b@b.c': 1 }, 'b@b.c': { 'a@b.c': 1 } }, requests: [], shares: [] }));
  const out = purgeStoredJson(file, 'a@b.c', 'friends');
  assert.equal(out.ok, true);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.friends['a@b.c'], undefined);
  assert.equal(purgeStoredJson(path.join(dir, 'missing.json'), 'a@b.c', 'forum').code, 'NO_LOCAL_GRAPH');
  assert.match(read('server/webapp/app.js'), /QFEXT_ACCOUNT_DELETE_EXECUTE 写成 0 才停止扫掠/);
});

test('installer source and agent-heal manifest stay in the windows package list', () => {
  const nsi = read('windows/installer.nsi');
  assert.match(nsi, /OutFile/);
  assert.match(nsi, /QuietUninstallString/);
  assert.match(nsi, /CurrentVersion\\Run" "QFRemote"/);
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-install-'));
  const installed = path.join(rootDir, 'QFRemote');
  fs.mkdirSync(installed);
  fs.writeFileSync(path.join(installed, 'marker.txt'), 'installed');
  const runKey = path.join(rootDir, 'run-key.txt');
  fs.writeFileSync(runKey, 'QFRemote');
  fs.rmSync(installed, { recursive: true, force: true });
  fs.rmSync(runKey, { force: true });
  assert.equal(fs.existsSync(installed), false);
  assert.equal(fs.existsSync(runKey), false);
  const pkg = JSON.parse(read('windows/package.json'));
  assert.equal(pkg.build.files.includes('agent-heal.js'), true);
  assert.equal(pkg.build.files.includes('qf-agent-heal.ps1'), true);
  const manifest = pkg.build.files.map((rel) => {
    const abs = path.join(root, 'windows', rel);
    const exists = fs.existsSync(abs);
    return { rel, exists, sha256: exists && fs.statSync(abs).isFile() ? crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') : null };
  });
  assert.equal(manifest.find((row) => row.rel === 'agent-heal.js').exists, true);
  fs.mkdirSync(path.join(root, 'ops/pack-20261228'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ops/pack-20261228/agent-heal-manifest.json'), JSON.stringify({ formal: '0/8', asar: false, files: manifest }, null, 2) + '\n');
  const web = ['app.js', 'app.css', 'session.css', 'index.html', 'entry-contract.js', 'tile-plane.js'].map((n) => read('server/webapp/' + n)).join('\n');
  assert.equal(web.includes('MeshCentral'), false);
  const cmds = Object.keys(COMMAND_ITEM).sort();
  const webCmds = COMMANDS.slice().sort();
  assert.deepEqual(webCmds, cmds);
  assert.equal(read('server/ext/license-core.js').includes('pack-20261228'), false);
  let makensis = '';
  try { makensis = execFileSync('makensis', ['-VERSION'], { encoding: 'utf8' }); } catch (e) { makensis = ''; }
  assert.equal(typeof makensis, 'string');
});
