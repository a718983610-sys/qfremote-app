'use strict';
// Wine e2e (round13): staged package (test-hooks agent exe) driven
// by the launcher exactly as autostart would -- spawn agent, enroll
// bundle, pin presentation through the round12 gate, forwarder to
// the relay assembly, consent signed by the real PE agent verified
// against the presented pin, inject applied, unconsented clipboard
// scope refused. Wine != real Windows: popup point-and-click,
// SendInput landing, DPAPI and Task Scheduler autostart remain
// unverified (see REPORT).
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const root = path.join(__dirname, '..');
const work = path.join(root, 'raw', 'wine-e2e');
const stagedWine = path.join(root, 'raw', 'staged-wine');
const { stagePackage } = require('../candidate/stage-package.cjs');
const testExe = path.join(root, '..', '..', '..', '..', 'round11', // round14 merged-tree depth
  '03-windows-host', 'raw', 'build', 'qfr-host-agent-test.exe');
const manifest = stagePackage({ out: stagedWine, agentExe: testExe,
  allowTestAgent: true });
assert.equal(manifest.agentBuild, 'test-hooks');
const { createHostLauncher } = require(path.join(stagedWine,
  'host-launcher.cjs'));
const { createHostRelayAssembly, createPinGateAssembly } =
  require(path.join(stagedWine, 'host-relay-launcher.cjs'));
const { verifyPackage } = require(path.join(stagedWine,
  'verify-package.cjs'));
assert.equal(verifyPackage(stagedWine).ok, true);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const canon = x => Array.isArray(x)
  ? '[' + x.map(canon).join(',') + ']' : JSON.stringify(x);
let pass = 0;
const ok = name => { pass++; console.log('ok', name); };
let seq = 0;
const fid = () => 'wine-frame-' + (++seq);

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
async function waitFor(fn, what, ms = 60000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('timeout: ' + what);
    await sleep(200);
  }
}

(async () => {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const device = 'lea-wine-1';
  const pinsFile = path.join(work, 'pins.json');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec',
    { namedCurve: 'P-256' });
  const ledgerFile = path.join(work, 'ledger.json');
  fs.writeFileSync(ledgerFile, JSON.stringify({ [device]:
    publicKey.export({ format: 'der', type: 'spki' })
      .toString('base64url') }) + '\n', { mode: 0o600 });
  const relayPort = await freePort();
  const relay = createHostRelayAssembly({ env: {
    QFR_HOST_RELAY_TCP_PORT: String(relayPort),
    QFR_HOST_RELAY_LEA_DEVICE_ID: device,
    QFR_TOUCH_HOST_PINS_FILE: pinsFile } });
  await relay.start();
  const gate = createPinGateAssembly({ env: {
    QFR_TOUCH_HOST_PINS_FILE: pinsFile,
    QFR_HOST_LEA_LEDGER_FILE: ledgerFile } });

  const launcher = createHostLauncher({
    env: {
      QFR_HOST_AGENT_EXE: path.join(stagedWine, 'qfr-host-agent.exe'),
      QFR_HOST_LEA_DEVICE_ID: device,
      QFR_HOST_STATE_DIR: path.join(work, 'state'),
      QFR_HOST_RELAY_TCP: '127.0.0.1:' + relayPort,
      QFR_HOST_AGENT_WRAPPER: 'xvfb-run -a wine',
      QFR_HOST_AGENT_PATH_PREFIX: 'Z:',
      QFR_HOST_AGENT_START_TIMEOUT_MS: '180000',
    },
    agentEnv: {
      WINEPREFIX: path.join(root, 'raw', '.wine-prefix'),
      WINEDEBUG: '-all',
      QFR_HOST_AUTO_DECISION: 'allow',
      QFR_HOST_AUTO_EDITABLE: '1',
    },
    reconnectMinMs: 500, reconnectMaxMs: 5000,
    leaSignFn: bytes => crypto.sign('sha256', bytes,
      { key: privateKey, dsaEncoding: 'ieee-p1363' })
      .toString('base64url'),
    presentPin: async ({ bundle, transport }) =>
      gate.present({ sessionDeviceId: device, bundle, transport }),
    log: e => console.log('launcher', JSON.stringify(e)),
  });
  try {
    const status = await launcher.start();
    assert.equal(status.enrollment, 'presented');
    assert.ok(/^[0-9a-f]{64}$/.test(status.hostKey));
    ok('launcher spawned Wine agent, bundle presented, pin registered');
    const pins = JSON.parse(fs.readFileSync(pinsFile, 'utf8'));
    assert.ok(pins[device]);
    assert.equal(relay.pinnedHostKey(), status.hostKey);
    await waitFor(() => relay.status().connected, 'relay connected');
    ok('forwarder connected to relay assembly (hello accepted)');

    const challenge = { account: 'acct-wine', device: 'dev-wine',
      session: 'sess-wine', revision: '1.2.3.4',
      hostKey: status.hostKey, scope: 'input',
      nonce: crypto.randomUUID(), expiresAt: Date.now() + 15000 };
    const decision = await relay.transport.request(
      { kind: 'consent', id: fid(), challenge });
    assert.equal(decision.decision, 'allow');
    const key = crypto.createPublicKey({
      key: Buffer.from(pins[device], 'base64url'), format: 'der',
      type: 'spki' });
    const bytes = Buffer.from('qfr.host-control-consent/1\n' + canon(
      [challenge.account, challenge.device, challenge.session,
       challenge.revision, challenge.hostKey, challenge.scope,
       challenge.nonce, challenge.expiresAt, 'allow']), 'utf8');
    assert.ok(crypto.verify('sha256', bytes,
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(decision.signature, 'base64url')));
    ok('consent allow signed by Wine agent via launcher chain, ' +
       'verified against presented pin');

    const binding = { account: challenge.account,
      device: challenge.device, session: challenge.session,
      revision: challenge.revision };
    const receipt = await relay.transport.request(
      { kind: 'inject', id: fid(), action: 'tap',
        payload: { x: 0.5, y: 0.5 }, binding });
    assert.equal(receipt.applied, true, JSON.stringify(receipt));
    ok('inject tap applied by Wine agent through relay+forwarder');

    const refused = await relay.transport.request(
      { kind: 'inject', id: fid(), action: 'paste',
        payload: { text: 'nope' }, binding });
    assert.equal(refused.applied, false);
    assert.equal(refused.code, 'HOST_NO_LIVE_GRANT');
    ok('unconsented clipboard scope refused HOST_NO_LIVE_GRANT');

    const localPort = launcher.status().localTcpPort;
    await launcher.stop();
    await sleep(1000);
    const stillOpen = await new Promise(resolve => {
      const s = net.createConnection(localPort, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => resolve(false));
    });
    assert.equal(stillOpen, false);
    ok('launcher stop took the agent down (loopback port closed)');
  } finally {
    await launcher.stop().catch(() => {});
    await relay.stop();
  }
  console.log(`WINE-LAUNCHER-E2E ${pass}/${pass}`);
})().catch(err => {
  console.error('E2E FAIL', err);
  process.exit(1);
});
