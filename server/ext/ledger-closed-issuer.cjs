'use strict';
// G4 注册台账 closed 行签发 + 校验一对（批 4 入树）。
// clear-registration 只认注入端口，G1/G2 未定版生产未注入、默认拒绝，未部署；密钥只由调用方注入（测试夹具生成），本文件不读真密钥。
// 消费者契约对齐审计候选 license-core.purgeRegistrationLedger：
//   verifyClosedRegistrationRows({account, subject}) -> {account, subject, rows:[{bucket,key,at}]}
// 本骨架把该函数的实现拆成：账号权威确认围栏+代次 -> 签发 HMAC attestation ->
// 校验（验签/aud/exp/jti 单次/行集哈希/代次）-> 返回消费者要的 approval 形状。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const AUD = 'registration-ledger-close';
const BUCKETS = new Set(['byDevice', 'byIp']);
const MAX_TTL_MS = 300_000;

function fail(code) { const e = new Error(code); e.code = code; return e; }
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function unb64u(s) { return Buffer.from(String(s), 'base64url'); }

// 行集规范化：只认 byDevice/byIp、key 非空字符串、at 安全整数；排序后哈希。
// 任一行形状不对直接抛错（诚实失败，不静默丢行）。
function canonicalRows(rows) {
  if (!Array.isArray(rows)) throw fail('LEDGER_ROWS_INVALID');
  const seen = new Set();
  const out = rows.map(r => {
    if (!r || !BUCKETS.has(r.bucket) || typeof r.key !== 'string' || !r.key ||
        !Number.isSafeInteger(r.at)) throw fail('LEDGER_ROWS_INVALID');
    const id = r.bucket + '\0' + r.key + '\0' + r.at;
    if (seen.has(id)) throw fail('LEDGER_ROWS_DUPLICATE');
    seen.add(id);
    return { bucket: r.bucket, key: r.key, at: r.at };
  });
  out.sort((a, b) => a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1
    : a.key < b.key ? -1 : a.key > b.key ? 1 : a.at - b.at);
  return out;
}
function rowsHash(rows) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalRows(rows))).digest('hex');
}
// 从台账快照枚举某账号精确行集（与消费者 actual 的算法一致：username===account）。
function enumerateRows(regLedger, account) {
  const rows = [];
  for (const bucket of ['byDevice', 'byIp']) {
    for (const [key, row] of Object.entries(regLedger?.[bucket] || {})) {
      if (row?.username === account) rows.push({ bucket, key, at: row.at });
    }
  }
  return canonicalRows(rows);
}

// jti 单次消费登记：内存版 + 可选落盘版（0600、原子写、按 exp 清理）。
function createJtiStore(file) {
  let used = new Map(); // jti -> exp
  if (file && fs.existsSync(file)) {
    try { used = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); }
    catch { throw fail('LEDGER_JTI_STORE_CORRUPT'); } // 坏登记不静默清空（防重放复活）
  }
  function persist() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(used)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  return {
    // 原子语义（单进程内同步）：已用返回 false，未用登记后返回 true。
    consume(jti, exp, now) {
      for (const [k, v] of used) if (v <= now) used.delete(k);
      if (used.has(jti)) return false;
      used.set(jti, exp); persist(); return true;
    },
    has(jti) { return used.has(jti); },
  };
}

// resolveSubject(account) -> {subject, fenced, operationId} | null
//   G2 subject 未定版前的预留接口：subject 是不透明字符串，权威归属定版后只换实现不换契约。
//   解析不到/未围栏一律 fail-closed，绝不退回 username-only。
function createLedgerClosedIssuer({ key, resolveSubject, now = () => Date.now(), ttlMs = 120_000 } = {}) {
  if (!key || (typeof key !== 'string' && !Buffer.isBuffer(key)) || key.length < 32)
    throw fail('LEDGER_KEY_UNAVAILABLE');
  if (typeof resolveSubject !== 'function') throw fail('LEDGER_AUTHORITY_UNAVAILABLE');
  if (!(ttlMs > 0) || ttlMs > MAX_TTL_MS) throw fail('LEDGER_TTL_INVALID');
  const cache = new Map(); // operationId\0rowsHash -> {token, exp, jti} 幂等重签
  function issue({ account, subject, operationId, rows } = {}) {
    if (typeof account !== 'string' || !account || typeof subject !== 'string' || !subject ||
        typeof operationId !== 'string' || !operationId) throw fail('LEDGER_ISSUE_INVALID');
    const auth = resolveSubject(account);
    if (!auth || typeof auth.subject !== 'string' || !auth.subject)
      throw fail('LEDGER_AUTHORITY_UNAVAILABLE');
    if (auth.fenced !== true || auth.operationId !== operationId)
      throw fail('LEDGER_NOT_FENCED');
    if (auth.subject !== subject) throw fail('LEDGER_SUBJECT_MISMATCH');
    const hash = rowsHash(rows);
    const t = now();
    const ck = operationId + '\0' + account + '\0' + subject + '\0' + hash;
    const hit = cache.get(ck);
    if (hit && hit.exp > t) return { token: hit.token, jti: hit.jti, exp: hit.exp, rowsHash: hash, reissued: true };
    const payload = { aud: AUD, account, subject, operationId, rowsHash: hash,
      rowCount: canonicalRows(rows).length, iat: t, exp: t + ttlMs,
      jti: crypto.randomBytes(16).toString('hex') };
    const body = 'v1.' + b64u(JSON.stringify(payload));
    const sig = crypto.createHmac('sha256', key).update(body).digest();
    const token = body + '.' + b64u(sig);
    cache.set(ck, { token, exp: payload.exp, jti: payload.jti });
    return { token, jti: payload.jti, exp: payload.exp, rowsHash: hash, reissued: false };
  }
  return { issue };
}

function createLedgerClosedVerifier({ key, previousKey = null, jtiStore, now = () => Date.now() } = {}) {
  if (!key || key.length < 32) throw fail('LEDGER_KEY_UNAVAILABLE');
  const store = jtiStore || createJtiStore(null);
  // expected: {account, subject, operationId, rows} rows 为校验时从台账快照枚举的实际行集。
  // 成功返回消费者 approval 形状 {account, subject, rows}；失败抛带 code 的错，不降级。
  function verify(token, expected = {}) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') throw fail('LEDGER_TOKEN_INVALID');
    const body = parts[0] + '.' + parts[1];
    const sig = unb64u(parts[2]);
    const ok = [key, previousKey].filter(Boolean).some(k => {
      const want = crypto.createHmac('sha256', k).update(body).digest();
      return sig.length === want.length && crypto.timingSafeEqual(sig, want);
    });
    if (!ok) throw fail('LEDGER_SIGNATURE_INVALID');
    let p; try { p = JSON.parse(unb64u(parts[1]).toString('utf8')); }
    catch { throw fail('LEDGER_TOKEN_INVALID'); }
    const t = now();
    if (p.aud !== AUD) throw fail('LEDGER_AUD_MISMATCH');
    if (!Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp) ||
        p.exp <= p.iat || p.exp - p.iat > MAX_TTL_MS || p.iat > t) throw fail('LEDGER_TOKEN_INVALID');
    if (p.exp <= t) throw fail('LEDGER_TOKEN_EXPIRED');
    if (p.account !== expected.account) throw fail('LEDGER_ACCOUNT_MISMATCH');
    if (p.subject !== expected.subject) throw fail('LEDGER_SUBJECT_MISMATCH');
    if (p.operationId !== expected.operationId) throw fail('LEDGER_OPERATION_MISMATCH');
    const rows = canonicalRows(expected.rows);
    if (p.rowCount !== rows.length || p.rowsHash !== rowsHash(rows))
      throw fail('LEDGER_ROWS_MISMATCH');
    if (typeof p.jti !== 'string' || !p.jti || !store.consume(p.jti, p.exp, t))
      throw fail('LEDGER_TOKEN_REPLAYED');
    return { account: p.account, subject: p.subject, rows };
  }
  return { verify };
}

// 适配消费者：把签发+校验组装成 verifyClosedRegistrationRows({account,subject})。
// operationId 与台账快照由注销清单 journal 侧在组装时绑定（见 G4.md §4）；
// 任一步失败抛错，消费者 catch 后返回 {ok:false,noEffect:true}，不删任何行。
function adaptVerifyClosedRegistrationRows({ issuer, verifier, operationId, readLedger }) {
  return ({ account, subject }) => {
    const rows = enumerateRows(readLedger(), account);
    const { token } = issuer.issue({ account, subject, operationId, rows });
    return verifier.verify(token, { account, subject, operationId, rows });
  };
}

module.exports = { AUD, canonicalRows, rowsHash, enumerateRows, createJtiStore,
  createLedgerClosedIssuer, createLedgerClosedVerifier, adaptVerifyClosedRegistrationRows };
