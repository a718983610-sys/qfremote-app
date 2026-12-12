// Snapshot + TDZ/load-order contract tests (K2.md item 6).
// Snapshot: injected transport only - pins frame validation, monotonic
// seq, staleness; real Win44/Android45/browser-slot captures still need
// real devices. TDZ: every K2 module must load in a fresh process in any
// import order without ReferenceError (temporal-dead-zone / cycle), and
// the server wiring must require() cleanly. The webapp lint-no-cycles
// gate additionally needs the acorn dependency, absent in this sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SnapshotChannel, validateFrame } from './snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const HASH = 'a'.repeat(64);
const frame = (seq, extra = {}) => ({ platform: 'windows', seq, width: 1920, height: 1080, hash: HASH, capturedAt: 1000, ...extra });

test('snapshot: valid frame accepted, seq advances, hash change tracked', async () => {
  const frames = [frame(1), frame(2, { hash: 'b'.repeat(64) }), frame(3, { hash: 'b'.repeat(64) })];
  const ch = new SnapshotChannel({ now: () => 1000, transport: { send: async () => ({ ok: true, frame: frames.shift() }) } });
  assert.deepEqual(await ch.capture('dev1', 'windows'), { ok: true, seq: 1, width: 1920, height: 1080, hash: HASH, changed: true });
  assert.equal((await ch.capture('dev1', 'windows')).changed, true);
  assert.equal((await ch.capture('dev1', 'windows')).changed, false);
});

test('snapshot: stale seq / stale frame / bad shape rejected, never live', async () => {
  assert.equal(validateFrame(frame(1), { lastSeq: 1, now: 1000 }).reason, 'STALE_SEQ');
  assert.equal(validateFrame(frame(2, { capturedAt: 0 }), { now: 99999 }).reason, 'STALE_FRAME');
  assert.equal(validateFrame(frame(2, { capturedAt: 2000 }), { now: 1000 }).reason, 'STALE_FRAME');
  assert.equal(validateFrame(frame(2, { hash: 'xyz' }), { now: 1000 }).reason, 'BAD_HASH');
  assert.equal(validateFrame(frame(2, { width: 0 }), { now: 1000 }).reason, 'BAD_WIDTH');
  assert.equal(validateFrame(frame(2, { platform: 'ios' }), { now: 1000 }).reason, 'BAD_PLATFORM');
  assert.equal(validateFrame(null).reason, 'FRAME_MISSING');
  const ch = new SnapshotChannel({ now: () => 1000, transport: { send: async () => ({ ok: false, reason: 'HOST_GONE' }) } });
  assert.equal((await ch.capture('dev1', 'android')).reason, 'HOST_GONE');
  assert.equal((await ch.capture('dev1', 'ios')).reason, 'BAD_PLATFORM');
  const mismatch = new SnapshotChannel({ now: () => 1000, transport: { send: async () => ({ ok: true, frame: frame(1, { platform: 'android' }) }) } });
  assert.equal((await mismatch.capture('dev1', 'browser')).reason, 'PLATFORM_MISMATCH');
});

test('snapshot: production endpoint refused by guard', () => {
  assert.throws(() => new SnapshotChannel({ endpoint: 'https://app.qfremote.top/x', transport: { send: async () => ({}) } }), /PROD/);
});

const MODULES = ['guard.mjs', 'host-session.mjs', 'entitlement.mjs', 'ai-adapter.mjs', 'moderation.mjs', 'ops09.mjs', 'snapshot.mjs'];
test('tdz: k2-prep modules load in fresh processes in rotated import orders', () => {
  for (let rot = 0; rot < MODULES.length; rot++) {
    const order = [...MODULES.slice(rot), ...MODULES.slice(0, rot)];
    const code = order.map(m => `await import(${JSON.stringify(path.join(HERE, m))});`).join('\n') + '\nconsole.log("loaded");';
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    assert.equal(out.trim(), 'loaded', `rotation ${rot}`);
  }
});

test('tdz: server k2-wiring requires cleanly and exports only the factory', () => {
  const code = `const m = require(${JSON.stringify(path.join(ROOT, 'server/k2-wiring'))});` +
    'if (typeof m.createK2Wiring !== "function" || Object.keys(m).length !== 1) process.exit(3); console.log("ok");';
  assert.equal(execFileSync(process.execPath, ['-e', code], { encoding: 'utf8' }).trim(), 'ok');
});
