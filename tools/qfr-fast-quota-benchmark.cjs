'use strict';

// 2026-12-25 16:10 local benchmark for the quota/entitlement hot path.
// Reproducible fixture, not production data and not a real-host acceptance.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createLicenseCore, sha } = require('../server/ext/license-core');
const { createApiKeyDesk } = require('../server/product-session/api-key-desk.cjs');
const { issueEntitlement, buildAiGuide } = require('../server/product-session/ai-guide.cjs');

const SECRET = 'fast-quota-benchmark-secret-not-production';
const round = (v) => Math.round(v * 10000) / 10000;
function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  return {
    n: samples.length, meanMs: round(samples.reduce((a, b) => a + b, 0) / samples.length),
    p50Ms: round(at(0.50)), p95Ms: round(at(0.95)), maxMs: round(sorted.at(-1)),
  };
}
function bench(fn, n = 1000, warmup = 50) {
  for (let i = 0; i < warmup; i++) fn(i);
  const samples = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    fn(i);
    samples.push(performance.now() - t);
  }
  return stats(samples);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fast-quota-bench-'));
try {
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
  const T = Date.now();
  lic.ensureAccount('bench', T, {});
  lic.grantPro('bench', 'pro7', 'paid', T);
  let bought;
  for (let i = 0; i < 8; i++) bought = lic.grantPurchase('bench', 'd1', 'paid', T, { orderId: 'bench-order-' + i });
  const deviceToken = 'benchmark-device-token-01';
  const deviceId = sha(deviceToken);
  const bound = lic.bindKey('bench', bought.key.str, deviceToken, 'pc', T);
  if (!bound.ok) throw new Error('benchmark bind failed: ' + (bound.code || bound.msg));
  const desk = createApiKeyDesk({ lookupDevice: (a, d, t) => lic.proveApiDevice(a, d, t, T) });
  const made = desk.generate('bench', deviceId, deviceToken);
  if (!made.ok) throw new Error('benchmark api key generate failed: ' + made.code);
  const pro = lic.proState('bench', T);
  const claimInput = { pro, now: T, account: 'bench', deviceId, keyId: made.id, secret: SECRET };
  const issued = issueEntitlement(claimInput);
  if (!issued.fast) throw new Error('benchmark expected an active Pro ticket');
  const guideInput = { account: 'bench', deviceId, pro, now: T, base: '/license/api' };

  const result = {
    fixture: true,
    realHost: false,
    licenseKeysForAccount: lic.accountKeys('bench').length,
    entitlement: {
      apiKeyVerifyMs: bench(() => desk.verify('bench', made.id, made.secret)),
      proStateMs: bench(() => lic.proState('bench', T)),
      issueEntitlementMs: bench(() => issueEntitlement(claimInput)),
      buildAiGuideMs: bench(() => buildAiGuide(guideInput)),
      allInMemoryMs: bench(() => {
        const p = lic.proState('bench', T);
        const out = issueEntitlement({ pro: p, now: T, account: 'bench', deviceId, keyId: made.id, secret: SECRET });
        return buildAiGuide({ account: 'bench', deviceId, pro: p, now: T, base: '/license/api' }) && out;
      }),
    },
    deviceSlotOwnership: {
      oldPerRowOwningMs: bench(() => { for (let i = 0; i < 1000; i++) lic.ownsFastDeviceHash('bench', deviceId, T); }, 100, 10),
      newPerTickMemoizedMs: bench(() => {
        const set = lic.fastDeviceHashSet('bench', T);
        for (let i = 0; i < 1000; i++) if (!set.has(deviceId)) throw new Error('slot missing');
      }, 100, 10),
    },
    note: 'Local in-process Node fixture only. gate/path phase timings from the bridge metrics endpoint are the authoritative local numbers for the AI request hot path.',
  };
  console.log(JSON.stringify(result, null, 2));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
