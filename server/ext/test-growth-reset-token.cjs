'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const at = Date.parse('2026-12-01T00:00:00Z'), token = 'a'.repeat(48);
const source = fs.readFileSync(require.resolve('../loginshim/server'), 'utf8');
const select = vm.runInNewContext('(' + source.match(/function findByToken\(data, token\) \{[\s\S]*?\n\}/)[0] + ')',
  { Date: class extends Date { static now() { return at; } }, Number, Object });
const row = more => ({ id: 'test-appeal', status: 'approved', key: 'alice123', username: 'ALICE123',
  token, tokenPurpose: 'password-reset', tokenIssuedAt: at - 60000, tokenExpiresAt: at + 1, ...more });

test('a reset credential is valid up to the last millisecond, expires at the exact deadline and cannot be replayed after done', () => {
  assert.ok(select({ appeals: [row()] }, token));
  assert.equal(select({ appeals: [row({ tokenExpiresAt: at })] }, token), null);
  assert.equal(select({ appeals: [row({ tokenExpiresAt: at - 1 })] }, token), null);
  assert.equal(select({ appeals: [row({ status: 'done' })] }, token), null);
});
test('missing or malformed expiry is an explicit unavailable credential, never a permanent reset link', () => {
  for (const fields of [{ tokenExpiresAt: undefined }, { tokenExpiresAt: 'future' },
    { tokenIssuedAt: at + 1 }, { tokenExpiresAt: Infinity }, { tokenIssuedAt: 0 }]) {
    assert.equal(select({ appeals: [row(fields)] }, token), null);
  }
});
test('tokens cannot select an ambiguous account, corrupt owner mapping or a different appeal purpose', () => {
  for (const fields of [{ key: 'bob12345' }, { banId: 'ban-test' }, { type: 'rebind' }, { reasonCode: 'B6' }]) {
    assert.equal(select({ appeals: [row(fields)] }, token), null);
  }
  assert.equal(select({ appeals: [row(), row({ id: 'other', username: 'bob12345', key: 'bob12345' })] }, token), null);
});
function approve(t, ttl, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-reset-approval-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'appeals.json');
  const original = JSON.stringify({ appeals: [{ ...row(), status: 'pending', createdAt: at, ...extra }] });
  fs.writeFileSync(file, original);
  const child = spawnSync(process.execPath, [require.resolve('../loginshim/appeal-admin'), 'approve', 'alice123'], {
    env: { ...process.env, QF_APPEALS_FILE: file, QF_RESET_TOKEN_TTL_MS: ttl }, encoding: 'utf8',
  });
  return { child, original, saved: fs.readFileSync(file, 'utf8') };
}
test('approval requires an explicitly configured token lifetime instead of inventing a default', t => {
  for (const ttl of ['', 'NaN', '0', '-1']) {
    const result = approve(t, ttl);
    assert.notEqual(result.child.status, 0);
    assert.equal(result.saved, result.original);
  }
});
test('approved lifetime is persisted with issue time and an exact expiry', t => {
  const result = approve(t, '60000');
  assert.equal(result.child.status, 0, result.child.stderr);
  const issued = JSON.parse(result.saved).appeals[0];
  assert.equal(issued.tokenExpiresAt - issued.tokenIssuedAt, 60000);
  assert.match(issued.token, /^[a-f0-9]{48}$/);
});
test('the legacy approval command cannot mint a password reset for a rebind or ban appeal', t => {
  for (const fields of [{ type: 'rebind' }, { banId: 'ban' }, { reasonCode: 'B8' }]) {
    const result = approve(t, '60000', fields);
    assert.notEqual(result.child.status, 0);
    assert.equal(result.saved, result.original);
  }
});
