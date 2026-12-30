'use strict';
// Launcher chain unit tests (round13): staged package layout,
// fake agent (real P-256 proofs/signatures, no popup), in-process
// relay assembly + pin gate. Wine e2e covers the real exe.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const staged = path.join(root, 'raw', 'staged');
const { stagePackage } = require('../candidate/stage-package.cjs');
const manifest = stagePackage({ out: staged });
const { createHostLauncher, resolveHostLauncherConfig, parseEnvFile } =
  require(path.join(staged, 'host-launcher.cjs'));
const { createHostRelayAssembly, createPinGateAssembly } =
  require(path.join(staged, 'host-relay-launcher.cjs'));
const { verifyPackage } = require(path.join(staged,
  'verify-package.cjs'));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const canon = x => Array.isArray(x)
  ? '[' + x.map(canon).join(',') + ']' : JSON.stringify(x);
let seq = 0;
const fid = () => 'frame-' + (++seq);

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
function leaCredential() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec',
    { namedCurve: 'P-256' });
  return {
    spki: publicKey.export({ format: 'der', type: 'spki' })
      .toString('base64url'),
    signFn: bytes => crypto.sign('sha256', bytes,
      { key: privateKey, dsaEncoding: 'ieee-p1363' })
      .toString('base64url'),
  };
}
function challenge(hostKey, scope, session = 'sess-1') {
  return { account: 'acct-1', device: 'dev-1', session,
    revision: '1.2.3.4', hostKey, scope,
    nonce: crypto.randomUUID(), expiresAt: Date.now() + 15000 };
}
function verifyDecision(spki, c, decision, signature) {
  const key = crypto.createPublicKey({
    key: Buffer.from(spki, 'base64url'), format: 'der', type: 'spki' });
  const bytes = Buffer.from('qfr.host-control-consent/1\n' + canon(
    [c.account, c.device, c.session, c.revision, c.hostKey, c.scope,
     c.nonce, c.expiresAt, decision]), 'utf8');
  return crypto.verify('sha256', bytes,
    { key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'));
}
async function waitFor(fn, what, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('timeout: ' + what);
    await sleep(100);
  }
}

test('env gating: none -> null, partial -> throw, invalid -> throw',
  () => {
    assert.equal(createHostLauncher({ env: {} }), null);
    assert.equal(resolveHostLauncherConfig({}), null);
    assert.throws(() => resolveHostLauncherConfig(
      { QFR_HOST_AGENT_EXE: '/x/agent.exe' }), /must be set together/);
    const full = { QFR_HOST_AGENT_EXE: '/x/agent.exe',
      QFR_HOST_LEA_DEVICE_ID: 'lea-1', QFR_HOST_STATE_DIR: '/x/state' };
    assert.throws(() => resolveHostLauncherConfig(full),
      /RELAY_TCP or an injected channelFactory/);
    assert.ok(resolveHostLauncherConfig(
      { ...full, QFR_HOST_RELAY_TCP: '127.0.0.1:19001' }));
    assert.ok(resolveHostLauncherConfig(full,
      { channelFactory: () => {} }));
    assert.throws(() => resolveHostLauncherConfig(
      { ...full, QFR_HOST_RELAY_TCP: 'nope' }), /host:port/);
    assert.throws(() => resolveHostLauncherConfig(
      { ...full, QFR_HOST_RELAY_TCP: '127.0.0.1:1',
        QFR_HOST_LEA_KEY_FILE: '/x/lea.pem' }), /must be set together/);
    assert.throws(() => resolveHostLauncherConfig(
      { ...full, QFR_HOST_RELAY_TCP: '127.0.0.1:1',
        QFR_HOST_AGENT_EXE: 'relative.exe' }), /must be absolute/);
    assert.throws(() => resolveHostLauncherConfig(
      { ...full, QFR_HOST_RELAY_TCP: '127.0.0.1:1',
        QFR_HOST_LEA_DEVICE_ID: 'bad id!' }), /not a device id/);
    // remember-minutes never defaulted by the launcher
    assert.equal(resolveHostLauncherConfig(
      { ...full, QFR_HOST_RELAY_TCP: '127.0.0.1:1' })
      .rememberMinutes, null);
  });

test('env file parse strict; relay/gate gating', () => {
    assert.deepEqual(parseEnvFile('# c\nA=1\n\nB = x:y \n'),
      { A: '1', B: 'x:y' });
    assert.throws(() => parseEnvFile('not a line'), /malformed/);
    assert.equal(createHostRelayAssembly({ env: {} }), null);
    assert.throws(() => createHostRelayAssembly(
      { env: { QFR_HOST_RELAY_TCP_PORT: '19001' } }),
      /must be set together/);
    assert.equal(createPinGateAssembly({ env: {} }), null);
    assert.throws(() => createPinGateAssembly(
      { env: { QFR_TOUCH_HOST_PINS_FILE: '/x/pins.json' } }),
      /LEDGER_FILE or an injected/);
  });

test('staged package verifies; tamper and test exe refused', () => {
    assert.equal(manifest.agentBuild, 'production');
    const ok = verifyPackage(staged);
    assert.equal(ok.ok, true, JSON.stringify(ok.problems));
    const victim = path.join(staged, 'relay-wire.cjs');
    const orig = fs.readFileSync(victim);
    fs.appendFileSync(victim, '// tamper\n');
    try {
      const bad = verifyPackage(staged);
      assert.equal(bad.ok, false);
      assert.ok(bad.problems.some(p => p.includes('relay-wire')));
    } finally { fs.writeFileSync(victim, orig); }
    assert.equal(verifyPackage(staged).ok, true);
    const testExe = path.join(root, '..', '..', '..', '..', 'round11', // round14 merged-tree depth
      '03-windows-host', 'raw', 'build', 'qfr-host-agent-test.exe');
    assert.throws(() => stagePackage({
      out: path.join(root, 'raw', 'staged-refused'),
      agentExe: testExe }), /test hooks/);
  });

test('CLI: unprovisioned exits 0, check reports provisioning',
  () => {
    const cli = path.join(staged, 'host-launcher.cjs');
    const bare = spawnSync(process.execPath, [cli, 'start'],
      { env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.equal(bare.status, 0, bare.stderr);
    assert.match(bare.stdout, /not provisioned/);
    const envFile = path.join(root, 'raw', 'cli-check.env');
    fs.writeFileSync(envFile, [
      'QFR_HOST_AGENT_EXE=/opt/qfr/qfr-host-agent.exe',
      'QFR_HOST_LEA_DEVICE_ID=lea-cli-1',
      'QFR_HOST_STATE_DIR=/opt/qfr/state',
      'QFR_HOST_RELAY_TCP=127.0.0.1:19001', ''].join('\n'));
    const check = spawnSync(process.execPath,
      [cli, 'check', '--env-file', envFile],
      { env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    assert.equal(JSON.parse(check.stdout).leaDeviceId, 'lea-cli-1');
    const partial = spawnSync(process.execPath, [cli, 'start'],
      { env: { PATH: process.env.PATH,
          QFR_HOST_AGENT_EXE: '/opt/qfr/qfr-host-agent.exe' },
        encoding: 'utf8' });
    assert.equal(partial.status, 2);
    assert.match(partial.stderr, /must be set together/);
  });

async function fixture(t, { present = true } = {}) {
  const work = path.join(root, 'raw', 'unit-' + fid());
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const fakeExe = path.join(work, 'fake-agent.cjs');
  fs.copyFileSync(path.join(__dirname, 'fake-agent.cjs'), fakeExe);
  fs.chmodSync(fakeExe, 0o755);
  const device = 'lea-unit-1';
  const pinsFile = path.join(work, 'pins.json');
  const cred = leaCredential();
  const ledgerFile = path.join(work, 'ledger.json');
  fs.writeFileSync(ledgerFile,
    JSON.stringify({ [device]: cred.spki }) + '\n', { mode: 0o600 });
  const relayPort = await freePort();
  const relay = createHostRelayAssembly({ env: {
    QFR_HOST_RELAY_TCP_PORT: String(relayPort),
    QFR_HOST_RELAY_LEA_DEVICE_ID: device,
    QFR_TOUCH_HOST_PINS_FILE: pinsFile } });
  await relay.start();
  const gate = createPinGateAssembly({ env: {
    QFR_TOUCH_HOST_PINS_FILE: pinsFile,
    QFR_HOST_LEA_LEDGER_FILE: ledgerFile } });
  let presentCount = 0;
  const launcherEnv = {
    QFR_HOST_AGENT_EXE: fakeExe,
    QFR_HOST_LEA_DEVICE_ID: device,
    QFR_HOST_STATE_DIR: path.join(work, 'state'),
    QFR_HOST_RELAY_TCP: '127.0.0.1:' + relayPort,
  };
  const makeLauncher = () => createHostLauncher({
    env: launcherEnv, reconnectMinMs: 200, reconnectMaxMs: 1000,
    ...(present ? {
      leaSignFn: cred.signFn,
      presentPin: async ({ bundle, transport }) => {
        presentCount++;
        return gate.present({ sessionDeviceId: device, bundle,
          transport });
      },
    } : {}),
  });
  t.after(async () => { await relay.stop(); });
  return { work, device, pinsFile, relay, gate, makeLauncher,
    presentCount: () => presentCount };
}

test('full chain: agent -> present -> relay consent/inject',
  { timeout: 60000 }, async t => {
    const f = await fixture(t);
    const launcher = f.makeLauncher();
    t.after(() => launcher.stop());
    const status = await launcher.start();
    assert.equal(status.state, 'running');
    assert.equal(status.enrollment, 'presented');
    assert.equal(f.presentCount(), 1);
    const pins = JSON.parse(fs.readFileSync(f.pinsFile, 'utf8'));
    assert.ok(pins[f.device], 'pin registered by presentation');
    assert.equal(f.relay.pinnedHostKey(), status.hostKey);
    await waitFor(() => launcher.status().forwarderConnected,
      'forwarder connected');
    await waitFor(() => f.relay.status().connected, 'relay connected');

    const c = challenge(status.hostKey, 'input');
    const decision = await f.relay.transport.request(
      { kind: 'consent', id: fid(), challenge: c });
    assert.equal(decision.decision, 'allow');
    assert.ok(verifyDecision(pins[f.device], c, 'allow',
      decision.signature), 'consent signature verifies vs pin');

    const binding = { account: c.account, device: c.device,
      session: c.session, revision: c.revision };
    const receipt = await f.relay.transport.request(
      { kind: 'inject', id: fid(), action: 'tap',
        payload: { x: 0.5, y: 0.5 }, binding });
    assert.equal(receipt.applied, true);

    // Clipboard scope was never consented: refused, not forwarded.
    const refused = await f.relay.transport.request(
      { kind: 'inject', id: fid(), action: 'paste',
        payload: { text: 'x' }, binding });
    assert.equal(refused.applied, false);
    assert.equal(refused.code, 'HOST_NO_LIVE_GRANT');

    // Restart: same key, presentation deduped (register would
    // refuse overwrite; launcher must not even try).
    await launcher.stop();
    const again = f.makeLauncher();
    t.after(() => again.stop());
    const status2 = await again.start();
    assert.equal(status2.hostKey, status.hostKey);
    assert.equal(status2.enrollment, 'presented');
    assert.equal(f.presentCount(), 1, 'no re-presentation');

    // Supervision: kill the agent, launcher restarts it, consent
    // works again on a fresh session.
    const pid = again.status().agentPid;
    process.kill(pid, 'SIGKILL');
    await waitFor(() => again.status().agentRestarts >= 1 &&
      again.status().agentPid && again.status().agentPid !== pid,
      'agent restarted');
    await waitFor(() => again.status().forwarderConnected,
      'forwarder still connected');
    const c2 = challenge(status.hostKey, 'input', 'sess-2');
    const d2 = await waitFor(async () => {
      try {
        const r = await f.relay.transport.request(
          { kind: 'consent', id: fid(), challenge: c2 });
        return r.decision === 'allow' ? r : null;
      } catch { return null; }
    }, 'consent after agent restart');
    assert.ok(verifyDecision(pins[f.device], c2, 'allow',
      d2.signature));
    await again.stop();
  });

test('rotation: cut-over, pin swap, old key refused',
  { timeout: 60000 }, async t => {
    const f = await fixture(t);
    const launcher = f.makeLauncher();
    t.after(() => launcher.stop());
    const before = await launcher.start();
    await waitFor(() => f.relay.status().connected, 'relay connected');
    const rotated = await launcher.rotateKey();
    assert.notEqual(rotated.newHostKey, before.hostKey);
    assert.equal(rotated.presented, true);
    assert.equal(launcher.status().hostKey, rotated.newHostKey);
    assert.equal(f.relay.pinnedHostKey(), rotated.newHostKey);
    await waitFor(() => f.relay.status().connected,
      'relay reconnected after rotation');
    const pins = JSON.parse(fs.readFileSync(f.pinsFile, 'utf8'));
    const c = challenge(rotated.newHostKey, 'input', 'sess-rot');
    const decision = await waitFor(async () => {
      try {
        const r = await f.relay.transport.request(
          { kind: 'consent', id: fid(), challenge: c });
        return r.decision === 'allow' ? r : null;
      } catch { return null; }
    }, 'consent with rotated key');
    assert.ok(verifyDecision(pins[f.device], c, 'allow',
      decision.signature));
    const stale = await f.relay.transport.request(
      { kind: 'consent', id: fid(),
        challenge: challenge(before.hostKey, 'input', 'sess-rot') });
    assert.equal(stale.kind, 'error');
    assert.equal(stale.code, 'HOST_KEY_MISMATCH');
    await launcher.stop();
  });

test('unpresented: chain runs, enrollment honest, relay fail-closed',
  { timeout: 60000 }, async t => {
    const f = await fixture(t, { present: false });
    const launcher = f.makeLauncher();
    t.after(() => launcher.stop());
    const status = await launcher.start();
    assert.equal(status.enrollment, 'unpresented');
    assert.equal(f.relay.pinnedHostKey(), null);
    await assert.rejects(
      f.relay.transport.request({ kind: 'consent', id: fid(),
        challenge: challenge(status.hostKey, 'input') }),
      /host pin not registered/);
    await launcher.stop();
  });
