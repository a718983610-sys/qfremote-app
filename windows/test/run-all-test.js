'use strict';
// Exercise the actual runner in disposable directories, without Electron,
// release artifacts, a server, or any other repository test suites.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-run-all-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'windows', 'test');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'run-all.js'), path.join(dir, 'run-all.js'));
  // Keep Electron availability deterministic on developer and CI machines.
  const electron = path.join(root, 'node_modules', 'electron');
  fs.mkdirSync(electron, { recursive: true });
  fs.writeFileSync(path.join(electron, 'index.js'), 'module.exports = null;\n');
  const write = (name, source) => fs.writeFileSync(path.join(dir, name), source);
  const run = (...args) => {
    const reportPath = path.join(root, 'report.json');
    const child = spawnSync(process.execPath, [path.join(dir, 'run-all.js'), ...args], {
      encoding: 'utf8', timeout: 20000,
      env: { ...process.env, QFR_WINDOWS_TEST_REPORT: reportPath }
    });
    assert.ifError(child.error);
    assert.equal(child.signal, null, child.stderr);
    return { status: child.status, report: JSON.parse(fs.readFileSync(reportPath, 'utf8')) };
  };
  return { dir, write, run };
}

test('the runner discovers JS and CJS suites, excluding helpers and directories', t => {
  const { dir, write, run } = fixture(t);
  const names = ['legacy-test.js', 'receipt-test.cjs', 'recovery.test.cjs', 'state.test.js'];
  for (const name of names) write(name, "require('node:test')('fixture passes', () => {});\n");
  write('helper.cjs', "throw new Error('helper must not run');\n");
  write('desktop-window-native.cjs', "throw new Error('native fixture must not run');\n");
  fs.mkdirSync(path.join(dir, 'nested-test.js'));
  const { status, report } = run();
  assert.equal(status, 0);
  assert.equal(report.ok, true);
  assert.equal(report.pass, names.length);
  assert.equal(report.fail, 0);
  assert.equal(report.skip, 0);
  assert.deepEqual(report.suites.map(row => row.file), names.sort());
});

test('a failing CJS node:test suite makes the aggregate report and process fail', t => {
  const { write, run } = fixture(t);
  write('legacy-test.js', "require('node:assert/strict').ok(true);\n");
  write('receipt-test.cjs', "require('node:test')('fixture fails', async () => { throw new Error('expected failure'); });\n");
  const { status, report } = run();
  assert.equal(status, 1);
  assert.equal(report.ok, false);
  assert.equal(report.pass, 1);
  assert.equal(report.fail, 1);
  assert.equal(report.skip, 0);
  assert.equal(report.suites.find(row => row.file === 'receipt-test.cjs').status, 'FAIL');
});

test('developer skips remain explicit and release mode rejects those skips', t => {
  const { write, run } = fixture(t);
  write('receipt-test.cjs', "require('node:assert/strict').ok(true);\n");
  for (const name of ['watchdog-test.js', 'autologin-page-test.js', 'release-gate-test.js']) {
    write(name, "throw new Error('missing prerequisites must prevent execution');\n");
  }
  const developer = run();
  assert.equal(developer.status, 0);
  assert.equal(developer.report.mode, 'developer');
  assert.equal(developer.report.pass, 1);
  assert.equal(developer.report.skip, 3);
  const release = run('--release');
  assert.equal(release.status, 1);
  assert.equal(release.report.mode, 'release');
  assert.equal(release.report.ok, false);
  assert.equal(release.report.skip, 3);
});

test('release mode still fails when required suites are absent', t => {
  const { write, run } = fixture(t);
  write('receipt-test.cjs', "require('node:assert/strict').ok(true);\n");
  const { status, report } = run('--release');
  assert.equal(status, 1);
  assert.equal(report.ok, false);
  assert.equal(report.fail, 3);
  assert.equal(report.pass, 1);
  assert.deepEqual(report.suites.filter(row => row.status === 'FAIL').map(row => row.file).sort(),
    ['autologin-page-test.js', 'release-gate-test.js', 'watchdog-test.js']);
});
