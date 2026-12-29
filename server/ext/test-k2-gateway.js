'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createLicenseCore } = require('./license-core');
const { createK2Gateway } = require('./k2-gateway');

const NOW = Date.parse('2026-12-13T09:00:00Z');

function makeSend(res) {
  return (r, code, obj) => { res.calls.push({ code, obj }); };
}
function makeRead(body) {
  return async () => body;
}

test('gateway requires production license core and session resolver', () => {
  assert.throws(() => createK2Gateway({}), /license core/);
  assert.throws(() => createK2Gateway({ lic: { evaluate() {}, buildStatusView() {} }, sendJson() {}, readJsonBody: async () => ({}) }), /session resolver/);
});

test('unavailable gateway closes K2 routes with 503 and never leaks identity', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-k2gw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const core = createLicenseCore({ dir, allowEmptyState: true }); core.save();
  // 依赖装配失败（如支持存储/AI 通道不可用）→ 网关降级关闭，路由回 503，
  // 绝不降级为匿名放行。
  const res = { calls: [] };
  const gw = createK2Gateway({
    lic: core, log: () => {}, sendJson: makeSend(res), readJsonBody: makeRead({ channel: 'software' }),
    resolveAuth: async () => ({ user: 'alice001' }), dataDir: dir,
    wiringFactory: () => { throw new Error('synthetic k2 wiring unavailable'); },
  });
  assert.equal(gw.available(), false);
  await gw.handle({ headers: {} }, res, '/license/api/k2/authorize');
  const last = res.calls.at(-1);
  assert.equal(last.code, 503);
  assert.equal(last.obj.code, 'K2_UNAVAILABLE');
  assert.equal(JSON.stringify(last.obj).includes('alice001'), false);
});

test('authenticated authorize round trip uses the real license core and rejects forged body identity', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-k2gw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const core = createLicenseCore({ dir, allowEmptyState: true });
  core.registerSuccess('alice001', '', '', NOW);
  const key = core.issueKey('alice001', 'd7', 'paid', NOW); core.activateKey(key, NOW); core.save();
  const res = { calls: [] };
  const gw = createK2Gateway({
    lic: core, log: () => {}, sendJson: makeSend(res),
    readJsonBody: async () => ({ channel: 'software', username: 'forged', pro: true }),
    resolveAuth: async () => ({ user: 'alice001' }), dataDir: dir, clock: () => NOW,
  });
  await gw.handle({ headers: {} }, res, '/license/api/k2/authorize');
  const out = res.calls.at(-1).obj;
  assert.equal(out.allowed, true); assert.equal(out.code, 'OK'); assert.equal(out.subject, 'alice001');
  assert.equal(JSON.stringify(out).includes(key.str), false);
});

test('unauthenticated requests are 401 without reaching the authority', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-k2gw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const core = createLicenseCore({ dir, allowEmptyState: true }); core.save();
  const res = { calls: [] };
  const gw = createK2Gateway({
    lic: core, log: () => {}, sendJson: makeSend(res), readJsonBody: makeRead({ channel: 'web' }),
    resolveAuth: async () => null, dataDir: dir,
  });
  await gw.handle({ headers: {} }, res, '/license/api/k2/authorize');
  const last = res.calls.at(-1);
  assert.equal(last.code, 401); assert.equal(last.obj.code, 'UNAUTHORIZED');
});
