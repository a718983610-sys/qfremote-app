// P29 integration tests — BridgeAdapter qualification hold, PE1
// four-state seam, P29 x GAP-D causal chain layers 1-5, and MG-10
// dependency-failure behaviour (P29 side).
//
// This file is ADDITIVE. It does not modify, replace or re-count the
// original oracle (tests/run.mjs: 38 cases / 381 assertions, plus
// tests/cli-smoke.mjs: 13 assertions). Its cases are counted
// separately and reported separately.
//
// Fixtures use only synthetic credentials generated in-test
// (crypto.randomBytes via syntheticCredential), stored in a fresh
// tmpdir per fixture, and deleted afterwards. No production
// credential, production directory, real configuration or user
// password is read. No bearer or audit key is written to the
// evidence output.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Gateway } from '../src/gateway.mjs';
import { SyntheticAdapter } from '../src/synthetic-adapter.mjs';
import { BridgeAdapter, REAL_ADAPTER_NOT_QUALIFIED, MISSING_QUALIFICATIONS } from '../src/bridge-adapter.mjs';
import { EntitlementGate } from '../src/pe1-adapter.mjs';
import { runControlChain, sharedHealthStatus } from '../src/causal-chain.mjs';
import { provision, syntheticCredential, readJSON, writeJSON } from '../src/storage.mjs';

const out = path.resolve(process.env.P29_INT_OUT || path.join(os.tmpdir(), `qfr-p29-int-${Date.now()}`));
fs.mkdirSync(out, { recursive: true });
if (fs.existsSync(path.join(out, 'results.json'))) throw new Error('Use a NEW P29_INT_OUT; do not overwrite prior evidence');
const results = [];
let assertions = 0;
function eq(a, b, msg) { assertions++; assert.deepEqual(a, b, msg); }
function ok(v, msg) { assertions++; assert.ok(v, msg); }
async function test(id, fn) {
  const n = assertions;
  try { await fn(); results.push({ id, status: 'PASS', assertions: assertions - n }); }
  catch (e) { results.push({ id, status: 'FAIL', assertions: assertions - n, error: e.stack }); }
  const row = results.at(-1);
  console.log(`${row.status} ${id} assertions=${row.assertions}${row.error ? `\n${row.error}` : ''}`);
}
async function fixture(fn, { adapter } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-p29-int-'));
  const root = path.join(temp, 'gateway');
  const credential = syntheticCredential({ expiresAt: 9000000000000 });
  provision(root, [credential.record]);
  const synth = adapter || new SyntheticAdapter();
  if (synth instanceof SyntheticAdapter) synth.addDevice('synthetic-device');
  const gateway = new Gateway({ root, adapter: synth });
  const f = { root, temp, credential, adapter: synth, gateway,
    update(changes) { const db = readJSON(path.join(root, 'credentials.json')); Object.assign(db.records[0], changes); writeJSON(path.join(root, 'credentials.json'), db); } };
  try { await fn(f); }
  finally { await gateway.shutdown().catch(() => {}); fs.rmSync(temp, { recursive: true, force: true }); }
}
async function denied(promise, code) {
  try { await promise; eq('RESOLVED', code); } catch (e) { eq(e.code, code); }
}

// --- BridgeAdapter: qualification hold ------------------------------------
await test('BRIDGE-ADAPTER-REFUSES-ALL-REAL-CONTROL', async () => {
  const real = new BridgeAdapter();
  eq(real.qualified, false);
  eq(MISSING_QUALIFICATIONS.map(q => q.status), ['NOT_QUALIFIED', 'NOT_QUALIFIED', 'NOT_QUALIFIED']);
  eq(real.effects.length, 0);
  eq(real.connectAttempts, 0);
  real.addDevice('synthetic-device');
  await denied(real.connect('synthetic-device', {}), REAL_ADAPTER_NOT_QUALIFIED);
  eq(real.isConnected({ id: 'any-handle', deviceId: 'synthetic-device' }), false);
  await real.disconnect({ id: 'any-handle', deviceId: 'synthetic-device' });
  await denied(real.execute({ id: 'any-handle' }, 'click', { x: 1, y: 1, requestId: 'r1' }, {}), REAL_ADAPTER_NOT_QUALIFIED);
  eq(real.effects.length, 0);
  eq(real.connectAttempts, 0);
  ok(real.refusedAttempts >= 2, 'refusals are counted as evidence');
  // No network / process / host access capability in this module.
  const src = fs.readFileSync(new URL('../src/bridge-adapter.mjs', import.meta.url), 'utf8');
  for (const forbidden of ['fetch(', 'http://', 'https://', 'WebSocket', 'child_process', 'net.connect', 'tls.connect']) {
    ok(!src.includes(forbidden), `bridge-adapter must not contain ${forbidden}`);
  }
});

await test('SYNTHETIC-ADAPTER-RETAINED', async () => {
  ok(fs.existsSync(new URL('../src/synthetic-adapter.mjs', import.meta.url)));
  ok(fs.existsSync(new URL('../src/bridge-adapter.mjs', import.meta.url)));
  await fixture(async f => {
    const s = await f.gateway.connect(f.credential.token, 'synthetic-device');
    eq(s.state, 'READY');
    const r = await f.gateway.action(f.credential.token, s.sessionId, 'retained-1', 'click', { x: 1, y: 2 });
    eq(r.state, 'EFFECT_VERIFIED');
    eq(r.synthetic, true);
    eq(f.adapter.effects.length, 1);
  });
});

// --- PE1 four-state seam ----------------------------------------------------
for (const [decision, code] of [
  ['ALLOW', null],
  ['DENY', 'ENTITLEMENT_DENIED'],
  ['UNKNOWN', 'ENTITLEMENT_UNKNOWN'],
  ['UNAVAILABLE', 'ENTITLEMENT_UNAVAILABLE'],
]) {
  await test(`PE1-FOUR-STATE-${decision}`, async () => {
    const gate = new EntitlementGate({ authorize: async () => ({ decision, reason: `TEST_${decision}` }) });
    const d = await gate.decide({ subject: 'synthetic-owner' });
    eq(d.decision, decision);
    if (code === null) {
      const okd = await gate.guardProtectedOperation({ subject: 'synthetic-owner' });
      eq(okd.decision, 'ALLOW');
    } else {
      await denied(gate.guardProtectedOperation({ subject: 'synthetic-owner' }), code);
    }
  });
}

await test('PE1-NOT-WIRED-IS-UNAVAILABLE', async () => {
  const gate = new EntitlementGate({});
  eq(gate.wired, false);
  eq((await gate.decide({ subject: 'synthetic-owner' })).decision, 'UNAVAILABLE');
  eq((await gate.decide({ subject: 'synthetic-owner' })).reason, 'PE1_NOT_WIRED');
  await denied(gate.guardProtectedOperation({ subject: 'synthetic-owner' }), 'ENTITLEMENT_UNAVAILABLE');
});

await test('PE1-AUTHORIZE-FAILURE-IS-FAIL-CLOSED', async () => {
  const throwing = new EntitlementGate({ authorize: async () => { throw new Error('synthetic PE1 down'); } });
  eq((await throwing.decide({})).decision, 'UNAVAILABLE');
  await denied(throwing.guardProtectedOperation({}), 'ENTITLEMENT_UNAVAILABLE');
  const weird = new EntitlementGate({ authorize: async () => ({ decision: 'MAYBE' }) });
  eq((await weird.decide({})).decision, 'UNKNOWN');
  eq((await weird.decide({})).reason, 'PE1_UNKNOWN_DECISION');
  await denied(weird.guardProtectedOperation({}), 'ENTITLEMENT_UNKNOWN');
});

await test('PE1-GATE-NEVER-READS-FIXTURE-BOOLEANS', async () => {
  // The gate decides only from the injected authorize function. Even a
  // context carrying the synthetic fixture's local booleans does not
  // change its decision; L1 (registry.validate) is the place that
  // enforces those fixture fields, and it is tested by the original
  // T2 suite, not by this gate.
  const gate = new EntitlementGate({ authorize: async () => ({ decision: 'ALLOW', reason: 'TEST_ALLOW' }) });
  const poisoned = { subject: 'synthetic-owner', membershipAllowed: false, securityState: 'banned' };
  eq((await gate.decide(poisoned)).decision, 'ALLOW');
  await fixture(async f => {
    f.update({ membershipAllowed: false });
    await denied(Promise.resolve().then(() => f.gateway.registry.validate(f.credential.token, 'synthetic-device')), 'MEMBERSHIP_RESTRICTED');
  });
});

// --- Causal chain layers 1-5 ------------------------------------------------
await test('CAUSAL-CHAIN-LAYERS-1-TO-5-ALLOW', async () => {
  await fixture(async f => {
    const real = new BridgeAdapter();
    real.addDevice('synthetic-device');
    const gate = new EntitlementGate({ authorize: async () => ({ decision: 'ALLOW', reason: 'TEST_ALLOW' }) });
    const chain = await runControlChain({
      gateway: f.gateway, entitlement: gate, bridgeAdapter: real,
      token: f.credential.token, deviceId: 'synthetic-device',
      requestId: 'chain-1', action: 'click', args: { x: 5, y: 6 },
    });
    eq(chain.layers.L1.status, 'VALIDATED');
    eq(chain.layers.L2.status, 'ALLOW');
    eq(chain.layers.L3.status, 'DISPATCHED_SYNTHETIC');
    eq(chain.layers.L3.synthetic, true);
    eq(chain.layers.L3.state, 'EFFECT_VERIFIED');
    eq(chain.layers.L4.status, 'BLOCKED_NOT_QUALIFIED');
    eq(chain.layers.L4.mapped, false);
    eq(chain.layers.L4.reason, REAL_ADAPTER_NOT_QUALIFIED);
    eq(chain.layers.L4.realEffects, 0);
    eq(chain.layers.L5.status, 'UNKNOWN');
    eq(chain.layers.L5.reason, 'HEALTH_NOT_ESTABLISHED');
    eq(chain.layers.L6.status, 'NOT_QUALIFIED');
    eq(chain.realEffectDispatched, false);
    eq(f.adapter.effects.length, 1);
    eq(real.effects.length, 0);
    // Negative guards: nothing in the chain fabricates health, input
    // availability, or a real effect verification.
    const layersText = JSON.stringify(chain.layers);
    ok(!layersText.includes('HEALTHY'), 'no fabricated HEALTHY in chain layers');
    ok(!layersText.includes('inputAvailable'), 'no fabricated inputAvailable in chain layers');
    ok(!('inputAvailable' in chain), 'no inputAvailable field on chain report');
    eq(sharedHealthStatus(real).status, 'UNKNOWN');
  });
});

await test('CAUSAL-CHAIN-DENIED-BEFORE-ANY-EFFECT', async () => {
  for (const decision of ['DENY', 'UNKNOWN', 'UNAVAILABLE']) {
    await fixture(async f => {
      const real = new BridgeAdapter();
      const gate = new EntitlementGate({ authorize: async () => ({ decision, reason: `TEST_${decision}` }) });
      const code = decision === 'DENY' ? 'ENTITLEMENT_DENIED' : decision === 'UNKNOWN' ? 'ENTITLEMENT_UNKNOWN' : 'ENTITLEMENT_UNAVAILABLE';
      await denied(runControlChain({
        gateway: f.gateway, entitlement: gate, bridgeAdapter: real,
        token: f.credential.token, deviceId: 'synthetic-device',
        requestId: `chain-${decision}`, action: 'click', args: { x: 1, y: 1 },
      }), code);
      eq(f.adapter.effects.length, 0);
      eq(f.gateway.sessions.size, 0);
      eq(real.effects.length, 0);
    });
  }
});

await test('CAUSAL-CHAIN-NO-PE1-NO-PROTECTED-OPERATION', async () => {
  await fixture(async f => {
    const real = new BridgeAdapter();
    await denied(runControlChain({
      gateway: f.gateway, entitlement: new EntitlementGate({}), bridgeAdapter: real,
      token: f.credential.token, deviceId: 'synthetic-device',
      requestId: 'chain-nope1', action: 'click', args: { x: 1, y: 1 },
    }), 'ENTITLEMENT_UNAVAILABLE');
    eq(f.adapter.effects.length, 0);
    eq(f.gateway.sessions.size, 0);
  });
});

// --- MG-10 dependency failure (P29 side) ------------------------------------
await test('MG10-DEPENDENCY-FAILURE-P29-SIDE', async () => {
  // (a) PE1 disabled -> whole chain refuses, fail-closed.
  await fixture(async f => {
    const real = new BridgeAdapter();
    await denied(runControlChain({
      gateway: f.gateway, entitlement: new EntitlementGate({}), bridgeAdapter: real,
      token: f.credential.token, deviceId: 'synthetic-device',
      requestId: 'mg10-a', action: 'click', args: { x: 1, y: 1 },
    }), 'ENTITLEMENT_UNAVAILABLE');
    eq(f.adapter.effects.length, 0);
  });
  // (b) Gateway disabled -> nothing runs at all.
  const real = new BridgeAdapter();
  const gate = new EntitlementGate({ authorize: async () => ({ decision: 'ALLOW', reason: 'TEST_ALLOW' }) });
  await denied(runControlChain({
    gateway: null, entitlement: gate, bridgeAdapter: real,
    token: 'synthetic-token', deviceId: 'synthetic-device',
    requestId: 'mg10-b', action: 'click', args: { x: 1, y: 1 },
  }), 'GATEWAY_UNAVAILABLE');
  // (c) Real adapter absent -> L4 records absence; still no real effect.
  await fixture(async f => {
    const chain = await runControlChain({
      gateway: f.gateway, entitlement: gate, bridgeAdapter: null,
      token: f.credential.token, deviceId: 'synthetic-device',
      requestId: 'mg10-c', action: 'click', args: { x: 2, y: 2 },
    });
    eq(chain.layers.L4.reason, 'REAL_ADAPTER_ABSENT');
    eq(chain.realEffectDispatched, false);
  });
});

const summary = {
  cases: results.length,
  PASS: results.filter(r => r.status === 'PASS').length,
  FAIL: results.filter(r => r.status === 'FAIL').length,
  assertions,
  scope: 'P29_INTEGRATION_ONLY',
  realBridgeTested: false,
  realEffectDispatched: false,
};
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ summary, results }, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
if (summary.FAIL) process.exitCode = 1;
