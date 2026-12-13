// 主题真实权益接线单测：boot 白名单 + license 只读投影 + 过期降级。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module';
import { qfBuildBootData, qfBootDataHasSensitive } from '../../boot-data.mjs';
const require = createRequire(import.meta.url);
const { createLicenseCore } = require('../../../ext/license-core.js');
const NOW = Date.parse('2026-12-12T10:00:00Z');

test('boot: entitlement 白名单透传，夹带字段丢弃', () => {
  const boot = qfBuildBootData({ user: 'u', entitlement: { proActive: true, proUntil: NOW + 1e6, pcMax: null, mobileMax: null, token: 'x', extra: 1 } });
  assert.deepEqual(boot.entitlement, { proActive: true, proUntil: NOW + 1e6, pcMax: null, mobileMax: null });
  assert.deepEqual(qfBootDataHasSensitive(boot), []);
});
test('boot: license.entitlement 兜底提升到顶层', () => {
  const boot = qfBuildBootData({ user: 'u', license: { planName: 'p', entitlement: { proActive: false, proUntil: null, pcMax: 2, mobileMax: 2 } } });
  assert.deepEqual(boot.entitlement, { proActive: false, proUntil: null, pcMax: 2, mobileMax: 2 });
});
test('license: 无 Pro 字段=普通2+2；proUntil 未来=Pro不限；过期降级', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-theme-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'm.json'), allowEmptyState: true });
  lic.ensureAccount('alice001', NOW, {});
  assert.deepEqual(lic.buildStatusView('alice001', NOW).entitlement,
    { proActive: false, proUntil: null, permanent: false, pcMax: 2, mobileMax: 2 });
  lic.state().accounts['alice001'].proUntil = NOW + 7 * 864e5;
  assert.deepEqual(lic.buildStatusView('alice001', NOW).entitlement,
    { proActive: true, proUntil: NOW + 7 * 864e5, permanent: false, pcMax: null, mobileMax: null });
  assert.equal(lic.buildStatusView('alice001', NOW + 8 * 864e5).entitlement.proActive, false);
});
