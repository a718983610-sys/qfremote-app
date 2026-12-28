'use strict';

// Isolation companion: LEA admit() plus RTT qualification.
// Does not merge the 3.0 tree, does not deploy, and is not formal acceptance.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLeaCore } = require('../../server/ext/lea/lea-core');
const { issueAfterLeaAdmit, signReceipt, parseHostReceipt } = require('../../server/ext/product-session/host-receipt.cjs');
const tiles = require('../../server/webapp/tile-plane.js');
const quality = require('../../server/ext/quality-core.js');

const DEV = 'node//joint-device-1';
const USER = 'joint@qfremote.top';
const secret = 'joint-secret-0123456789';

function row(name, result) {
  return {
    name,
    ok: !!(result && result.ok === true),
    code: result && result.code ? result.code : null,
    status: result && result.status ? result.status : null,
  };
}

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-joint-'));
  const core = createLeaCore({
    dir,
    enableSweeps: false,
    whitelist: [DEV, 'node//other-listed'],
    allowEphemeralSigning: true,
  });
  core.recordBinding(DEV, USER, 'joint-isolation');
  core.grantMuse(USER, 'owner');
  const gen = core.generateKey(USER, { device_scope: DEV });
  const key = core.findKeyById(gen.record.key_id);
  const checks = [];
  const admitted = core.admit({ key, deviceId: DEV, command: 'ui.click' });
  checks.push(row('key-active', admitted));
  checks.push(row('unknown-command', core.admit({ key, deviceId: DEV, command: 'no.such' })));
  checks.push(row('missing-key', core.admit({ key: null, deviceId: DEV, command: 'ui.click' })));
  checks.push(row('whitelist', core.admit({ key, deviceId: 'node//not-on-whitelist', command: 'ui.click' })));
  checks.push(row('device-scope', core.admit({ key, deviceId: 'node//other-listed', command: 'ui.click' })));
  checks.push(row('dangerous-scope', core.admit({ key, deviceId: DEV, command: 'script.run' })));
  core.revokeKey(key.key_id, 'joint', 'joint-observe');
  checks.push(row('revoked-key', core.admit({ key: core.findKeyById(key.key_id), deviceId: DEV, command: 'ui.click' })));

  const issued = issueAfterLeaAdmit(admitted, { account: USER, deviceId: DEV }, secret);
  const denied = issueAfterLeaAdmit({ ok: false, code: 'QFR_API_KEY_REVOKED' }, { account: USER, deviceId: DEV }, secret);
  const raw = issued.ok
    ? signReceipt({ ok: true, account: issued.account, deviceId: issued.deviceId, op: 'input', sessionKey: issued.sessionKey }, secret)
    : null;
  const parsed = raw
    ? parseHostReceipt(raw, secret, { account: USER, deviceId: DEV, sessionKey: issued.sessionKey })
    : { ok: false, code: 'NO_RECEIPT' };

  const samples = [0, 39, 40, 79, 80, 149, 150, 299, 300, 301, 800, 801];
  const rtt = samples.map((n) => Object.assign({ rttMs: n }, tiles.qualifyRtt(n), { table: tiles.fpsForRtt(n) }));
  const report = {
    formal: '0/8',
    machine: false,
    admitEntry: 'lea-core.admit',
    checks,
    sessionKeyAfterAdmit: issued.ok === true,
    sessionKeyWithoutAdmit: denied.ok === false && denied.code === 'LEA_DENY',
    receiptOk: parsed.ok === true,
    thresholdsMatch: tiles.HEALTHY_RTT === quality.HEALTHY.rttMs
      && tiles.BAD_RTT === quality.BAD.rttMs
      && tiles.SEVERE_RTT === quality.SEVERE.rttMs,
    rtt,
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!admitted.ok || !issued.ok || denied.ok !== false || !parsed.ok || !report.thresholdsMatch) process.exitCode = 1;
}

main();
