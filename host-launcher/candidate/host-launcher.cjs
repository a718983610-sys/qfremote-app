'use strict';
// Host launcher assembly (round13): one startup chain on the user's
// machine -- spawn the round11 host agent, wait for its enrollment
// bundle, present the pin bundle through the authenticated LEA leg
// (round12 pin-transport-auth), then start the round12 frame
// forwarder -- so installing the package and logging in is all a
// user does; consent/inject frames then flow relay -> forwarder ->
// agent with no manual step. Supervises the agent (restart with
// backoff; a restarted agent has no live grants, so injects fail
// closed until the user consents again -- never silently applied).
//
// Env-gated exactly like the round10 touch launcher: nothing
// provisioned -> null (today's behaviour byte for byte; an autostart
// entry on an unprovisioned machine exits 0 quietly); partial or
// invalid provisioning -> throw, so a misdeployment fails loudly
// instead of half-assembling. Required, all together:
//   QFR_HOST_AGENT_EXE        absolute path of qfr-host-agent.exe
//   QFR_HOST_LEA_DEVICE_ID    this machine's LEA device id
//   QFR_HOST_STATE_DIR        absolute state dir (key blob, bundles,
//                             presentation record, agent log)
//   QFR_HOST_RELAY_TCP        host:port of the candidate relay
//                             binding -- OR inject deps.channelFactory
//                             (the production LEA/bridge session leg;
//                             real LEA binding is still residual)
// Optional:
//   QFR_HOST_LOCAL_TCP_PORT   agent/forwarder loopback port
//                             (unset/0 = probe a free port each start)
//   QFR_HOST_REMEMBER_MINUTES passed to the agent only when set
//                             (round11 default off, enabling is a
//                             pending ruling -- launcher never sets it)
//   QFR_HOST_LEA_KEY_FILE + QFR_HOST_PRESENT_MODULE
//                             pin presentation leg: LEA credential
//                             PKCS8 PEM (P-256) + a module exporting
//                             present({bundle, transport}) that sends
//                             the bundle over the authenticated LEA
//                             session. Both or neither; or inject
//                             deps.leaSignFn + deps.presentPin.
//                             Without a presentation leg the chain
//                             still assembles but enrollment stays
//                             'unpresented' and consent fails closed
//                             server-side (no pin) -- status says so.
//   QFR_HOST_AGENT_WRAPPER    command prefix before the exe (test
//                             seam, e.g. "xvfb-run -a wine"; unset on
//                             Windows)
//   QFR_HOST_AGENT_PATH_PREFIX prefix for paths handed to the agent
//                             (test seam, e.g. "Z:" under Wine)
//   QFR_HOST_AGENT_START_TIMEOUT_MS  enrollment wait cap (default 60s)
//
// Local leg is loopback TCP: the round12 forwarder speaks Unix
// socket / TCP to the agent, not named pipes, so pipe assembly waits
// for forwarder pipe support (residual). Loopback TCP is safe to
// expose locally because the agent's grant gate (round11) refuses
// every inject the user did not just allow in the popup.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createPrivateKey, sign } = require('node:crypto');
const { createHostFrameForwarder } =
  require('./host-frame-forwarder.cjs');
const { createTcpRelayChannel } = require('./relay-wire.cjs');
const { buildTransport } = require('./pin-transport-auth.cjs');

const REQUIRED_KEYS = ['QFR_HOST_AGENT_EXE', 'QFR_HOST_LEA_DEVICE_ID',
  'QFR_HOST_STATE_DIR'];
const OPTIONAL_KEYS = ['QFR_HOST_RELAY_TCP', 'QFR_HOST_LOCAL_TCP_PORT',
  'QFR_HOST_REMEMBER_MINUTES', 'QFR_HOST_LEA_KEY_FILE',
  'QFR_HOST_PRESENT_MODULE', 'QFR_HOST_AGENT_WRAPPER',
  'QFR_HOST_AGENT_PATH_PREFIX', 'QFR_HOST_AGENT_START_TIMEOUT_MS'];
const ENV_KEYS = [...REQUIRED_KEYS, ...OPTIONAL_KEYS];
const deviceOk = id => typeof id === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id);
const isAbs = p => typeof p === 'string' &&
  (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Strict KEY=VALUE env file (autostart must not depend on the user's
// shell env). Blank lines and # comments allowed; anything else
// malformed throws. Values are literal (no quoting/expansion).
function parseEnvFile(text) {
  const out = {};
  for (const [i, raw] of String(text).split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) throw new Error('env file line ' + (i + 1) + ' malformed');
    out[m[1]] = m[2].trim();
  }
  return out;
}

function resolveHostLauncherConfig(env = {}, deps = {}) {
  const present = ENV_KEYS.filter(k => env[k]);
  if (!present.length && !deps.channelFactory) return null;
  const missing = REQUIRED_KEYS.filter(k => !env[k]);
  if (missing.length) {
    throw new Error(REQUIRED_KEYS.join(', ') +
      ' must be set together (missing ' + missing.join(', ') + ')');
  }
  if (!env.QFR_HOST_RELAY_TCP && !deps.channelFactory) {
    throw new Error('QFR_HOST_RELAY_TCP or an injected ' +
      'channelFactory (LEA/bridge session) is required');
  }
  const [agentExe, leaDeviceId, stateDir] =
    REQUIRED_KEYS.map(k => env[k]);
  if (!isAbs(agentExe)) {
    throw new Error('QFR_HOST_AGENT_EXE must be absolute');
  }
  if (!deviceOk(leaDeviceId)) {
    throw new Error('QFR_HOST_LEA_DEVICE_ID is not a device id');
  }
  if (!isAbs(stateDir)) {
    throw new Error('QFR_HOST_STATE_DIR must be absolute');
  }
  let relayTcp = null;
  if (env.QFR_HOST_RELAY_TCP) {
    const m = /^(.+):(\d{1,5})$/.exec(env.QFR_HOST_RELAY_TCP);
    if (!m || +m[2] < 1 || +m[2] > 65535) {
      throw new Error('QFR_HOST_RELAY_TCP must be host:port');
    }
    relayTcp = { host: m[1], port: +m[2] };
  }
  const intOpt = (key, { min, max }) => {
    if (!env[key]) return null;
    if (!/^\d+$/.test(env[key])) throw new Error(key + ' must be int');
    const v = +env[key];
    if (v < min || v > max) throw new Error(key + ' out of range');
    return v;
  };
  const localTcpPort = intOpt('QFR_HOST_LOCAL_TCP_PORT',
    { min: 0, max: 65535 }) || 0;
  const rememberMinutes = intOpt('QFR_HOST_REMEMBER_MINUTES',
    { min: 0, max: 10080 });
  const startTimeoutMs = intOpt('QFR_HOST_AGENT_START_TIMEOUT_MS',
    { min: 1000, max: 600000 }) || 60000;
  const leaKeyFile = env.QFR_HOST_LEA_KEY_FILE || null;
  const presentModule = env.QFR_HOST_PRESENT_MODULE || null;
  if (!!leaKeyFile !== !!presentModule) {
    throw new Error('QFR_HOST_LEA_KEY_FILE and ' +
      'QFR_HOST_PRESENT_MODULE must be set together');
  }
  if (leaKeyFile && !isAbs(leaKeyFile)) {
    throw new Error('QFR_HOST_LEA_KEY_FILE must be absolute');
  }
  if (presentModule && !isAbs(presentModule)) {
    throw new Error('QFR_HOST_PRESENT_MODULE must be absolute');
  }
  if (!!deps.leaSignFn !== !!deps.presentPin) {
    throw new Error('leaSignFn and presentPin must be injected ' +
      'together');
  }
  return Object.freeze({
    agentExe, leaDeviceId, stateDir, relayTcp, localTcpPort,
    rememberMinutes, startTimeoutMs, leaKeyFile, presentModule,
    wrapper: env.QFR_HOST_AGENT_WRAPPER
      ? env.QFR_HOST_AGENT_WRAPPER.split(/\s+/).filter(Boolean) : [],
    pathPrefix: env.QFR_HOST_AGENT_PATH_PREFIX || '',
    presentationConfigured: !!(leaKeyFile || deps.leaSignFn),
  });
}

function tcpChannelFactory({ host, port }) {
  return () => new Promise((resolve, reject) => {
    const socket = net.createConnection(port, host);
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(createTcpRelayChannel(socket));
    });
  });
}

function probeFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function createHostLauncher(deps = {}) {
  const env = deps.env || {};
  const config = resolveHostLauncherConfig(env, deps);
  if (!config) return null;
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const channelFactory = deps.channelFactory ||
    tcpChannelFactory(config.relayTcp);

  let leaSignFn = deps.leaSignFn || null;
  let presentPin = deps.presentPin || null;
  if (!leaSignFn && config.leaKeyFile) {
    const stat = fs.statSync(config.leaKeyFile);
    if (!stat.isFile() ||
        (process.platform !== 'win32' && (stat.mode & 0o022) !== 0)) {
      throw new Error('LEA key file must be a regular ' +
        'non-group/world-writable file');
    }
    const key = createPrivateKey(
      fs.readFileSync(config.leaKeyFile, 'utf8'));
    if (key.asymmetricKeyType !== 'ec' ||
        key.export({ format: 'jwk' }).crv !== 'P-256') {
      throw new Error('LEA credential key must be P-256');
    }
    leaSignFn = bytes => sign('sha256', bytes,
      { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const mod = require(config.presentModule);
    if (!mod || typeof mod.present !== 'function') {
      throw new Error('present module must export present()');
    }
    presentPin = ({ bundle, transport }) =>
      mod.present({ bundle, transport });
  }

  const keyFile = path.join(config.stateDir, 'host-key.dpapi');
  const enrollFile = path.join(config.stateDir, 'enroll.json');
  const rotateFile = path.join(config.stateDir, 'rotate.json');
  const presentedFile = path.join(config.stateDir, 'pin-presented.json');
  const agentLogFile = path.join(config.stateDir, 'agent.log');
  const agentPath = p => config.pathPrefix + p;

  let state = 'created';   // created|starting|running|stopping|stopped
  let child = null;
  let forwarder = null;
  let hostKey = null;
  let localTcpPort = config.localTcpPort;
  let agentRestarts = 0;
  let backoffMs = 1000;
  let restartTimer = null;
  let enrollment = config.presentationConfigured
    ? 'pending' : 'unpresented';
  let lastError = null;
  let agentLogStream = null;

  const readJson = file => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return null; }
  };
  function presentedRecord() { return readJson(presentedFile); }
  function writePresented(record) {
    const tmp = presentedFile + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n',
      { mode: 0o600 });
    fs.renameSync(tmp, presentedFile);
  }

  // Present a bundle unless the same host key was already presented
  // (the agent rewrites enroll.json with a fresh proof every start,
  // and pin-admin refuses overwrite registration -- dedupe by key).
  async function presentBundle(bundle) {
    const bundleKey = bundle.schema === 'qfr.host-pin-rotate/1'
      ? bundle.newHostKey : bundle.hostKey;
    if (!leaSignFn) { enrollment = 'unpresented'; return false; }
    const done = presentedRecord();
    if (done && done.hostKey === bundleKey) {
      enrollment = 'presented';
      return false;
    }
    try {
      const transport = buildTransport({
        leaDeviceId: config.leaDeviceId, bundle, signFn: leaSignFn,
      });
      await presentPin({ bundle, transport });
      writePresented({ hostKey: bundleKey, schema: bundle.schema,
        presentedAt: Date.now() });
      enrollment = 'presented';
      log({ ev: 'host-pin-presented', hostKey: bundleKey,
        schema: bundle.schema });
      return true;
    } catch (err) {
      enrollment = 'present-failed';
      lastError = String(err && err.message || err);
      log({ ev: 'host-pin-present-failed', error: lastError });
      return false;
    }
  }

  function spawnAgent() {
    const args = ['--key-file', agentPath(keyFile),
      '--lea-device', config.leaDeviceId,
      '--enroll-out', agentPath(enrollFile),
      '--listen-tcp', String(localTcpPort)];
    if (config.rememberMinutes !== null) {
      args.push('--remember-minutes', String(config.rememberMinutes));
    }
    const [cmd, ...prefix] = [...config.wrapper, config.agentExe];
    const proc = spawn(cmd, [...prefix, ...args], {
      env: { ...process.env, ...(deps.agentEnv || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Wrapper (Wine) spawns a tree; own process group so stop()
      // can take the whole tree down. Direct exe on Windows: normal.
      detached: config.wrapper.length > 0 &&
        process.platform !== 'win32',
      windowsHide: true,
    });
    agentLogStream = fs.createWriteStream(agentLogFile,
      { flags: 'a', mode: 0o600 });
    proc.stdout.pipe(agentLogStream, { end: false });
    proc.stderr.pipe(agentLogStream, { end: false });
    proc.on('exit', (code, signal) => {
      if (child !== proc) return;
      child = null;
      log({ ev: 'host-agent-exit', code, signal });
      if (state === 'running') scheduleRestart();
    });
    child = proc;
    return proc;
  }

  async function waitEnrollment(proc) {
    const deadline = Date.now() + config.startTimeoutMs;
    for (;;) {
      const bundle = readJson(enrollFile);
      if (bundle && bundle.schema === 'qfr.host-pin-enroll/1' &&
          bundle.leaDeviceId === config.leaDeviceId &&
          /^[0-9a-f]{64}$/.test(bundle.hostKey || '')) {
        return bundle;
      }
      if (proc.exitCode !== null) {
        throw new Error('host agent exited during start (code ' +
          proc.exitCode + '), see agent.log');
      }
      if (Date.now() > deadline) {
        throw new Error('host agent enrollment bundle timeout');
      }
      await sleep(100);
    }
  }

  // Probe-connect the agent listener (it serves one client at a
  // time; an immediate close just returns it to accept()).
  async function waitAgentListening(proc) {
    const deadline = Date.now() + config.startTimeoutMs;
    for (;;) {
      const ok = await new Promise(resolve => {
        const s = net.createConnection(localTcpPort, '127.0.0.1');
        s.once('connect', () => { s.destroy(); resolve(true); });
        s.once('error', () => resolve(false));
      });
      if (ok) return;
      if (proc.exitCode !== null) {
        throw new Error('host agent exited before listening');
      }
      if (Date.now() > deadline) {
        throw new Error('host agent listen timeout');
      }
      await sleep(100);
    }
  }

  function startForwarder() {
    if (forwarder) forwarder.stop();
    forwarder = createHostFrameForwarder({
      leaDeviceId: config.leaDeviceId, hostKey,
      localTcpPort, channelFactory,
      reconnectMinMs: deps.reconnectMinMs || 1000,
      reconnectMaxMs: deps.reconnectMaxMs || 30000,
      log,
    });
    if (!forwarder) throw new Error('forwarder refused assembly');
    forwarder.start();
  }

  async function launchAgent() {
    if (!localTcpPort) localTcpPort = await probeFreePort();
    // The agent rewrites the enrollment bundle on every start;
    // delete the stale one first so waitEnrollment can never
    // accept a previous key's bundle (e.g. right after rotation).
    fs.rmSync(enrollFile, { force: true });
    const proc = spawnAgent();
    const bundle = await waitEnrollment(proc);
    await waitAgentListening(proc);
    const keyChanged = hostKey !== null && hostKey !== bundle.hostKey;
    hostKey = bundle.hostKey;
    backoffMs = 1000;
    await presentBundle(bundle);
    if (!forwarder || keyChanged) startForwarder();
    log({ ev: 'host-launcher-running', hostKey, localTcpPort,
      enrollment });
  }

  function scheduleRestart() {
    if (restartTimer || state !== 'running') return;
    const delay = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 30000);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (state !== 'running') return;
      agentRestarts++;
      launchAgent().catch(err => {
        lastError = String(err && err.message || err);
        log({ ev: 'host-agent-restart-failed', error: lastError });
        scheduleRestart();
      });
    }, delay);
    restartTimer.unref?.();
  }

  function killChild() {
    if (!child) return Promise.resolve();
    const proc = child;
    child = null;
    return new Promise(resolve => {
      const done = () => resolve();
      proc.once('exit', done);
      try {
        if (config.wrapper.length && process.platform !== 'win32') {
          process.kill(-proc.pid, 'SIGTERM');
        } else proc.kill();
      } catch { /* already gone */ }
      setTimeout(() => {
        try {
          if (config.wrapper.length && process.platform !== 'win32') {
            process.kill(-proc.pid, 'SIGKILL');
          } else proc.kill('SIGKILL');
        } catch { /* gone */ }
        setTimeout(done, 200).unref?.();
      }, 3000).unref?.();
    });
  }

  return Object.freeze({
    config,
    async start() {
      if (state !== 'created' && state !== 'stopped') {
        throw new Error('host launcher already ' + state);
      }
      state = 'starting';
      fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
      if (!fs.existsSync(config.agentExe) && !config.wrapper.length) {
        state = 'stopped';
        throw new Error('host agent exe not found: ' + config.agentExe);
      }
      try {
        await launchAgent();
      } catch (err) {
        state = 'stopped';
        await killChild();
        throw err;
      }
      state = 'running';
      return this.status();
    },
    async stop() {
      state = 'stopping';
      if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
      if (forwarder) { forwarder.stop(); forwarder = null; }
      await killChild();
      if (agentLogStream) { agentLogStream.end(); agentLogStream = null; }
      state = 'stopped';
    },
    // Cut-over rotation (round11): stop, agent --rotate-key mints a
    // new key + dual-proof bundle, present it, restart the chain.
    // Consent fails closed between mint and server pin swap.
    async rotateKey() {
      const wasRunning = state === 'running';
      if (wasRunning) await this.stop();
      fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
      fs.rmSync(rotateFile, { force: true });
      fs.rmSync(enrollFile, { force: true });
      const args = ['--key-file', agentPath(keyFile),
        '--lea-device', config.leaDeviceId,
        '--enroll-out', agentPath(rotateFile), '--rotate-key'];
      const [cmd, ...prefix] = [...config.wrapper, config.agentExe];
      const code = await new Promise((resolve, reject) => {
        const proc = spawn(cmd, [...prefix, ...args], {
          env: { ...process.env, ...(deps.agentEnv || {}) },
          stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        });
        let err = '';
        proc.stderr.on('data', d => { err += d; });
        proc.on('error', reject);
        proc.on('exit', c => c === 0 ? resolve(c)
          : reject(new Error('agent rotate failed code ' + c +
              ' ' + err.trim())));
      });
      void code;
      const bundle = readJson(rotateFile);
      if (!bundle || bundle.schema !== 'qfr.host-pin-rotate/1') {
        throw new Error('rotation bundle missing after rotate');
      }
      hostKey = null;  // force forwarder rebuild on next start
      const presented = await presentBundle(bundle);
      if (wasRunning) await this.start();
      return Object.freeze({ newHostKey: bundle.newHostKey, presented,
        enrollment });
    },
    async retryPresent() {
      const bundle = readJson(enrollFile);
      if (!bundle) throw new Error('no enrollment bundle yet');
      return presentBundle(bundle);
    },
    status() {
      return Object.freeze({
        state, leaDeviceId: config.leaDeviceId, hostKey,
        localTcpPort: localTcpPort || null,
        agentPid: child ? child.pid : null,
        agentRestarts, enrollment, lastError,
        forwarderConnected: forwarder ? forwarder.connected() : false,
        forwarderStats: forwarder ? forwarder.stats() : null,
      });
    },
  });
}

async function main(argv) {
  const [command, ...rest] = argv;
  let envFile = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--env-file') envFile = rest[++i];
    else throw new Error('unknown arg ' + rest[i]);
  }
  const fileEnv = envFile
    ? parseEnvFile(fs.readFileSync(envFile, 'utf8')) : {};
  const env = { ...fileEnv, ...process.env };
  const launcher = createHostLauncher({ env,
    log: e => console.log(JSON.stringify(e)) });
  if (!launcher) {
    // Unprovisioned: today's behaviour, autostart entry is harmless.
    console.log('host launcher not provisioned; nothing to do');
    return 0;
  }
  if (command === 'check') {
    console.log(JSON.stringify({
      leaDeviceId: launcher.config.leaDeviceId,
      stateDir: launcher.config.stateDir,
      relayTcp: launcher.config.relayTcp,
      localTcpPort: launcher.config.localTcpPort || 'probe',
      presentationConfigured:
        launcher.config.presentationConfigured,
    }, null, 2));
    return 0;
  }
  if (command === 'rotate') {
    console.log(JSON.stringify(await launcher.rotateKey()));
    return 0;
  }
  if (command !== 'start') {
    throw new Error('usage: host-launcher.cjs start|rotate|check ' +
      '[--env-file <path>]');
  }
  await launcher.start();
  console.log(JSON.stringify(launcher.status()));
  await new Promise(resolve => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await launcher.stop();
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => { process.exitCode = code; },
    err => { console.error(String(err && err.message || err));
      process.exitCode = 2; });
}

module.exports = { createHostLauncher, resolveHostLauncherConfig,
  parseEnvFile, ENV_KEYS, REQUIRED_KEYS };
