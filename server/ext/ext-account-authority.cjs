'use strict';
/*
 * ext 侧账号权威（G2 确认口径 2027-01-02，隔离候选，未部署、armed 关）。
 * subject（注册代次）权威归 ext/LEA，不在 MC 内建删除；fence-account /
 * delete-account 在 ext 侧做持久围栏与账号关闭：
 *  - register(username) 签发不可复用 subject（同名重注册必为新代次）；
 *  - fence({username,subject,operationId}) 持久围栏：围栏后 resolve
 *    报 fenced，登录/发钥/写入路径据 isFenced 拒绝（路径接线另案，
 *    本模块只提供权威记录与判定，不冒充路径已拦截）；
 *  - deleteAccount(...) 须先围栏且 operationId 一致：删活跃记录，
 *    只留 subject 哈希墓碑（审计哈希口径），同名可重注册新代次；
 *  - 存量账号无 subject 记录时 resolve=null，fence/delete fail-closed
 *    拒绝（SUBJECT_UNKNOWN），绝不以 username 冒充 subject。存量
 *    backfill 迁移口径未定前，生产组装默认不注入本端口。
 * 存储：单 JSON 文件、严格读（坏仓拒绝不覆盖）、原子写 0600。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const USER_RE = /^[a-z0-9][a-z0-9._@-]{0,79}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const norm = (u) => String(u || '').trim().toLowerCase();

function createExtAccountAuthority({ dataDir, now } = {}) {
  if (!dataDir) throw new Error('dataDir required');
  const clock = typeof now === 'function' ? now : Date.now;
  const file = path.join(dataDir, 'ext-account-authority.json');

  function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e.code === 'ENOENT') return { value: { version: 1, accounts: {}, tombstones: {} } };
      return { error: 'AUTHORITY_STORE_UNAVAILABLE' };
    }
    try {
      const v = JSON.parse(raw);
      if (!isObj(v) || v.version !== 1 || !isObj(v.accounts) || !isObj(v.tombstones)) {
        return { error: 'AUTHORITY_STORE_UNAVAILABLE' };
      }
      return { value: v };
    } catch { return { error: 'AUTHORITY_STORE_UNAVAILABLE' }; }
  }
  function save(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const fail = (code) => ({ ok: false, code, noEffect: true });

  function register(username) {
    const u = norm(username);
    if (!USER_RE.test(u)) return fail('BAD_USERNAME');
    const loaded = load();
    if (loaded.error) return fail(loaded.error);
    const state = loaded.value;
    const existing = state.accounts[u];
    if (existing) return { ok: true, username: u, subject: existing.subject, duplicated: true };
    const subject = 'sub_' + crypto.randomUUID();
    state.accounts[u] = { subject, registeredAt: clock(), fenced: null };
    try { save(state); } catch { return fail('AUTHORITY_WRITE_FAILED'); }
    return { ok: true, username: u, subject, duplicated: false };
  }

  // resolveSubject 契约（G4 签发/G1 断言共用）：无记录回 null，不猜。
  function resolve(username) {
    const u = norm(username);
    const loaded = load();
    if (loaded.error) return null;
    const rec = loaded.value.accounts[u];
    if (!rec) return null;
    return {
      username: u,
      subject: rec.subject,
      fenced: !!rec.fenced,
      operationId: rec.fenced ? rec.fenced.operationId : null,
    };
  }
  function isFenced(username) {
    const loaded = load();
    if (loaded.error) return true; // 权威仓损坏 fail-closed
    const rec = loaded.value.accounts[norm(username)];
    return !!(rec && rec.fenced);
  }

  function fence({ username, subject, operationId } = {}) {
    const u = norm(username);
    if (!USER_RE.test(u) || !subject || !operationId) return fail('SUBJECT_AND_OPERATION_REQUIRED');
    const loaded = load();
    if (loaded.error) return fail(loaded.error);
    const state = loaded.value;
    const rec = state.accounts[u];
    if (!rec) return fail('SUBJECT_UNKNOWN');
    if (rec.subject !== subject) return fail('SUBJECT_MISMATCH');
    if (rec.fenced) {
      if (rec.fenced.operationId !== operationId) return fail('FENCE_OPERATION_MISMATCH');
      return { ok: true, code: 'ACCOUNT_FENCED', duplicated: true, subjectHash: sha256(subject) };
    }
    rec.fenced = { operationId, at: clock() };
    try { save(state); } catch { return fail('AUTHORITY_WRITE_FAILED'); }
    // 回读确认围栏落盘，读不到不报成功。
    const after = resolve(u);
    if (!after || !after.fenced || after.operationId !== operationId) {
      return { ok: false, code: 'FENCE_VERIFY_FAILED', noEffect: false };
    }
    return { ok: true, code: 'ACCOUNT_FENCED', duplicated: false, subjectHash: sha256(subject) };
  }

  function deleteAccount({ username, subject, operationId } = {}) {
    const u = norm(username);
    if (!USER_RE.test(u) || !subject || !operationId) return fail('SUBJECT_AND_OPERATION_REQUIRED');
    const loaded = load();
    if (loaded.error) return fail(loaded.error);
    const state = loaded.value;
    const subjectHash = sha256(subject);
    const tomb = state.tombstones[subjectHash];
    if (tomb) {
      // 同代次已删：同 operation 幂等空转；换 operation 说明 journal
      // 重复发起，仍安全空转并标明原 operation，不误删新代次。
      return { ok: true, code: 'ACCOUNT_DELETED', duplicated: true,
        operationId: tomb.operationId, subjectHash };
    }
    const rec = state.accounts[u];
    if (!rec) return fail('SUBJECT_UNKNOWN');
    if (rec.subject !== subject) return fail('SUBJECT_MISMATCH');
    if (!rec.fenced || rec.fenced.operationId !== operationId) return fail('NOT_FENCED');
    delete state.accounts[u];
    state.tombstones[subjectHash] = { operationId, deletedAt: clock() };
    try { save(state); } catch { return fail('AUTHORITY_WRITE_FAILED'); }
    const after = resolve(u);
    if (after && after.subject === subject) {
      return { ok: false, code: 'DELETE_VERIFY_FAILED', noEffect: false };
    }
    return { ok: true, code: 'ACCOUNT_DELETED', duplicated: false, subjectHash };
  }

  return { register, resolve, isFenced, fence, deleteAccount };
}

module.exports = { createExtAccountAuthority };
