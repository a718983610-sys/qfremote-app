'use strict';
// Stage the same-package host distribution (round13): one flat
// install directory carrying the host agent exe, the launcher, the
// forwarder/relay/pin modules it requires, and the autostart
// scripts -- so the Windows client installer drops one directory
// and registers one logon task, nothing else to wire by hand.
// Writes install-manifest.json with per-file sha256; verify with
// verify-package.cjs before shipping.
//
//   node stage-package.cjs --out <dir> [--agent-exe <path>]
//                          [--allow-test-agent]
//
// The production agent exe is the default (round11 build, no test
// hooks). Staging the test-hooks exe requires the explicit flag and
// is recorded in the manifest; verify-package refuses a package
// whose manifest claims production but whose exe carries hooks.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const here = __dirname;
// round14: launcher merged under tree/host-launcher/candidate (deeper
// than round13); walk up to the night root holding round11/round12.
const night = (() => { let d = here; for (let i = 0; i < 8; i++) { if (require('node:fs').existsSync(path.join(d, 'round11', '03-windows-host'))) return d; d = path.dirname(d); } return path.join(here, '..', '..', '..'); })();
const round11 = path.join(night, 'round11', '03-windows-host');
const round12 = path.join(night, 'round12', '02-host-frame-forward');

// [source, installed name, role]
const FILES = [
  [path.join(here, 'host-launcher.cjs'), 'host-launcher.cjs',
    'host startup chain + supervision + pin presentation'],
  [path.join(here, 'host-relay-launcher.cjs'),
    'host-relay-launcher.cjs',
    'server-side relay + pin gate assembly'],
  [path.join(here, 'verify-package.cjs'), 'verify-package.cjs',
    'installed-package verifier'],
  [path.join(round12, 'candidate', 'host-frame-forwarder.cjs'),
    'host-frame-forwarder.cjs', 'round12 host-side forwarder'],
  [path.join(round12, 'candidate', 'host-frame-relay.cjs'),
    'host-frame-relay.cjs', 'round12 server-side relay'],
  [path.join(round12, 'candidate', 'relay-wire.cjs'),
    'relay-wire.cjs', 'round12 channel codec'],
  [path.join(round12, 'candidate', 'pin-transport-auth.cjs'),
    'pin-transport-auth.cjs', 'round12 pin transport auth'],
  [path.join(round11, 'candidate', 'pin-admin', 'pin-admin.cjs'),
    'pin-admin.cjs', 'round11 pin register/rotate/revoke'],
  [path.join(here, 'packaging', 'autostart',
    'qfr-host-launcher-task.xml'),
    'autostart/qfr-host-launcher-task.xml',
    'Task Scheduler logon task definition'],
  [path.join(here, 'packaging', 'autostart', 'install-autostart.ps1'),
    'autostart/install-autostart.ps1', 'register autostart task'],
  [path.join(here, 'packaging', 'autostart',
    'uninstall-autostart.ps1'),
    'autostart/uninstall-autostart.ps1', 'remove autostart task'],
  [path.join(here, 'packaging', 'host-launcher.env.example'),
    'host-launcher.env.example', 'provisioning env template'],
];
const TEST_HOOKS = ['QFR_HOST_AUTO_DECISION', 'QFR_HOST_AUTO_BATCH',
  'QFR_HOST_AUTO_EDITABLE', 'QFR_HOST_KEY_PLAINTEXT_TEST'];

function sha256(file) {
  return crypto.createHash('sha256')
    .update(fs.readFileSync(file)).digest('hex');
}
function exeHasTestHooks(file) {
  const buf = fs.readFileSync(file);
  return TEST_HOOKS.some(h => buf.includes(Buffer.from(h)));
}

function stagePackage({ out, agentExe, allowTestAgent = false }) {
  if (!out) throw new Error('--out is required');
  const exe = agentExe || path.join(round11, 'raw', 'build',
    'qfr-host-agent.exe');
  if (!fs.existsSync(exe)) throw new Error('agent exe not found: ' + exe);
  const hooks = exeHasTestHooks(exe);
  if (hooks && !allowTestAgent) {
    throw new Error('agent exe carries test hooks; refusing to ' +
      'stage as production (pass --allow-test-agent for test only)');
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const entries = [];
  const put = (src, name, role) => {
    const dest = path.join(out, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    entries.push({ name, role, bytes: fs.statSync(dest).size,
      sha256: sha256(dest) });
  };
  put(exe, 'qfr-host-agent.exe',
    'round11 Windows host agent (consent popup/sign/inject)');
  for (const [src, name, role] of FILES) {
    if (!fs.existsSync(src)) throw new Error('missing source: ' + src);
    put(src, name, role);
  }
  const manifest = {
    schema: 'qfr.host-package/1',
    package: 'qfremote-host',
    agentBuild: hooks ? 'test-hooks' : 'production',
    entrypoints: {
      launcher: 'node host-launcher.cjs start --env-file <env file>',
      rotate: 'node host-launcher.cjs rotate --env-file <env file>',
      check: 'node host-launcher.cjs check --env-file <env file>',
      verify: 'node verify-package.cjs --dir .',
    },
    runtime: 'Node.js >= 18 (bundled node.exe by the client ' +
      'installer; not staged here)',
    stateDir: '%LOCALAPPDATA%\\QFRemote\\host (QFR_HOST_STATE_DIR): ' +
      'host-key.dpapi, enroll.json, rotate.json, ' +
      'pin-presented.json, agent.log',
    autostart: 'Task Scheduler task QFRemoteHostLauncher, logon ' +
      'trigger, current user, restart on failure x3; see ' +
      'autostart/install-autostart.ps1',
    files: entries.sort((a, b) => a.name.localeCompare(b.name)),
  };
  fs.writeFileSync(path.join(out, 'install-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') opts.out = argv[++i];
    else if (argv[i] === '--agent-exe') opts.agentExe = argv[++i];
    else if (argv[i] === '--allow-test-agent') {
      opts.allowTestAgent = true;
    } else throw new Error('unknown arg ' + argv[i]);
  }
  try {
    const m = stagePackage(opts);
    console.log('staged ' + m.files.length + ' files, agentBuild=' +
      m.agentBuild + ' -> ' + opts.out);
  } catch (err) {
    console.error(String(err && err.message || err));
    process.exitCode = 2;
  }
}

module.exports = { stagePackage, exeHasTestHooks, TEST_HOOKS };
