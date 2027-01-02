'use strict';
/* 五门 step-unavailable 隔离接线自测（2027-01-02 确认口径）。
 * 全部合成夹具/临时目录，不碰生产、不武装 armed。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createDeleteSteps } = require('./account-delete-steps.cjs');
const { createExtAccountAuthority } = require('./ext-account-authority.cjs');
const wiring = require('./deletion-steps-wiring.cjs');
const { GOVERNANCE_18, AUTHORITY_GAPS, armedPrechecks } = require('./deletion-wiring.cjs');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate5-steps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const CTX = { subject: 'sub_test', operationId: 'op-1' };

test('governance table is 19 items with device-fingerprint, no authority gaps', () => {
  assert.equal(GOVERNANCE_18.length, 19);
  assert.equal(GOVERNANCE_18.filter((i) => i.kind === 'purge').length, 17);
  assert.ok(GOVERNANCE_18.some((i) => i.id === 'device-fingerprint'));
  assert.deepEqual(AUTHORITY_GAPS, []);
  const { DELETION_CHECKLIST } = require('./account-selfservice-core');
  const purgeIds = DELETION_CHECKLIST.filter((s) => s.kind === 'purge').map((s) => s.id);
  assert.deepEqual(purgeIds,
    GOVERNANCE_18.filter((i) => i.kind === 'purge').map((i) => i.id));
});

test('default assembly: all 11 formerly-unavailable steps stay unavailable', async () => {
  const steps = createDeleteSteps(() => ({}));
  for (const id of ['fence-account', 'revoke-automation', 'unbind-devices',
    'void-entitlements', 'delete-theme', 'delete-unattributed-feedback',
    'clear-registration', 'clear-freeze-bans', 'detach-retained',
    'delete-social', 'delete-account', 'device-fingerprint']) {
    assert.equal(steps[id].available(), false, id);
    const out = await steps[id]('alice', CTX);
    assert.equal(out.ok, false, id);
    assert.equal(out.noEffect, true, id);
  }
  assert.equal((await steps['delete-account']('alice', CTX)).code, 'BAN_REFUSED');
  assert.equal((await steps['unbind-devices']('alice', CTX)).code, 'DEVICE_CLOSE_UNAVAILABLE');
  assert.equal((await steps['void-entitlements']('alice', CTX)).code, 'ENTITLEMENT_CLOSE_UNAVAILABLE');
});

test('G2 ext authority: fence/delete/re-register new generation, unknown subject refused', async (t) => {
  const authority = createExtAccountAuthority({ dataDir: tmp(t) });
  const steps = createDeleteSteps(() => ({ accountAuthority: authority }));
  // 存量无 subject：fail-closed，不以 username 冒充
  assert.equal(steps['fence-account'].available(), true);
  assert.equal((await steps['fence-account']('ghost', CTX)).code, 'SUBJECT_UNKNOWN');
  const reg = authority.register('alice');
  assert.equal(reg.ok, true);
  const ctx = { subject: reg.subject, operationId: 'op-1' };
  assert.equal((await steps['delete-account']('alice', ctx)).code, 'NOT_FENCED');
  assert.equal((await steps['fence-account']('alice',
    { subject: 'sub_other', operationId: 'op-1' })).code, 'SUBJECT_MISMATCH');
  assert.equal((await steps['fence-account']('alice', ctx)).ok, true);
  assert.equal(authority.isFenced('alice'), true);
  assert.equal((await steps['fence-account']('alice', ctx)).duplicated, true);
  assert.equal((await steps['delete-account']('alice', ctx)).ok, true);
  assert.equal(authority.resolve('alice'), null);
  assert.equal((await steps['delete-account']('alice', ctx)).duplicated, true);
  const reg2 = authority.register('alice');
  assert.notEqual(reg2.subject, reg.subject);
  assert.equal(authority.isFenced('alice'), false);
});

test('revoke-automation: grant+keys+tickets revoked with readback; partial port unavailable', async () => {
  let grant = true;
  let keys = [{ key_id: 'k1', status: 'active' }, { key_id: 'k2', status: 'revoked' }];
  let tickets = 2;
  const leaCore = {
    revokeGrant: () => { if (!grant) return { ok: false, code: 'NOT_FOUND' }; grant = false; return { ok: true }; },
    revokeAllKeys: () => {
      const n = keys.filter((k) => k.status === 'active').length;
      keys = keys.map((k) => ({ ...k, status: 'revoked' }));
      return { ok: true, revoked_count: n };
    },
    voidReconnectTickets: () => { const n = tickets; tickets = 0; return { ok: true, voided_count: n }; },
    hasGrant: () => grant,
    listKeys: () => keys,
  };
  const steps = createDeleteSteps(() => ({ leaCore }));
  assert.equal(steps['revoke-automation'].available(), true);
  const out = await steps['revoke-automation']('alice', CTX);
  assert.equal(out.ok, true);
  assert.equal(out.revokedKeys, 1);
  assert.equal(out.remaining, 0);
  assert.equal((await steps['revoke-automation']('alice', CTX)).ok, true); // 幂等
  const partial = createDeleteSteps(() => ({
    leaCore: { voidReconnectTickets: leaCore.voidReconnectTickets },
  }));
  assert.equal(partial['revoke-automation'].available(), false);
});

test('G7 unattributed feedback: only verified-identity copies deleted, rest retained+disclosed', async (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'feedback.jsonl');
  const rows = [
    { id: '1', contact: 'alice@example.invalid', content: 'mine' },
    { id: '2', contact: 'bob@example.invalid', content: 'his' },
    { id: '3', contact: '', content: 'anon' },
    { id: '4', contact: 'alice', content: 'also mine' },
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const port = wiring.createUnattributedFeedbackPurge({
    file, verifiedIdentities: () => ['alice', 'alice@example.invalid'],
  });
  const steps = createDeleteSteps(() => ({ unattributedFeedback: port }));
  assert.equal(steps['delete-unattributed-feedback'].available(), true);
  const out = await steps['delete-unattributed-feedback']('alice', CTX);
  assert.equal(out.ok, true);
  assert.equal(out.removed, 2);
  assert.equal(out.retainedUnattributed, 2);
  assert.equal(out.relayedCopiesRetainedAnonymized, true);
  const kept = fs.readFileSync(file, 'utf8').trim().split('\n')
    .map((l) => JSON.parse(l).id);
  assert.deepEqual(kept, ['2', '3']);
  // 坏行 fail-closed 不覆盖
  fs.writeFileSync(file, '{"id":"1","contact":"alice"}\nnot-json\n');
  const bad = await steps['delete-unattributed-feedback']('alice', CTX);
  assert.equal(bad.ok, false);
  assert.match(fs.readFileSync(file, 'utf8'), /not-json/);
});

test('device-fingerprint: five ports required, shared retained counted', async () => {
  const mk = (removed, retained) => ({
    purgeAccount: async () => ({ ok: true, removed, retained }),
  });
  const ports = Object.fromEntries(
    wiring.FINGERPRINT_PORT_IDS.map((id, i) => [id, mk(1, i)]));
  const fp = wiring.createFingerprintPurge(ports);
  const steps = createDeleteSteps(() => ({ fingerprintPurge: fp }));
  assert.equal(steps['device-fingerprint'].available(), true);
  const out = await steps['device-fingerprint']('alice', CTX);
  assert.equal(out.ok, true);
  assert.equal(out.removed, 5);
  assert.equal(out.retained, 10);
  const missing = { ...ports };
  delete missing['console-nodes'];
  assert.equal(wiring.createFingerprintPurge(missing), null);
});

test('G4 clear-registration: ext-issued exact rows purge via real license consumer', async (t) => {
  const dir = tmp(t);
  const authority = createExtAccountAuthority({ dataDir: dir });
  const reg = authority.register('alice');
  authority.register('bob');
  let licRef = null;
  const built = wiring.buildLedgerWiring({
    key: crypto.randomBytes(32).toString('hex'),
    authority, getLic: () => licRef,
    jtiFile: path.join(dir, 'jti.json'),
  });
  assert.ok(built);
  const { createLicenseCore } = require('./license-core');
  const licDir = path.join(dir, 'lic');
  fs.mkdirSync(licDir);
  licRef = createLicenseCore({
    dir: licDir, allowEmptyState: true,
    mirrorFile: path.join(licDir, 'mirror'),
    verifyClosedRegistrationRows: built.verifyClosedRegistrationRows,
  });
  const now = Date.now();
  licRef.registerSuccess('alice', 'device-alice', '8.8.8.8', now);
  licRef.registerSuccess('bob', 'device-bob', '1.1.1.1', now);
  const steps = createDeleteSteps(() => ({
    accountAuthority: authority,
    registrationLedgerPurge: built.registrationLedgerPurge,
  }));
  const ctx = { subject: reg.subject, operationId: 'op-1' };
  // 未围栏拒绝零副作用
  assert.equal((await steps['clear-registration']('alice', ctx)).ok, false);
  assert.equal((await steps['fence-account']('alice', ctx)).ok, true);
  assert.equal(steps['clear-registration'].available(), true);
  const out = await steps['clear-registration']('alice', ctx);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(out.removed >= 1);
  const ledger = licRef.state().regLedger;
  const remaining = [...Object.values(ledger.byDevice), ...Object.values(ledger.byIp)];
  assert.ok(remaining.every((r) => r.username !== 'alice'));
  assert.ok(remaining.some((r) => r.username === 'bob'));
  // 幂等重跑
  assert.equal((await steps['clear-registration']('alice', ctx)).ok, true);
});

test('G3 unbind/void share license-close transaction on fixture; points zeroed', async (t) => {
  const dir = tmp(t);
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    version: 1,
    accounts: {
      alice: { username: 'alice', subject: 'subj-alice', proUntil: Date.now() + 86400000,
        proActive: true, proGrants: [{ id: 'g1', days: 30 }], permanentPro: null },
      bob: { username: 'bob', subject: 'subj-bob', proGrants: [] },
    },
    keys: { k1: { id: 'k1', username: 'alice', slots: { pc: [sha('d1')], mobile: null } } },
    keyStrHashes: {}, bans: [], orders: {}, grantsByOrder: {},
    deviceAccounts: { [sha('shared')]: { accounts: ['alice', 'bob'], banned: false } },
    regLedger: { byDevice: {}, byIp: {} }, bindAbuse: {}, transfers: [],
  }));
  fs.writeFileSync(path.join(dir, 'points.json'), JSON.stringify({
    users: { alice: { earn: { balance: 900 }, welfarePending: { id: 'w1' } }, bob: { score: 1 } },
    devices: { alice: 'shared', bob: 'shared' }, deviceDays: { shared: { total: 5 } },
  }));
  const ports = wiring.buildStepPorts({
    env: { QFEXT_LICENSE_CLOSE_DIR: dir }, dataDir: dir,
  });
  const steps = createDeleteSteps(() => ports);
  const ctx = { subject: 'subj-alice', operationId: 'op-1' };
  assert.equal(steps['unbind-devices'].available(), true);
  const unbind = await steps['unbind-devices']('alice', ctx);
  assert.equal(unbind.ok, true, JSON.stringify(unbind));
  assert.equal(unbind.counts.pointsVoided, 900);
  assert.equal(unbind.counts.welfarePendingVoided, 1);
  const voided = await steps['void-entitlements']('alice', ctx);
  assert.equal(voided.ok, true);
  assert.equal(voided.duplicated, true);
  const points = JSON.parse(fs.readFileSync(path.join(dir, 'points.json'), 'utf8'));
  assert.equal(points.users.alice, undefined);
  assert.ok(points.users.bob);
  assert.equal(points.deviceDays.shared.total, 5);
});

test('G5/G6/G8 fixture ports wired via buildStepPorts switches', async (t) => {
  const dir = tmp(t);
  // theme
  fs.writeFileSync(path.join(dir, 'theme.json'),
    JSON.stringify({ users: { alice: { name: 'x' }, bob: { name: 'y' } } }));
  const ports = wiring.buildStepPorts({
    env: { QFEXT_THEME_DELETE: '1' }, dataDir: dir,
  });
  const steps = createDeleteSteps(() => ports);
  assert.equal(steps['delete-theme'].available(), true);
  assert.equal((await steps['delete-theme']('alice', CTX)).ok, true);
  const theme = JSON.parse(fs.readFileSync(path.join(dir, 'theme.json'), 'utf8'));
  assert.equal(theme.users.alice, undefined);
  assert.ok(theme.users.bob);
  // 开关关 = 端口不存在
  const off = wiring.buildStepPorts({ env: {}, dataDir: dir });
  assert.equal(off.themePurge, undefined);
  assert.equal(off.accountAuthority, undefined);
  assert.equal(off.registrationLedgerPurge, undefined);
});

test('G1 signer + G9 clock evidence dual proof', async (t) => {
  const dir = tmp(t);
  const secret = crypto.randomBytes(32).toString('hex');
  const signer = wiring.createLoginAssertionSigner({ secret });
  const { verifyAuthAssertion, createAuthorityClock } = require('./deletion-wiring.cjs');
  const token = signer.sign({ username: 'alice', subject: 'sub_1', method: 'password' });
  const v = verifyAuthAssertion(secret, token,
    { username: 'alice', now: Date.now(), subject: 'sub_1' });
  assert.equal(v.ok, true);
  assert.equal(wiring.createLoginAssertionSigner({ secret: 'short' }), null);

  const hbFile = path.join(dir, 'clock-heartbeat.json');
  const evidence = wiring.createClockEvidence({
    heartbeatFile: hbFile, heartbeatKey: secret,
    exec: () => 'Leap status     : Normal\nSystem time     : 0.000100 seconds slow\n',
  });
  // 无心跳 = 不可信
  let clock = createAuthorityClock({ probe: () => evidence.probe() });
  assert.equal(clock.check().trusted, false);
  evidence.writeHeartbeat();
  clock = createAuthorityClock({ probe: () => evidence.probe() });
  assert.equal(clock.check().trusted, true);
  // 心跳篡改 = 不可信
  const hb = JSON.parse(fs.readFileSync(hbFile, 'utf8'));
  hb.at += 1000;
  fs.writeFileSync(hbFile, JSON.stringify(hb));
  clock = createAuthorityClock({ probe: () => evidence.probe() });
  assert.equal(clock.check().trusted, false);
});

test('armed prechecks still block by default (pin/governance/clock), steps listed', () => {
  const steps = createDeleteSteps(() => ({}));
  const pre = armedPrechecks({
    env: { QFEXT_ACCOUNT_DELETE_EXECUTE: '1' },
    steps,
    approval: null,
    clockCheck: { trusted: false, now: Date.now(), reasons: ['ntp-probe-missing'] },
    dryList: { count: 0, listHash: 'x' },
    storageAvailable: true, auditAvailable: true, lockHeld: true,
  });
  assert.equal(pre.ok, false);
  assert.ok(pre.blockers.some((b) => b.startsWith('clock-untrusted')));
  assert.ok(pre.blockers.includes('approval-missing'));
  const { checkApproval } = require('./account-delete-approval.cjs');
  assert.equal(checkApproval({ QFEXT_ACCOUNT_DELETE_EXECUTE: '1' }).code,
    'DELETE_NOT_APPROVED');
});
