'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createApiKeyDesk } = require('./product-session/api-key-desk.cjs');

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-desk-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'self-api-keys.json');
  const open = () => createApiKeyDesk({ dataDir,
    lookupDevice: (owner, deviceId) => ({ owner, deviceId, tokenHash: deviceId, lookup: true, bound: true }) });
  const desk = open();
  const issue = (user, device, d = desk) => {
    const token = 'test-token-' + device;
    const out = d.generate(user, createHash('sha256').update(token).digest('hex'), token);
    assert.equal(out.ok, true);
    return out;
  };
  const user = 'alice@example.test';
  const keys = [issue(user, 1), issue(user, 2), issue(user, 2)];
  const other = issue('bob', 3);
  return { desk, open, file, issue, user, keys, other };
}

test('whole-account revocation removes all active and rotated rows, keeping only other owners', t => {
  const { desk, open, file, user, keys, other } = fixture(t);
  assert.equal(desk.verify(user, keys[1].id, keys[1].secret).ok, false);
  assert.equal(desk.verify(user, keys[0].id, keys[0].secret).ok, true);
  const out = desk.revokeAccount?.(' ALICE@example.test ');
  for (const d of [desk, open()]) {
    for (const k of keys) {
      assert.equal(d.verify(user, k.id, k.secret).ok, false, 'old account secret still accepted');
      assert.equal(d.downloadManual(user, k.id).ok, false);
    }
    assert.equal(d.verify('bob', other.id, other.secret).ok, true);
  }
  assert.equal(out.removed, 3);
  assert.equal(JSON.parse(fs.readFileSync(file)).rows.length, 1);
  assert.equal(desk.revokeAccount(user).removed, 0);
});

test('failure to commit a revocation cannot produce a false clean retry', t => {
  const { desk, open, file, user, keys } = fixture(t);
  fs.mkdirSync(file + '.tmp');
  assert.equal(desk.revokeAccount(user).ok, false);
  assert.equal(open().verify(user, keys[0].id, keys[0].secret).ok, true);
  fs.rmdirSync(file + '.tmp');
  assert.equal(desk.revokeAccount(user).removed, 3);
  assert.equal(open().verify(user, keys[0].id, keys[0].secret).ok, false);
});

test('a stale desk cannot reissue or resurrect credentials after same-email registration', t => {
  const { desk, open, issue, user, keys } = fixture(t);
  const stale = open();
  desk.revokeAccount?.(user);
  const fresh = issue(user, 1, desk);
  assert.equal(stale.verify(user, keys[0].id, keys[0].secret).ok, false);
  assert.equal(stale.revokeAccount(user).ok, false, 'stale deletion may not target replacement keys');
  issue('bob', 4, stale);
  assert.equal(open().verify(user, keys[0].id, keys[0].secret).ok, false);
  assert.equal(open().verify(user, fresh.id, fresh.secret).ok, true);
});

test('malformed stores and conflicting ids are not rewritten during deletion', t => {
  const { desk, file, user } = fixture(t);
  const original = JSON.parse(fs.readFileSync(file));
  for (const bytes of ['{torn', '{}', '{"rows":[null]}', JSON.stringify({ rows: original.rows.concat(original.rows[0]) })]) {
    fs.writeFileSync(file, bytes);
    assert.equal(desk.revokeAccount(user).ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  }
  fs.writeFileSync(file, JSON.stringify(original));
  assert.equal(desk.revokeAccount(user).ok, true);
});
