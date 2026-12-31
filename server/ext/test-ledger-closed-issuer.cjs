'use strict';
// G4 骨架自测：临时目录/内存夹具，密钥测试生成，不碰真密钥/仓库/现网。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { enumerateRows, createJtiStore, createLedgerClosedIssuer,
  createLedgerClosedVerifier, adaptVerifyClosedRegistrationRows } = require('./ledger-closed-issuer.cjs');

const T0 = Date.parse('2026-12-30T00:00:00Z');
function fixture(t, { ttlMs = 120_000, fileJti = false } = {}) {
  let clock = T0;
  const key = crypto.randomBytes(32); // 测试夹具密钥
  const ledger = { byDevice: { 'device-alice': { username: 'alice123', at: T0 - 1000 },
                               'device-bob': { username: 'bob12345', at: T0 - 1000 } },
                   byIp: { '8.8.8.8': { username: 'alice123', at: T0 - 1000 },
                           '1.1.1.1': { username: 'bob12345', at: T0 - 1000 } } };
  const authority = { alice123: { subject: 'registration-old', fenced: true, operationId: 'op-1' } };
  const issuer = createLedgerClosedIssuer({ key, ttlMs, now: () => clock,
    resolveSubject: a => authority[a] || null });
  let jtiFile = null;
  if (fileJti) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g4-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    jtiFile = path.join(dir, 'jti.json'); }
  const verifier = createLedgerClosedVerifier({ key, now: () => clock,
    jtiStore: createJtiStore(jtiFile) });
  const rows = enumerateRows(ledger, 'alice123');
  const base = { account: 'alice123', subject: 'registration-old', operationId: 'op-1', rows };
  return { key, ledger, authority, issuer, verifier, rows, base, jtiFile,
    setClock: v => { clock = v; } };
}
const code = fn => { try { fn(); } catch (e) { return e.code; } return 'NO_THROW'; };

test('正常签发校验通过，返回消费者 approval 形状且只含本人行', t => {
  const f = fixture(t); assert.equal(f.rows.length, 2);
  const { token } = f.issuer.issue(f.base);
  const approval = f.verifier.verify(token, f.base);
  assert.equal(approval.account, 'alice123');
  assert.equal(approval.subject, 'registration-old');
  assert.deepEqual(approval.rows, f.rows);
});

test('行集篡改拒绝：改 at / 增行 / 重复行 / 换他人行', t => {
  const f = fixture(t); const { token } = f.issuer.issue(f.base);
  assert.equal(code(() => f.verifier.verify(token,
    { ...f.base, rows: f.rows.map(r => ({ ...r, at: r.at - 1 })) })), 'LEDGER_ROWS_MISMATCH');
  assert.equal(code(() => f.verifier.verify(token,
    { ...f.base, rows: [...f.rows, { bucket: 'byIp', key: '9.9.9.9', at: T0 }] })), 'LEDGER_ROWS_MISMATCH');
  assert.equal(code(() => f.verifier.verify(token,
    { ...f.base, rows: [f.rows[0], f.rows[0]] })), 'LEDGER_ROWS_DUPLICATE');
  // 篡改 payload 本体（换 rowsHash 不重签）验签拒绝
  const [v, p, s] = token.split('.');
  const forged = v + '.' + Buffer.from(JSON.stringify(
    { ...JSON.parse(Buffer.from(p, 'base64url')), rowCount: 0 })).toString('base64url') + '.' + s;
  assert.equal(code(() => f.verifier.verify(forged, f.base)), 'LEDGER_SIGNATURE_INVALID');
  // 上述拒绝均未消费 jti：原 token 仍可正常校验一次
  assert.equal(f.verifier.verify(token, f.base).rows.length, 2);
});

test('重放拒绝：同一 token 第二次校验（含落盘 jti 跨实例）', t => {
  const f = fixture(t, { fileJti: true }); const { token } = f.issuer.issue(f.base);
  assert.equal(f.verifier.verify(token, f.base).rows.length, 2);
  assert.equal(code(() => f.verifier.verify(token, f.base)), 'LEDGER_TOKEN_REPLAYED');
  const verifier2 = createLedgerClosedVerifier({ key: f.key, now: () => T0,
    jtiStore: createJtiStore(f.jtiFile) }); // 重启后新实例读同一登记
  assert.equal(code(() => verifier2.verify(token, f.base)), 'LEDGER_TOKEN_REPLAYED');
});

test('过期拒绝：exp 整点及之后；未过期前一毫秒通过', t => {
  const f = fixture(t); const { token, exp } = f.issuer.issue(f.base);
  f.setClock(exp); assert.equal(code(() => f.verifier.verify(token, f.base)), 'LEDGER_TOKEN_EXPIRED');
  const g = fixture(t); const issued = g.issuer.issue(g.base);
  g.setClock(issued.exp - 1);
  assert.equal(g.verifier.verify(issued.token, g.base).rows.length, 2);
});

test('代次不匹配拒绝：签发侧与校验侧双向；未围栏/无权威 fail-closed', t => {
  const f = fixture(t);
  assert.equal(code(() => f.issuer.issue({ ...f.base, subject: 'registration-new' })),
    'LEDGER_SUBJECT_MISMATCH');
  const { token } = f.issuer.issue(f.base);
  assert.equal(code(() => f.verifier.verify(token, { ...f.base, subject: 'registration-new' })),
    'LEDGER_SUBJECT_MISMATCH');
  assert.equal(code(() => f.verifier.verify(token, { ...f.base, operationId: 'op-2' })),
    'LEDGER_OPERATION_MISMATCH');
  f.authority.alice123.fenced = false;
  assert.equal(code(() => f.issuer.issue({ ...f.base, operationId: 'op-1' })), 'LEDGER_NOT_FENCED');
  assert.equal(code(() => f.issuer.issue({ ...f.base, account: 'nobody' })),
    'LEDGER_AUTHORITY_UNAVAILABLE');
});

test('幂等重签：同 operationId+行集未过期返回同一 token/jti；行集变化才新签', t => {
  const f = fixture(t);
  const a = f.issuer.issue(f.base), b = f.issuer.issue(f.base);
  assert.equal(a.token, b.token); assert.equal(a.jti, b.jti); assert.equal(b.reissued, true);
  const c = f.issuer.issue({ ...f.base, rows: [] }); // 清理后空行集：新 token
  assert.notEqual(c.token, a.token);
  assert.equal(f.verifier.verify(c.token, { ...f.base, rows: [] }).rows.length, 0);
});

test('适配消费者契约：verifyClosedRegistrationRows({account,subject}) 全链与失败抛错', t => {
  const f = fixture(t);
  const verifyClosedRegistrationRows = adaptVerifyClosedRegistrationRows({
    issuer: f.issuer, verifier: f.verifier, operationId: 'op-1', readLedger: () => f.ledger });
  const approval = verifyClosedRegistrationRows({ account: 'alice123', subject: 'registration-old' });
  assert.equal(approval.rows.length, 2); // 消费者据此精确删 2 行，他人行不在集内
  assert.ok(!approval.rows.some(r => r.key.includes('bob') || r.key === '1.1.1.1'));
  assert.equal(code(() => verifyClosedRegistrationRows(
    { account: 'alice123', subject: 'registration-new' })), 'LEDGER_SUBJECT_MISMATCH');
  assert.equal(code(() => verifyClosedRegistrationRows(
    { account: 'bob12345', subject: 'registration-old' })), 'LEDGER_AUTHORITY_UNAVAILABLE');
});

test('错密钥与 aud 隔离：另一把钥签的 token 拒绝', t => {
  const f = fixture(t);
  const other = createLedgerClosedIssuer({ key: crypto.randomBytes(32), now: () => T0,
    resolveSubject: () => ({ subject: 'registration-old', fenced: true, operationId: 'op-1' }) });
  const { token } = other.issue(f.base);
  assert.equal(code(() => f.verifier.verify(token, f.base)), 'LEDGER_SIGNATURE_INVALID');
});
