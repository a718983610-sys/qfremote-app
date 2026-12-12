'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('./license-core');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-license-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'state.json'), mirrorFile: path.join(dir, 'mirror', 'status.json') };
}
const unavailable = { code: 'LICENSE_STATE_UNAVAILABLE' };

for (const [name, body] of [
  ['truncated JSON', '{"version":1,'],
  ['unknown version', '{"version":2,"accounts":{},"keys":{},"keyStrHashes":{}}'],
  ['missing ledger fields', '{"version":1}'],
  ['malformed typed fields', '{"version":1,"accounts":{},"keys":[],"keyStrHashes":{}}'],
  ['null key element', '{"version":1,"accounts":{},"keys":{"one":null},"keyStrHashes":{}}'],
]) test('refuses ' + name + ' without writing any ledger or mirror', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.file, body);
  assert.throws(() => createLicenseCore({ ...f, allowEmptyState: true }), unavailable);
  assert.equal(fs.readFileSync(f.file, 'utf8'), body);
  assert.deepEqual(fs.readdirSync(f.dir), ['state.json']);
});

test('read IO/permission failure cannot initialize or touch valid bytes', (t) => {
  const f = fixture(t);
  const old = JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} });
  fs.writeFileSync(f.file, old);
  const original = fs.readFileSync;
  for (const code of ['EACCES', 'EIO']) {
    const stub = t.mock.method(fs, 'readFileSync', function (file, ...args) {
      if (file === f.file) throw Object.assign(new Error('fixture read failure'), { code });
      return original.call(this, file, ...args);
    });
    try { assert.throws(() => createLicenseCore({ ...f, allowEmptyState: true }), unavailable); }
    finally { stub.mock.restore(); }
  }
  assert.equal(fs.readFileSync(f.file, 'utf8'), old);
  assert.deepEqual(fs.readdirSync(f.dir), ['state.json']);
});

test('missing current ledger requires explicit fresh mode; residue or broken link blocks it', (t) => {
  const f = fixture(t);
  assert.throws(() => createLicenseCore(f), unavailable);
  assert.deepEqual(fs.readdirSync(f.dir), []);
  fs.writeFileSync(f.file + '.tmp-old', 'old artifact');
  assert.throws(() => createLicenseCore({ ...f, allowEmptyState: true }), unavailable);
  fs.unlinkSync(f.file + '.tmp-old');
  fs.symlinkSync('missing-target', f.file);
  assert.throws(() => createLicenseCore({ ...f, allowEmptyState: true }), unavailable);
  assert.equal(fs.readlinkSync(f.file), 'missing-target');
});

test('explicit clean fixture can provision and reopen a ledger', (t) => {
  const f = fixture(t);
  const lic = createLicenseCore({ ...f, allowEmptyState: true });
  assert.deepEqual(fs.readdirSync(f.dir), []);
  lic.ensureAccount('fixture@example.invalid', 123, {});
  lic.save();
  const again = createLicenseCore(f);
  assert.equal(again.state().accounts['fixture@example.invalid'].createdAt, 123);
});

test('legitimate older shape retains existing entitlement and migrates old PC slot in memory', (t) => {
  const f = fixture(t);
  const old = JSON.stringify({ version: 1,
    accounts: { account: { username: 'account' } }, keys: { sample: { username: 'account', slots: { pc: 'fixture-slot', mobile: null } } },
    keyStrHashes: { fixturehash: 'sample' }, bans: [] });
  fs.writeFileSync(f.file, old);
  const lic = createLicenseCore(f);
  assert.deepEqual(lic.state().keys.sample.slots.pc, ['fixture-slot']);
  assert.equal(lic.state().keyStrHashes.fixturehash, 'sample');
  assert.equal(fs.readFileSync(f.file, 'utf8'), old);
});
