import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertIsolated } from './guard.mjs';
import { HostSession } from './host-session.mjs';
import { authorizeBind, applyProExpiry } from './entitlement.mjs';
import { AiAdapter } from './ai-adapter.mjs';
import { ModerationLoop } from './moderation.mjs';
import { Ops09Authorizer } from './ops09.mjs';

test('guard refuses production and non-isolated endpoints', () => {
  assert.throws(() => assertIsolated('https://app.qfremote.top/x'), /PROD/);
  assert.throws(() => assertIsolated('https://example.com/x'), /NON_ISOLATED/);
  assert.equal(assertIsolated('http://127.0.0.1:8443').ok, true);
  assert.equal(assertIsolated(null).mode, 'injected-transport');
});

test('host session: open/click/input/elevate/disconnect + not-open deny', async () => {
  const ops = [];
  const s = new HostSession({ transport: { send: async m => { ops.push(m.op); return { ok: true }; } } });
  assert.equal((await s.click(1, 2)).reason, 'SESSION_NOT_OPEN');
  assert.equal((await s.open('dev1')).ok, true);
  assert.equal((await s.click(1, 2)).ok, true);
  assert.equal((await s.input('hi')).ok, true);
  assert.equal((await s.elevate()).ok, true); assert.equal(s.elevated, true);
  await s.disconnect(); assert.equal(s.state, 'idle'); assert.equal(s.elevated, false);
  assert.deepEqual(ops, ['open', 'click', 'input', 'elevate', 'close']);
});

test('host reconnect: bounded backoff then success / exhaustion', async () => {
  let n = 0;
  const s = new HostSession({ sleep: async () => {}, transport: { send: async () => (++n >= 3 ? { ok: true } : { ok: false }) } });
  s.deviceId = 'dev1';
  assert.deepEqual(await s.reconnect(), { ok: true, attempts: 3 });
  const s2 = new HostSession({ sleep: async () => {}, maxReconnect: 2, transport: { send: async () => ({ ok: false }) } });
  s2.deviceId = 'dev1';
  assert.equal((await s2.reconnect()).reason, 'RECONNECT_EXHAUSTED');
});

test('entitlement: 2+2 caps, Pro unlimited, expiry pauses excess earliest-kept', () => {
  const b = [{ kind: 'pc', status: 'active' }, { kind: 'pc', status: 'active' }];
  assert.equal(authorizeBind({ pro: false, bindings: b, kind: 'pc' }).reason, 'QUOTA_FULL');
  assert.equal(authorizeBind({ pro: false, bindings: b, kind: 'mobile' }).ok, true);
  assert.equal(authorizeBind({ pro: true, bindings: b, kind: 'pc' }).cap, 'UNLIMITED');
  const many = [1, 2, 3].map(i => ({ kind: 'mobile', legalAcquiredAt: i, seq: i }));
  assert.deepEqual(applyProExpiry(many).map(x => x.status), ['active', 'active', 'paused-pro-expired']);
});

test('ai adapter: closed/invalid/failure degrade, success passes', async () => {
  const base = { validateKey: async k => k === 'good', call: async () => 'ai-out', fallback: () => 'fb' };
  assert.equal((await new AiAdapter({ ...base, enabled: false }).run('good')).reason, 'CHANNEL_CLOSED');
  assert.equal((await new AiAdapter({ ...base, enabled: true }).run('bad')).output, 'fb');
  assert.equal((await new AiAdapter({ ...base, enabled: true, call: async () => { throw 0; } }).run('good')).reason, 'CALL_FAILED');
  assert.equal((await new AiAdapter({ ...base, enabled: true }).run('good')).output, 'ai-out');
});

test('moderation: idempotent submit, decide once, records kept', () => {
  const m = new ModerationLoop();
  assert.equal(m.submit('t1', { a: 1 }).deduped, false);
  assert.equal(m.submit('t1', { a: 1 }).deduped, true);
  assert.equal(m.decide('t1', true).item.status, 'effective');
  assert.equal(m.decide('t1', false).reason, 'ALREADY_DECIDED');
  assert.equal(m.decide('nope', true).reason, 'NOT_FOUND');
  assert.equal(m.records.length, 2);
});

test('ops09: credential is permission, per-request authorize + audit', () => {
  const creds = new Map([
    ['c1', { scopes: ['control'], expiresAt: 2000 }],
    ['c2', { scopes: ['control'], revoked: true }],
  ]);
  const a = new Ops09Authorizer({ credentials: creds, now: () => 1000 });
  assert.deepEqual(a.authorize('c1', 'control'), { ok: true, interactiveConfirm: false });
  assert.equal(a.authorize('c1', 'admin').reason, 'SCOPE_MISSING');
  assert.equal(a.authorize('c2', 'control').reason, 'REVOKED');
  assert.equal(a.authorize('zz', 'control').reason, 'UNKNOWN_CREDENTIAL');
  assert.equal(a.audit.length, 4);
});
