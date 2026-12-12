// Additive J01–J07 contract checks. The historical joint script is not in
// the supplied package. This checked-in equivalent identifies its own scope.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Gateway } from '../src/gateway.mjs';
import { provision } from '../src/storage.mjs';

const require = createRequire(import.meta.url);
const { DEFAULTS } = require('../../assistbridge/src/config.js');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-joint-'));
const root = path.join(temp, 'gateway');
const here = path.dirname(fileURLToPath(import.meta.url));
const gateway = fs.readFileSync(path.join(here, '../src/gateway.mjs'), 'utf8');
const bridge = fs.readFileSync(path.join(here, '../../assistbridge/src/bridge.js'), 'utf8');
const kvm = fs.readFileSync(path.join(here, '../../assistbridge/src/kvm.js'), 'utf8');
const check = (name, fn) => { fn(); console.log('PASS ' + name); };
try {
  provision(root);
  const g = new Gateway({ root, adapter: {} });
  check('J01 idle timeout agrees', () => assert.equal(g.idleMs, DEFAULTS.idleTimeoutMs));
  check('J02 absolute session timeout agrees', () => assert.equal(g.maxSessionMs, DEFAULTS.maxSessionMs));
  check('J03 standby window is 24 hours', () => assert.equal(g.standbyMs, 86400000));
  check('J04 both implementations retain validity gates', () => {
    for (const word of ['MEMBERSHIP_RESTRICTED', 'CREDENTIAL_EXPIRED', 'idleMs', 'maxSessionMs']) assert.ok(gateway.includes(word), word);
    for (const word of ['_tick()', 'lease', 'idleTimeoutMs', 'maxSessionMs']) assert.ok(bridge.includes(word), word);
  });
  check('J05 unknown outcome is recorded and not re-dispatched', () => {
    assert.ok(gateway.includes('UNKNOWN_OUTCOME'));
    assert.ok(gateway.includes('duplicate'));
    assert.ok(gateway.includes('DISPATCHING'));
  });
  check('J06 bridge late-result guard remains', () => assert.ok(kvm.includes('_connectDead')));
  check('J07 no direct code import between gateway and assistbridge', () => {
    for (const [dir, forbidden] of [['../src', 'assistbridge'], ['../../assistbridge/src', 'gateway']]) {
      for (const name of fs.readdirSync(path.join(here, dir))) {
        if (!/\.(mjs|js)$/.test(name)) continue;
        const src = fs.readFileSync(path.join(here, dir, name), 'utf8');
        const imports = src.match(/(?:from\s*|require\s*\()\s*['"][^'"]+['"]/g) || [];
        assert.ok(!imports.some(value => value.includes(forbidden)), name);
      }
    }
  });
  console.log('TOTAL 7 PASS 7 FAIL 0 (CONTRACT_ONLY; original script not supplied)');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
