'use strict';
// Run the production owner-sync function with in-memory settings and a fake child.
// The tests never start PowerShell, change a service, or request elevation.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const systems = require('../sys-programs');

const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const a = main.indexOf('async function syncLockOwner(');
const b = main.indexOf('\n// DS-6', a);
assert.ok(a >= 0 && b > a);
const source = main.slice(a, b);
const root = { SystemRoot: "D:\\Win'dows\\" };
const expectedPath = "D:\\Win'dows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

function fixture(outcome, canWrite = false, isolatedBuild = false) {
  const calls = [], logs = [], timers = [], uncaught = [];
  let owner = 'prior-qa-owner';
  const error = Object.assign(new Error('fixture spawn ENOENT'), { code: 'ENOENT' });
  function spawn(file, args, opts) {
    calls.push({ file, args, opts });
    if (outcome === 'throws') throw error;
    const child = new EventEmitter();
    queueMicrotask(() => {
      try { outcome === 'error' ? child.emit('error', error) : child.emit('spawn'); }
      catch (err) { uncaught.push(err); }
    });
    return child;
  }
  const apply = vm.runInNewContext(source + '\nsyncLockOwner', {
    IS_TEST: isolatedBuild,
    lockDeviceJsonPaths: () => ['fixture/device.json'],
    fs: {
      existsSync: () => true,
      readFileSync: () => JSON.stringify({ ownerUsername: owner }),
      writeFileSync(_file, raw) {
        if (!canWrite) throw new Error('fixture EACCES');
        owner = JSON.parse(raw).ownerUsername;
      },
    },
    require(name) { assert.equal(name, 'child_process'); return { spawn }; },
    sysPrograms: {
      powershellPath() { return systems.powershellPath(root); },
      safeCwd() { return systems.safeCwd(root); },
    },
    bootLog(...entry) { logs.push(entry); },
    setTimeout(cb, ms) { timers.push({ cb, ms }); },
  });
  return { apply: () => apply('new-qa-owner'), calls, logs, timers, uncaught };
}
(async () => {
  let failures = 0;
  async function check(name, fn) {
    try { await fn(); console.log('PASS ' + name); }
    catch (err) { failures++; console.error('FAIL ' + name + ': ' + err.message); }
  }
  await check('async ENOENT stays local and schedules no verification', async () => {
    const x = fixture('error');
    const r = await x.apply();
    assert.equal(r.ok, false);
    assert.equal(r.uacDispatched, false);
    assert.equal(r.reason, 'owner-uac-launch-failed');
    assert.equal(x.uncaught.length, 0);
    assert.equal(x.timers.length, 0);
    assert.deepEqual(x.logs, [['lea.lock-owner-uac-failed', 'ENOENT']]);
  });
  await check('synchronous launch error also reports not dispatched', async () => {
    const x = fixture('throws');
    const r = await x.apply();
    assert.equal(r.ok, false);
    assert.equal(r.uacDispatched, false);
    assert.equal(x.timers.length, 0);
    assert.equal(x.calls.length, 1);
  });
  await check('spawn uses the supported absolute PowerShell location for outer and inner paths', async () => {
    const x = fixture('spawn');
    const r = await x.apply();
    assert.equal(x.calls.length, 1);
    const { file, args, opts } = x.calls[0];
    assert.equal(file, expectedPath);
    assert.equal(opts.cwd, "D:\\Win'dows\\System32");
    assert.ok(args[4].includes("Start-Process -FilePath 'D:\\Win''dows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'"));
    assert.equal(r.ok, true);
    assert.equal(r.uacDispatched, true);
    assert.equal(r.changed, false);
    assert.equal(x.timers.length, 1);
    assert.equal(x.timers[0].ms, 8000);
    x.timers[0].cb();
    assert.equal(x.logs[1][0], 'lea.lock-owner-uac-unconfirmed');
  });
  await check('writable settings and isolated test builds do not spawn a shell', async () => {
    const direct = fixture(null, true);
    const r = await direct.apply();
    assert.equal(r.changed, true);
    assert.equal(r.uacDispatched, false);
    assert.equal(direct.calls.length, 0);
    const test = fixture(null, false, true);
    assert.equal((await test.apply()).reason, 'test-mode-denied');
    assert.equal(test.calls.length, 0);
  });
  if (failures) process.exitCode = 1;
})();
