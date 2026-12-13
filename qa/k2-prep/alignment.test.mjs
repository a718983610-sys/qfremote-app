// Cross-surface alignment pins: qa/k2-prep (contract face) vs
// server/k2-wiring (Codex server adapter over the real license-core).
// These tests exist so the two surfaces cannot silently drift apart;
// known divergences are pinned explicitly, not papered over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CAPS_30, authorizeBind } from './entitlement.mjs';
import { Ops09Authorizer } from './ops09.mjs';
import { AiAdapter } from './ai-adapter.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('alignment: ordinary 2+2 and Pro UNLIMITED agree with the current license-core contract', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server/ext/license-core.js'), 'utf8');
  const m = src.match(/const SLOT_CAPS = \{ pc: (\d+), mobile: (\d+) \}/);
  assert.ok(m, 'SLOT_CAPS literal must stay findable for this pin');
  const core = { pc: Number(m[1]), mobile: Number(m[2]) };
  // X2R4-FIX: the current core already implements ordinary 2+2.
  // Keep a strict cross-surface check instead of pinning the obsolete 2+1.
  assert.deepEqual(core, { ...CAPS_30 });
  assert.deepEqual(core, { pc: 2, mobile: 2 });
  const oneMobile = [{ kind: 'mobile', status: 'active' }];
  assert.equal(authorizeBind({ pro: false, bindings: oneMobile, kind: 'mobile' }).ok, true,
    'ordinary second mobile remains within the shared cap');
  const fullMobile = [...oneMobile, { kind: 'mobile', status: 'active' }];
  assert.equal(authorizeBind({ pro: false, bindings: fullMobile, kind: 'mobile' }).reason, 'QUOTA_FULL');
  assert.deepEqual(authorizeBind({ pro: true, bindings: fullMobile, kind: 'mobile' }), { ok: true, cap: 'UNLIMITED' });
});

test('alignment: server wiring re-authorizes every request (no cached grant), like OPS-09 face', async () => {
  const { createK2Wiring } = require(path.join(ROOT, 'server/k2-wiring'));
  let evaluates = 0; let allow = true;
  const licenseCore = {
    evaluate: async () => { evaluates++; return allow ? { allow: true, code: 'OK' } : { allow: false, code: 'G1' }; },
    buildStatusView: async () => null,
  };
  const store = Object.fromEntries(
    ['getSession', 'putSession', 'putTicket', 'openTicketOf', 'allTickets', 'appendMessage', 'appendUnhit']
      .map(k => [k, () => null]));
  const k2 = createK2Wiring({ licenseCore, store, aiChannel: null, resolvePrincipal: () => ({ username: 'alice001' }) });
  assert.equal((await k2.authorize({}, { channel: 'software' })).allowed, true);
  allow = false; // expiry/ban between requests must bite immediately
  assert.equal((await k2.authorize({}, { channel: 'software' })).allowed, false);
  assert.equal(evaluates, 2, 'one evaluate per request, no cache');
  // qa face: same per-request, no interactive confirmation, audit each time.
  const ops = new Ops09Authorizer({ credentials: new Map([['c1', { scopes: ['control'] }]]) });
  assert.deepEqual(ops.authorize('c1', 'control'), { ok: true, interactiveConfirm: false });
  ops.credentials.get('c1').revoked = true;
  assert.equal(ops.authorize('c1', 'control').reason, 'REVOKED');
  assert.equal(ops.audit.length, 2);
});

test('alignment: AI degradation is never reported as AI success on either surface', async () => {
  const qa = new AiAdapter({ enabled: false, validateKey: async () => true, call: async () => 'x', fallback: () => 'fb' });
  const r = await qa.run('k');
  assert.deepEqual({ ok: r.ok, degraded: r.degraded, reason: r.reason }, { ok: false, degraded: true, reason: 'CHANNEL_CLOSED' });
  // Server face pins the same rule in source: source=ai only when every
  // message kind is ai; degraded/knowledge replies stay source=support.
  const src = fs.readFileSync(path.join(ROOT, 'server/k2-wiring/index.js'), 'utf8');
  assert.match(src, /projected\.every\(row => row\.kind === 'ai'\) \? 'ai' : 'support'/);
});

test('alignment: platform vocabulary - server only pc/mobile, qa snapshot windows/android/browser', async () => {
  const { createK2Wiring } = require(path.join(ROOT, 'server/k2-wiring'));
  const licenseCore = { evaluate: async () => ({ allow: true, code: 'OK' }), buildStatusView: async () => null };
  const store = Object.fromEntries(
    ['getSession', 'putSession', 'putTicket', 'openTicketOf', 'allTickets', 'appendMessage', 'appendUnhit']
      .map(k => [k, () => null]));
  const k2 = createK2Wiring({ licenseCore, store, aiChannel: null, resolvePrincipal: () => ({ username: 'alice001' }) });
  // Raw platform names must not leak into slot accounting (R2 in server README):
  // entry layer maps windows->pc, android/ios->mobile before calling.
  for (const platform of ['windows', 'android', 'ios', 'browser']) {
    assert.equal((await k2.authorize({}, { channel: 'software', deviceCode: 'd1', platform })).code, 'BAD_REQUEST', platform);
  }
  assert.equal((await k2.authorize({}, { channel: 'software', deviceCode: 'd1', platform: 'mobile' })).allowed, true);
});
