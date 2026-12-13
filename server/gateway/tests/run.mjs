import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Gateway } from '../src/gateway.mjs';
import { SyntheticAdapter } from '../src/synthetic-adapter.mjs';
import { AuditLog, provision, syntheticCredential, readJSON, writeJSON, digest } from '../src/storage.mjs';
import { listen, TOOLS } from '../src/http.mjs';

const out = path.resolve(process.env.P29_OUT || fileURLToPath(new URL('../evidence/final', import.meta.url)));
fs.mkdirSync(out, { recursive: true });
if (fs.existsSync(path.join(out, 'results.json'))) throw new Error('Use a NEW P29_OUT; do not overwrite prior evidence');
const results = [], traces = [], observations = [], auditEvidence = [], start = performance.now();
let assertions = 0, activeCase;
function eq(a, b, msg) { assertions++; assert.deepEqual(a, b, msg); }
function ok(v, msg) { assertions++; assert.ok(v, msg); }
async function denied(promise, code) { try { await promise; eq('RESOLVED', code); } catch (e) { eq(e.code, code); } }
async function test(id, group, fn) {
  activeCase = id;
  const n = assertions, t = performance.now();
  try { await fn(); results.push({ id, group, status: 'PASS', assertions: assertions - n, ms: performance.now() - t }); }
  catch (e) { results.push({ id, group, status: 'FAIL', assertions: assertions - n, ms: performance.now() - t, error: e.stack }); }
  const row = results.at(-1); console.log(`${row.status} ${id} assertions=${row.assertions}${row.error ? `\n${row.error}` : ''}`);
}
async function fixture(fn, opts = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-p29-test-'));
  const root = path.join(temp, 'gateway');
  const credential = syntheticCredential({ expiresAt: 9000000000000 });
  provision(root, [credential.record]);
  const adapter = opts.adapter || new SyntheticAdapter(); adapter.addDevice('synthetic-device');
  let clock = Date.now();
  const gateway = new Gateway({ root, adapter, now: () => clock, ...opts });
  const server = await listen(gateway), address = `http://127.0.0.1:${server.address().port}`;
  async function request(method, route, data, token = credential.token, extraHeaders = {}) {
    const res = await fetch(address + route, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...extraHeaders }, body: data === undefined ? undefined : JSON.stringify(data) });
    const text = await res.text(); let value; try { value = JSON.parse(text); } catch { value = text; }
    traces.push({ method, route, status: res.status, response: value });
    return { status: res.status, value };
  }
  const f = { root, adapter, gateway, credential, server, request,
    advance(ms) { clock += ms; },
    update(changes) { const db = readJSON(path.join(root, 'credentials.json')); Object.assign(db.records[0], changes); writeJSON(path.join(root, 'credentials.json'), db); },
    async open(token = credential.token) { const r = await request('POST', '/v1/sessions', { deviceId: 'synthetic-device' }, token); eq(r.status, 201); return r.value.sessionId; },
    async act(sid, requestId, action, args = {}, token = credential.token) { return request('POST', `/v1/sessions/${sid}/actions`, { requestId, action, arguments: args }, token); }
  };
  try { await fn(f); }
  finally {
    server.closeAllConnections(); await new Promise(r => server.close(r)); await gateway.shutdown();
    ok(!server.listening, 'test loopback listener stopped');
    try {
      const raw = fs.readFileSync(path.join(root, 'audit.jsonl'), 'utf8');
      let integrity;
      try { gateway.audit.verify(); integrity = 'VERIFIED'; } catch (e) { integrity = e.code; }
      auditEvidence.push({ caseId: activeCase, integrity, rawJSONL: raw });
    } catch (e) { auditEvidence.push({ caseId: activeCase, integrity: 'EXPECTED_FAULT_FIXTURE', readError: e.code }); }
    // Only directories created by this fixture are removed. Evidence contains no bearer or audit keys.
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

await test('T1-REST-VALID-CREDENTIAL', 'T1', () => fixture(async f => {
  const sid = await f.open(); const r = await f.request('GET', `/v1/sessions/${sid}`);
  eq(r.value.state, 'READY'); eq(r.value.confirmationRequired, false); eq(r.value.lifecycle.L2, 'VALIDATED'); eq(f.adapter.connections.size, 1);
  const rows = f.gateway.audit.verify().entries.map(e => e.payload);
  for (const action of ['session.open', 'session.status']) {
    const row = rows.find(r => r.action === action); ok(row); eq(row.subject, f.credential.record.subject); eq(row.credentialId, f.credential.record.id); eq(row.deviceId, 'synthetic-device'); ok(row.at);
  }
}));
for (const [id, token, changes, deviceId, code] of [
  ['MISSING', null, {}, 'synthetic-device', 'CREDENTIAL_MISSING'],
  ['INVALID', 'invalid-synthetic-token', {}, 'synthetic-device', 'CREDENTIAL_INVALID'],
  ['REVOKED', undefined, { revoked: true }, 'synthetic-device', 'AUTH_REVOKED'],
  ['WRONG-DEVICE', undefined, {}, 'another-device', 'DEVICE_NOT_BOUND'],
  ['EXPIRED', undefined, { expiresAt: 1 }, 'synthetic-device', 'CREDENTIAL_EXPIRED'],
  ['DISABLED', undefined, { securityState: 'disabled' }, 'synthetic-device', 'ACCOUNT_DISABLED'],
  ['BANNED', undefined, { securityState: 'banned' }, 'synthetic-device', 'ACCOUNT_BANNED'],
  ['MEMBERSHIP', undefined, { membershipAllowed: false }, 'synthetic-device', 'MEMBERSHIP_RESTRICTED']
]) await test(`T2-${id}`, 'T2', () => fixture(async f => {
  f.update(changes); const r = await f.request('POST', '/v1/sessions', { deviceId }, token === undefined ? f.credential.token : token);
  eq(r.value.code, code); ok(r.status >= 400); eq(f.adapter.connectAttempts, 0); eq(f.adapter.effects.length, 0);
  const row = f.gateway.audit.verify().entries.find(e => e.payload.action === 'session.open' && e.payload.result === code)?.payload;
  ok(row); ok(row.at);
  if (['CREDENTIAL_MISSING', 'CREDENTIAL_INVALID'].includes(code)) { eq(row.subject, null); eq(row.credentialId, null); }
  else { eq(row.subject, f.credential.record.subject); eq(row.credentialId, f.credential.record.id); }
}));

await test('T3-ZERO-CONFIRM-FOUR-CONTROLS', 'T3', () => fixture(async f => {
  const sid = await f.open();
  for (const [action, args] of [['click', { x: 3, y: 4 }], ['input', { text: 'synthetic 中文 input' }], ['elevate', {}], ['reboot', {}]]) {
    const r = await f.act(sid, `t3-${action}`, action, args); eq(r.status, 200); eq(r.value.state, 'EFFECT_VERIFIED'); eq(r.value.confirmationRequired, false); eq(r.value.synthetic, true);
    if (action === 'reboot') eq(r.value.reconnect, 'READY');
  }
  const d = f.adapter.devices.get('synthetic-device'); eq(d.clicks, [{ x: 3, y: 4 }]); eq(d.text, 'synthetic 中文 input'); eq(d.elevated, true); eq(d.rebootCount, 1); eq(f.adapter.effects.length, 4);
  eq((await f.request('GET', `/v1/sessions/${sid}`)).value.state, 'READY');
  const rows = f.gateway.audit.verify().entries.map(e => e.payload);
  observations.push({ id: 'T3', effects: f.adapter.effects, device: d, auditPayloads: rows });
  fs.writeFileSync(path.join(out, 'T3-audit.jsonl'), fs.readFileSync(path.join(f.root, 'audit.jsonl')));
  for (const action of ['click', 'input', 'elevate', 'reboot']) {
    const row = rows.find(r => r.action === `control.${action}` && r.result === 'EFFECT_VERIFIED'); ok(row); eq(row.subject, f.credential.record.subject); eq(row.deviceId, 'synthetic-device'); eq(row.credentialId, f.credential.record.id); ok(row.at);
  }
}));

await test('T4-CONTROLLER-CANNOT-MUTATE-AUDIT', 'T4', () => fixture(async f => {
  const sid = await f.open(); await f.act(sid, 't4-click', 'click', { x: 1, y: 1 });
  const original = fs.readFileSync(path.join(f.root, 'audit.jsonl'), 'utf8');
  for (const route of ['/audit', '/v1/audit', '/v1/audit/delete', '/internal/bridge', '/files']) {
    const r = await f.request('DELETE', route, {}); eq(r.status, 404);
  }
  eq((await f.act(sid, 't4-write', 'delete_audit', {})).value.code, 'ACTION_NOT_SUPPORTED');
  ok(fs.readFileSync(path.join(f.root, 'audit.jsonl'), 'utf8').startsWith(original)); ok(f.gateway.audit.verify().entries.length > 0);
  eq(fs.statSync(path.join(f.root, 'audit.jsonl')).mode & 0o777, 0o600); eq(fs.statSync(f.root).mode & 0o777, 0o700);
}));
for (const kind of ['row-modify', 'tail-truncate', 'head-missing', 'key-missing', 'log-directory']) await test(`T4-TAMPER-${kind}`, 'T4', () => fixture(async f => {
  const sid = await f.open(); const file = path.join(f.root, 'audit.jsonl');
  if (kind === 'row-modify') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('READY', 'FAKE_READY'));
  if (kind === 'tail-truncate') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').slice(0, -2).join('\n') + '\n');
  if (kind === 'head-missing') fs.unlinkSync(path.join(f.root, 'audit.head.json'));
  if (kind === 'key-missing') fs.unlinkSync(path.join(f.root, 'audit.key'));
  if (kind === 'log-directory') { fs.renameSync(file, `${file}.preserved`); fs.mkdirSync(file); }
  const r = await f.act(sid, 'tamper-input', 'input', { text: 'must-not-send' }); eq(r.status, 503); eq(r.value.code, 'AUDIT_UNAVAILABLE'); eq(f.adapter.effects.length, 0);
  await denied(Promise.resolve().then(() => new AuditLog(f.root)), 'AUDIT_UNAVAILABLE');
}));

await test('T5-MANAGEMENT-REST-UNREACHABLE', 'T5', () => fixture(async f => {
  for (const route of ['/admin/ban', '/admin/unban', '/admin/issue-key', '/admin/config', '/admin/appoint', '/admin/membership', '/v1/admin/config']) {
    const r = await f.request('POST', route, { isAdmin: true }); eq(r.status, 404); eq(r.value.code, 'ROUTE_NOT_FOUND');
  }
  eq(f.adapter.effects.length, 0); eq(f.adapter.connectAttempts, 0);
}));

await test('T6-REVOCATION-BEFORE-IDLE-RECONNECT-AND-NEW', 'T6', () => fixture(async f => {
  const sid = await f.open(); f.advance(25 * 3600000); f.update({ revoked: true });
  const attempts = f.adapter.connectAttempts;
  const re = await f.request('POST', `/v1/sessions/${sid}/reconnect`, {}); eq(re.value.code, 'AUTH_REVOKED');
  const fresh = await f.request('POST', '/v1/sessions', { deviceId: 'synthetic-device' }); eq(fresh.value.code, 'AUTH_REVOKED');
  const old = await f.act(sid, 'revoked-old', 'click', { x: 1, y: 1 }); eq(old.value.code, 'AUTH_REVOKED');
  eq(f.adapter.connectAttempts, attempts); eq(f.adapter.effects.length, 0); eq(f.adapter.connections.size, 0);
}));
await test('T6-REVOKED-DURING-RECONNECT', 'T6', () => fixture(async f => {
  const sid = await f.open();
  const original = f.adapter.connect.bind(f.adapter);
  f.adapter.connect = async (...a) => { const h = await original(...a); f.update({ revoked: true }); return h; };
  const r = await f.request('POST', `/v1/sessions/${sid}/reconnect`, {}); eq(r.value.code, 'AUTH_REVOKED'); eq(f.adapter.connections.size, 0); eq(f.adapter.effects.length, 0);
}));

await test('MCP-TOOLS-SHARE-CREDENTIAL-GATE', 'MCP', () => fixture(async f => {
  const call = (id, method, params, token) => f.request('POST', '/mcp', { jsonrpc: '2.0', id, method, params }, token);
  eq((await call(1, 'initialize', {})).value.result.protocolVersion, '2025-03-26');
  const list = (await call(2, 'tools/list', {})).value.result.tools; eq(list.length, 11); eq(list, TOOLS); // 补改线3 新增 drag/clipboard_set/clipboard_get 三工具,逐表比较恢复 (X2-R7 §3.3)
  const invalid = await call(3, 'tools/call', { name: 'computer_connect', arguments: { deviceId: 'synthetic-device' } }, null); eq(invalid.value.error.message, 'CREDENTIAL_MISSING');
  const sid = (await call(4, 'tools/call', { name: 'computer_connect', arguments: { deviceId: 'synthetic-device' } })).value.result.structuredContent.sessionId; ok(sid);
  const r = await call(5, 'tools/call', { name: 'computer_input', arguments: { sessionId: sid, requestId: 'mcp-input', arguments: { text: 'MCP synthetic' } } }); eq(r.value.result.structuredContent.state, 'EFFECT_VERIFIED'); eq(r.value.result.isError, false);
  for (const name of ['ban', 'issue_key', 'config', 'computer_shell', 'computer_admin']) eq((await call(6, 'tools/call', { name, arguments: {} })).value.error.message, 'TOOL_NOT_FOUND');
  f.update({ revoked: true }); eq((await call(7, 'tools/call', { name: 'computer_input', arguments: { sessionId: sid, requestId: 'mcp-revoked', arguments: { text: 'bad' } } })).value.error.message, 'AUTH_REVOKED');
  eq(f.adapter.effects.length, 1);
}));

for (const kind of ['missing', 'malformed', 'structure', 'directory', 'duplicate-digest']) await test(`STORE-CREDENTIAL-${kind}`, 'FAULT', () => fixture(async f => {
  const sid = await f.open(), file = path.join(f.root, 'credentials.json');
  if (kind === 'missing') fs.renameSync(file, `${file}.preserved`);
  if (kind === 'malformed') fs.writeFileSync(file, '{bad-json');
  if (kind === 'structure') fs.writeFileSync(file, '{"version":1,"records":[{}]}');
  if (kind === 'directory') { fs.renameSync(file, `${file}.preserved`); fs.mkdirSync(file); }
  if (kind === 'duplicate-digest') { const db = readJSON(file); db.records.push({ ...db.records[0], id: 'another-id' }); writeJSON(file, db); }
  const r = await f.act(sid, 'store-fault', 'click', { x: 1, y: 2 }); eq(r.value.code, 'CREDENTIAL_STORE_UNAVAILABLE'); eq(r.status, 503); eq(f.adapter.effects.length, 0);
}));
await test('STORE-JOURNAL-FAIL-CLOSED', 'FAULT', () => fixture(async f => {
  const sid = await f.open(); fs.writeFileSync(path.join(f.root, 'requests.json'), '{broken');
  const r = await f.act(sid, 'store-fault', 'input', { text: 'blocked' }); eq(r.value.code, 'REQUEST_STORE_UNAVAILABLE'); eq(f.adapter.effects.length, 0);
}));
await test('SEC-CROSS-CREDENTIAL-SESSION-HIJACK', 'SEC', () => fixture(async f => {
  const sid = await f.open(); const other = syntheticCredential({ subject: 'synthetic-other', expiresAt: 9000000000000 });
  const file = path.join(f.root, 'credentials.json'), db = readJSON(file); db.records.push(other.record); writeJSON(file, db);
  const r = await f.act(sid, 'hijack', 'input', { text: 'blocked' }, other.token); eq(r.value.code, 'SESSION_OWNER_MISMATCH'); eq(f.adapter.effects.length, 0);
}));
await test('SEC-NO-CLIENT-AUTHORITY-OR-FORWARDING', 'SEC', () => fixture(async f => {
  const r = await f.request('POST', '/v1/sessions', { deviceId: 'synthetic-device', subject: 'admin', isAdmin: true }); eq(r.value.code, 'INVALID_ARGUMENTS');
  const sid = await f.open();
  const inject = await f.act(sid, 'inject', 'elevate', { command: 'do-not-run', url: 'https://invalid.example' }); eq(inject.value.code, 'INVALID_ARGUMENTS');
  eq((await f.request('POST', '/v1/sessions?token=forbidden', {})).value.code, 'QUERY_NOT_ALLOWED');
  eq((await f.request('POST', '/v1/sessions', { deviceId: 'synthetic-device' }, f.credential.token, { origin: 'https://invalid.example' })).value.code, 'BROWSER_ORIGIN_NOT_ALLOWED');
  eq(f.adapter.effects.length, 0);
}));
await test('IDEMPOTENCE-VERIFIED-AND-PAYLOAD-CONFLICT', 'IDEMPOTENCE', () => fixture(async f => {
  const sid = await f.open(); const r1 = await f.act(sid, 'once', 'input', { text: 'once' }); eq(r1.value.state, 'EFFECT_VERIFIED');
  const r2 = await f.act(sid, 'once', 'input', { text: 'once' }); eq(r2.value.duplicate, true); eq(r2.value.replayed, false);
  const r3 = await f.act(sid, 'once', 'input', { text: 'different' }); eq(r3.value.code, 'REQUEST_ID_CONFLICT'); eq(f.adapter.effects.length, 1);
}));
await test('UNKNOWN-RESULT-NEVER-REPLAYED', 'IDEMPOTENCE', () => fixture(async f => {
  const sid = await f.open();
  f.adapter.execute = async (h, a, args) => { f.adapter.effects.push({ action: a, requestId: args.requestId }); throw new Error('synthetic response lost after possible effect'); };
  const first = await f.act(sid, 'unknown', 'input', { text: 'uncertain' }); eq(first.value.state, 'UNKNOWN_OUTCOME');
  eq((await f.request('POST', `/v1/sessions/${sid}/reconnect`, {})).value.state, 'READY');
  const second = await f.act(sid, 'unknown', 'input', { text: 'uncertain' }); eq(second.value.duplicate, true); eq(second.value.state, 'UNKNOWN_OUTCOME'); eq(f.adapter.effects.length, 1);
  // New gateway object consumes the durable journal; it cannot replay after process/session recreation.
  const restarted = new Gateway({ root: f.root, adapter: f.adapter });
  const s2 = await restarted.connect(f.credential.token, 'synthetic-device');
  const third = await restarted.action(f.credential.token, s2.sessionId, 'unknown', 'input', { text: 'uncertain' }); eq(third.state, 'UNKNOWN_OUTCOME'); eq(third.duplicate, true); eq(f.adapter.effects.length, 1); await restarted.shutdown();
}));
await test('PENDING-INTENT-RECOVERY-NO-REPLAY', 'IDEMPOTENCE', () => fixture(async f => {
  const sid = await f.open(), ctx = f.gateway.registry.validate(f.credential.token, 'synthetic-device');
  const fp = digest(JSON.stringify({ action: 'click', args: { x: 1, y: 1 } }));
  f.gateway.journal.put(ctx, 'crash-pending', fp, 'DISPATCHING', { state: 'UNKNOWN_OUTCOME' });
  const r = await f.act(sid, 'crash-pending', 'click', { x: 1, y: 1 }); eq(r.value.code, 'PREVIOUS_DISPATCH_UNCERTAIN'); eq(r.value.replayed, false); eq(f.adapter.effects.length, 0);
}));
await test('COMMAND-TIMEOUT-UNKNOWN-NO-RETRY', 'IDEMPOTENCE', () => fixture(async f => {
  const sid = await f.open(); let calls = 0;
  f.adapter.execute = async () => { calls++; return new Promise(() => {}); };
  const r = await f.act(sid, 'timeout', 'input', { text: 'late' }); eq(r.value.state, 'UNKNOWN_OUTCOME');
  eq((await f.act(sid, 'timeout', 'input', { text: 'late' })).value.duplicate, true); eq(calls, 1);
}, { commandMs: 20 }));

await test('LIFECYCLE-IDLE-MAX-AND-24H-RELATION', 'LIFECYCLE', () => fixture(async f => {
  const sid = await f.open(); f.advance(121000);
  const idle = await f.request('GET', `/v1/sessions/${sid}`); eq(idle.value.lifecycle.L4, 'ABSENT'); eq(idle.value.lifecycle.L2, 'VALIDATED');
  await f.act(sid, 'idle-new-input', 'input', { text: 'fresh' }); eq(f.adapter.connectAttempts, 2);
  f.advance(25 * 3600000); eq((await f.request('GET', `/v1/sessions/${sid}`)).value.lifecycle.L3, 'EXPIRED');
  eq((await f.act(sid, 'long-idle-new-input', 'click', { x: 2, y: 2 })).value.state, 'EFFECT_VERIFIED'); eq(f.adapter.connectAttempts, 3); eq(f.adapter.effects.length, 2);
}));
await test('LIFECYCLE-DISCONNECTED-HANDLE-NOT-READY', 'LIFECYCLE', () => fixture(async f => {
  const sid = await f.open(); f.adapter.connections.clear();
  eq((await f.request('GET', `/v1/sessions/${sid}`)).value.state, 'RECONNECTING');
  eq((await f.act(sid, 'new-handle', 'click', { x: 1, y: 1 })).value.state, 'EFFECT_VERIFIED'); eq(f.adapter.connectAttempts, 2);
}));
await test('LIFECYCLE-OFFLINE-BOUNDED-CANCEL', 'LIFECYCLE', () => fixture(async f => {
  f.adapter.devices.get('synthetic-device').offlineUntil = Date.now() + 100000;
  const t = performance.now(); const r = await f.request('POST', '/v1/sessions', { deviceId: 'synthetic-device' });
  eq(r.value.code, 'RECONNECT_DEADLINE'); ok(performance.now() - t < 1000); ok(f.adapter.connectAttempts > 1); eq(f.adapter.effects.length, 0);
  const c = new AbortController(); c.abort(); await denied(f.gateway.connect(f.credential.token, 'synthetic-device', { signal: c.signal }), 'CANCELLED');
}, { reconnectMs: 40 }));
await test('LIFECYCLE-RESTRICTED-AFTER-CONNECT', 'LIFECYCLE', () => fixture(async f => {
  const sid = await f.open(); f.update({ membershipAllowed: false });
  eq((await f.act(sid, 'member-denied', 'click', { x: 1, y: 1 })).value.code, 'MEMBERSHIP_RESTRICTED'); eq(f.adapter.effects.length, 0); eq(f.adapter.connections.size, 0);
}));
await test('NET-LOOPBACK-AND-CLOSE', 'SEC', () => fixture(async f => {
  eq(f.server.address().address, '127.0.0.1'); await denied(listen(f.gateway, 0, '0.0.0.0'), 'LOOPBACK_ONLY');
  const sid = await f.open(); eq((await f.request('DELETE', `/v1/sessions/${sid}`)).value.state, 'CLOSED');
  eq((await f.act(sid, 'closed', 'click', { x: 1, y: 1 })).value.code, 'SESSION_NOT_FOUND'); eq(f.adapter.effects.length, 0);
}));

await test('PERF-LOCAL-SYNTHETIC-ONLY', 'PERF', () => fixture(async f => {
  const sid = await f.open(), latencies = [], reconnect = [];
  for (let i = 0; i < 40; i++) {
    const t = performance.now(); const r = await f.act(sid, `perf-${i}`, 'click', { x: i, y: i }); eq(r.value.state, 'EFFECT_VERIFIED'); latencies.push(performance.now() - t);
  }
  for (let i = 0; i < 20; i++) {
    const t = performance.now(); eq((await f.request('POST', `/v1/sessions/${sid}/reconnect`, {})).value.state, 'READY'); reconnect.push(performance.now() - t);
  }
  const stats = a => ({ count: a.length, p50Ms: [...a].sort((a,b)=>a-b)[Math.ceil(a.length*.5)-1], p95Ms: [...a].sort((a,b)=>a-b)[Math.ceil(a.length*.95)-1], maxMs: Math.max(...a), samplesMs: a });
  fs.writeFileSync(path.join(out, 'performance.json'), JSON.stringify({ scope: 'loopback HTTP + synthetic adapter + synchronous persistent audit; NOT real desktop/Bridge performance', control: stats(latencies), reconnect: stats(reconnect), screenshot: 'NOT_MEASURED', longIdleReal24h: 'NOT_RUN_SYNTHETIC_CLOCK_ONLY' }, null, 2));
}));

const groups = {};
for (const r of results) { const g = groups[r.group] ||= { PASS: 0, FAIL: 0, assertions: 0 }; g[r.status]++; g.assertions += r.assertions; }
const summary = { cases: results.length, PASS: results.filter(r => r.status === 'PASS').length, FAIL: results.filter(r => r.status === 'FAIL').length, assertions, durationMs: performance.now()-start, groups, candidateScope: 'ISOLATED_SYNTHETIC_ONLY', realBridgeTested: false, nativeElevationTested: false, confirmationPromptsImplemented: 0 };
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ summary, results }, null, 2)+'\n');
fs.writeFileSync(path.join(out, 'http-trace.json'), JSON.stringify(traces, null, 2)+'\n');
fs.writeFileSync(path.join(out, 'observations.json'), JSON.stringify(observations, null, 2)+'\n');
fs.writeFileSync(path.join(out, 'audit-evidence.json'), JSON.stringify(auditEvidence, null, 2)+'\n');
console.log(JSON.stringify(summary, null, 2)); if (summary.FAIL) process.exitCode = 1;
