'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), os = require('node:os'), path = require('node:path');
const { createLicenseCore } = require('./license-core');
const { resolveGateAction } = require('../../windows/license');
const source = fs.readFileSync(require.resolve('./server'), 'utf8');
const enforce = vm.runInNewContext('(' + source.match(/function licEnforce\(cfg, username[^)]*\) \{[^\n]+\}/)[0] + ')');
const at = Date.parse('2026-12-01T00:00:00Z');

test('G3 is a real device quota refusal in both admission and binding even for a non-test account', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-quota-enforce-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lic = createLicenseCore({ dir, allowEmptyState: true, mirrorFile: path.join(dir, 'mirror'), clock: () => at });
  lic.registerSuccess('alice123', 'initial-device', '', at);
  const cfg = { shadow: true, testUsers: [] };
  for (const platform of ['pc', 'mobile']) {
    for (const id of ['one', 'two']) {
      assert.equal(lic.evaluate('alice123', at, { channel: 'software', deviceCode: platform + id, platform }).allow, true);
    }
    const decision = lic.evaluate('alice123', at, { channel: 'software', deviceCode: platform + 'three', platform });
    assert.equal(decision.code, 'G3');
    decision.enforce = enforce(cfg, 'alice123', decision);
    assert.equal(decision.enforce, true);
    assert.equal(resolveGateAction({ decision }).kind, 'showGate');
    const pending = lic.issueKey('alice123', 'd7', 'paid', at);
    const refused = lic.bindKey('alice123', pending.str, platform + 'three', platform, at);
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'KEY_BOUND'); // Existing frozen bind contract.
    assert.equal(lic.evaluate('alice123', at, { channel: 'software', deviceCode: platform + 'one', platform }).allow, true);
  }
});
test('ordinary shadow behavior, configured enforcement and valid Pro connections keep their existing semantics', () => {
  const cfg = { shadow: true, testUsers: [] };
  for (const decision of [{ allow: true, code: 'OK' }, { allow: true, code: 'G3' }, { allow: false, code: 'G1' }]) {
    assert.equal(enforce(cfg, 'alice123', decision), false);
  }
  assert.equal(enforce({ shadow: false, testUsers: [] }, 'alice123', { allow: true, code: 'OK' }), true);
  assert.equal(enforce({ shadow: true, testUsers: ['alice123'] }, 'ALICE123', { allow: false, code: 'G1' }), true);
});
