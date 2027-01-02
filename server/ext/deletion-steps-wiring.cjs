'use strict';
/*
 * 五门 step-unavailable 隔离接线组装（2027-01-02 站长确认治理口径后，
 * 候选分支，未部署、armed 保持关闭、批准 pin 仍 null）。
 *
 * 本模块只做组装与缺口端口实现，不自开任何开关：每个端口都须由
 * 调用方显式注入配置（目录/密钥文件/开关）才存在；缺配置 = 端口
 * 不存在 = 对应步 available()=false 诚实拒绝。密钥只从站长侧落位
 * 的文件读（0600），不进仓、不进聊天、不读环境变量明文。
 *
 * 口径落点：
 *  G1 loginshim 签发：createLoginAssertionSigner 供 loginshim 进程在
 *     真验凭据后签发（进程内挂钩另案）；ext 侧验签已有。
 *  G2 ext 权威：ext-account-authority.cjs（fence/delete/subject）。
 *  G3 冻结独立变更：licenseClose 端口只认夹具目录注入（规格夹具），
 *     生产组装不注入——冻结模块内 closeLicenseAccount 落码另批。
 *  G4 ext 签发：buildLedgerVerifier 组 issuer+verifier，注入 lic
 *     构造 opts.verifyClosedRegistrationRows；精确行集+代次核对。
 *  G5 freeze-purge 夹具端口（统一目录）；生产分仓+单写者未解不注入。
 *  G6 theme 开关随 armed：themePurge 端口认 QFEXT_THEME_DELETE=1。
 *  G7 无归属反馈：只删 contact 与已核验身份全等的我方副本行，
 *     其余保留并计数披露；已投递邮箱副本匿名保留（不在本模块删）。
 *  G8 detach policy 定版 retain-audit（留金额/时间/标识哈希墓碑，
 *     账号解绑）；historyUnlink 夹具端口，生产分仓适配另案。
 *  G9 chronyc 探针 + 签名心跳双证（不用 timedatectl）。
 *  device-fingerprint A 真删：第 19 项，五端口齐才 available。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/* 密钥文件读取：站长侧落位，缺失/过短回 null（端口不存在）。 */
function readKeyFile(file, minLen = 32) {
  if (!file) return null;
  try {
    const v = fs.readFileSync(file, 'utf8').trim();
    return v.length >= minLen ? v : null;
  } catch { return null; }
}

/* ---------------- G1：loginshim 签发端 ----------------
 * 只有真验过凭据的 loginshim 能调 sign()；interactive/actor=self
 * 由签发端写死，调用方传不进来。密钥缺失 signer=null。 */
function createLoginAssertionSigner({ secret, now } = {}) {
  if (!secret || String(secret).length < 32) return null;
  const { signAuthAssertion } = require('./deletion-wiring.cjs');
  const clock = typeof now === 'function' ? now : Date.now;
  return {
    sign({ username, subject, method } = {}) {
      if (!username || !subject || !['password', 'passkey'].includes(method)) {
        throw new Error('login assertion claims invalid');
      }
      const iat = clock();
      return signAuthAssertion(secret, {
        username, subject, method, actor: 'self', interactive: true,
        iat, exp: iat + 120000,
      });
    },
  };
}

/* ---------------- G4：ext 签发注册台账 closed 行集 ----------------
 * 返回 { verifyClosedRegistrationRows, registrationLedgerPurge }：
 * 前者注入 lic 构造 opts（消费者 purgeRegistrationLedger 内部调用），
 * 后者是 clear-registration 步端口（调 lic 消费者并回读）。
 * 任一要件缺失（密钥/权威/lic 读口）整组回 null。 */
function buildLedgerWiring({ key, authority, getLic, jtiFile, now } = {}) {
  if (!key || String(key).length < 32) return null;
  if (!authority || typeof authority.resolve !== 'function') return null;
  if (typeof getLic !== 'function') return null;
  const {
    createLedgerClosedIssuer, createLedgerClosedVerifier,
    createJtiStore, enumerateRows,
  } = require('./ledger-closed-issuer.cjs');
  const issuer = createLedgerClosedIssuer({
    key, now,
    resolveSubject: (account) => authority.resolve(account),
  });
  const verifier = createLedgerClosedVerifier({
    key, now, jtiStore: createJtiStore(jtiFile || null),
  });
  // operationId 不在组装时绑死：每次从权威围栏记录取当前 operation，
  // 与 journal 本次处置一致才签发（issuer 内再核 fenced+operation）。
  function verifyClosedRegistrationRows({ account, subject } = {}) {
    const auth = authority.resolve(account);
    if (!auth || !auth.fenced || !auth.operationId) {
      const e = new Error('LEDGER_NOT_FENCED'); e.code = 'LEDGER_NOT_FENCED'; throw e;
    }
    const lic = getLic();
    if (!lic || typeof lic.state !== 'function') {
      const e = new Error('LEDGER_AUTHORITY_UNAVAILABLE');
      e.code = 'LEDGER_AUTHORITY_UNAVAILABLE'; throw e;
    }
    const rows = enumerateRows(lic.state().regLedger, account);
    const { token } = issuer.issue({
      account, subject, operationId: auth.operationId, rows,
    });
    return verifier.verify(token, {
      account, subject, operationId: auth.operationId, rows,
    });
  }
  async function registrationLedgerPurge({ account, subject, operationId } = {}) {
    const auth = authority.resolve(account);
    if (!auth || auth.subject !== subject || !auth.fenced ||
        auth.operationId !== operationId) {
      return { ok: false, code: 'LEDGER_NOT_FENCED', noEffect: true };
    }
    const lic = getLic();
    if (!lic || typeof lic.purgeRegistrationLedger !== 'function') {
      return { ok: false, code: 'LEDGER_CONSUMER_UNAVAILABLE', noEffect: true };
    }
    const out = lic.purgeRegistrationLedger({ account, subject });
    if (!out || out.ok !== true) {
      return { ok: false, code: 'REGISTRATION_LEDGER_REFUSED', noEffect: true };
    }
    const remaining = enumerateRows(lic.state().regLedger, account).length;
    if (remaining !== 0) {
      return { ok: false, code: 'REGISTRATION_LEDGER_RESIDUE', remaining };
    }
    return { ok: true, removed: out.removed || 0, remaining: 0 };
  }
  return { verifyClosedRegistrationRows, registrationLedgerPurge };
}

/* ---------------- G7：无归属反馈我方副本清理 ----------------
 * forum feedback.jsonl 行只有自填 contact，归属不可证明：只删
 * contact 与已核验身份（username/已核验邮箱）全等的行；其余行
 * 逐字保留并计数，绝不猜归属。已投递邮箱副本不在我方系统内，
 * 按口径匿名保留并在回执披露（relayedCopiesRetainedAnonymized）。
 * 坏行 fail-closed 整单拒绝不覆盖。 */
function createUnattributedFeedbackPurge({ file, verifiedIdentities } = {}) {
  if (!file || typeof verifiedIdentities !== 'function') return null;
  return {
    purgeUnattributed({ username, subject, operationId } = {}) {
      const u = String(username || '').trim().toLowerCase();
      if (!u || !subject || !operationId) {
        return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED', noEffect: true };
      }
      let identities;
      try {
        identities = new Set((verifiedIdentities(u) || [])
          .map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
      } catch { return { ok: false, code: 'IDENTITY_UNAVAILABLE', noEffect: true }; }
      if (!identities.size) {
        return { ok: false, code: 'IDENTITY_UNAVAILABLE', noEffect: true };
      }
      let raw;
      try { raw = fs.readFileSync(file, 'utf8'); }
      catch (e) {
        if (e.code === 'ENOENT') {
          return { ok: true, removed: 0, retainedUnattributed: 0,
            relayedCopiesRetainedAnonymized: true };
        }
        return { ok: false, code: 'FEEDBACK_STORE_UNAVAILABLE', noEffect: true };
      }
      const lines = raw.split('\n').filter((l) => l.trim());
      const kept = [];
      let removed = 0;
      for (const line of lines) {
        let row;
        try { row = JSON.parse(line); } catch {
          return { ok: false, code: 'FEEDBACK_STORE_UNAVAILABLE', noEffect: true };
        }
        const contact = String((row && row.contact) || '').trim().toLowerCase();
        if (contact && identities.has(contact)) { removed++; continue; }
        kept.push(line);
      }
      if (removed) {
        const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
        try {
          fs.writeFileSync(tmp, kept.length ? kept.join('\n') + '\n' : '', { mode: 0o600 });
          fs.renameSync(tmp, file);
        } catch { return { ok: false, code: 'FEEDBACK_WRITE_FAILED', noEffect: true }; }
      }
      return { ok: true, removed, retainedUnattributed: kept.length,
        relayedCopiesRetainedAnonymized: true };
    },
  };
}

/* ---------------- device-fingerprint A 真删（第 19 项） ----------------
 * 五处账号关联落点各一端口，齐全才组装；任一端口失败整步失败
 * （已删端口幂等，重跑收尾）。共享/改绑保留他人由各端口语义
 * 保证并回 retained 计数，本组装不替端口下结论。 */
const FINGERPRINT_PORT_IDS = [
  'license-device-accounts', 'registration-ledger-device',
  'points-device', 'lea-bindings', 'console-nodes',
];
function createFingerprintPurge(ports) {
  if (!ports || typeof ports !== 'object') return null;
  for (const id of FINGERPRINT_PORT_IDS) {
    if (!ports[id] || typeof ports[id].purgeAccount !== 'function') return null;
  }
  return {
    async purgeFingerprint({ username, subject, operationId } = {}) {
      if (!username || !subject || !operationId) {
        return { ok: false, code: 'SUBJECT_AND_OPERATION_REQUIRED', noEffect: true };
      }
      const perPort = {};
      let removed = 0;
      let retained = 0;
      for (const id of FINGERPRINT_PORT_IDS) {
        const out = await ports[id].purgeAccount(username, { subject, operationId });
        if (!out || out.ok !== true) {
          return { ok: false, code: (out && out.code) || 'FINGERPRINT_PORT_FAILED',
            failedPort: id, perPort };
        }
        perPort[id] = { removed: out.removed || 0, retained: out.retained || 0 };
        removed += out.removed || 0;
        retained += out.retained || 0;
      }
      return { ok: true, removed, retained, perPort };
    },
  };
}

/* ---------------- G9：chronyc 探针 + 签名心跳双证 ----------------
 * probe() 给 deletion-wiring.createAuthorityClock 用：chronyc
 * tracking 解析（Leap Normal + 偏移）且签名心跳新鲜且验签通过，
 * 两证齐才 synchronized。心跳由周期任务 writeHeartbeat 落盘
 * （HMAC 绑墙钟+单调纪元），重启后墙钟错误时心跳年龄/验签
 * 任一不符即不可信。exec 注入供隔离测试，生产默认 chronyc。 */
function createClockEvidence({ heartbeatFile, heartbeatKey, exec, now, maxHeartbeatAgeMs } = {}) {
  if (!heartbeatFile || !heartbeatKey || String(heartbeatKey).length < 32) return null;
  const clock = typeof now === 'function' ? now : Date.now;
  const maxAge = maxHeartbeatAgeMs ?? 10 * 60 * 1000;
  const run = typeof exec === 'function' ? exec : () => {
    return require('node:child_process')
      .execFileSync('chronyc', ['tracking'], { timeout: 5000 }).toString('utf8');
  };
  function sign(at) {
    return crypto.createHmac('sha256', heartbeatKey)
      .update('qf-clock-heartbeat:' + at).digest('hex');
  }
  function writeHeartbeat() {
    const at = clock();
    const body = JSON.stringify({ at, sig: sign(at) });
    fs.mkdirSync(path.dirname(heartbeatFile), { recursive: true });
    const tmp = heartbeatFile + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, heartbeatFile);
    return { at };
  }
  function heartbeatOk(wall) {
    let v;
    try { v = JSON.parse(fs.readFileSync(heartbeatFile, 'utf8')); } catch { return false; }
    if (!v || !Number.isSafeInteger(v.at) || typeof v.sig !== 'string') return false;
    const expect = sign(v.at);
    if (v.sig.length !== expect.length ||
        !crypto.timingSafeEqual(Buffer.from(v.sig), Buffer.from(expect))) return false;
    return wall - v.at >= 0 && wall - v.at <= maxAge;
  }
  function probe() {
    const wall = clock();
    let parsed = null;
    try {
      parsed = require('./deletion-wiring.cjs').parseChronycTracking(run());
    } catch { parsed = null; }
    if (!parsed) return null;
    const hb = heartbeatOk(wall);
    return {
      synchronized: parsed.synchronized === true && hb,
      offsetMs: parsed.offsetMs,
      probedAt: wall,
      source: 'chronyc+heartbeat',
      heartbeat: hb,
    };
  }
  return { probe, writeHeartbeat };
}

/* ---------------- 组装：env/配置 → 步端口表 ----------------
 * 全部默认关。开关与目录/密钥文件任一缺失，对应端口不存在。
 * licenseCloseDir / freezeDir / historyDir 是夹具目录口径：
 * 生产组装不设（分仓+单写者未解），只供隔离合成验证。 */
function buildStepPorts({ env, dataDir, getLic, verifiedIdentities, fingerprintPorts, now } = {}) {
  const e = env || {};
  const ports = {};
  const on = (name) => e[name] === '1';

  let authority = null;
  if (on('QFEXT_EXT_AUTHORITY') && dataDir) {
    authority = require('./ext-account-authority.cjs')
      .createExtAccountAuthority({ dataDir, now });
    ports.accountAuthority = authority;
  }

  const ledgerKey = readKeyFile(e.QFEXT_LEDGER_CLOSE_KEY_FILE);
  if (ledgerKey && authority && typeof getLic === 'function') {
    const wiring = buildLedgerWiring({
      key: ledgerKey, authority, getLic, now,
      jtiFile: dataDir ? path.join(dataDir, 'ledger-close-jti.json') : null,
    });
    if (wiring) {
      ports.registrationLedgerPurge = wiring.registrationLedgerPurge;
      ports.verifyClosedRegistrationRows = wiring.verifyClosedRegistrationRows;
    }
  }

  if (on('QFEXT_THEME_DELETE') && dataDir) {
    ports.themePurge = require('./theme-purge.cjs').createThemePurge({ dataDir, now });
  }
  if (e.QFEXT_FREEZE_PURGE_DIR) {
    ports.freezePurge = require('./freeze-purge.cjs')
      .createFreezePurge({ dataDir: e.QFEXT_FREEZE_PURGE_DIR, now });
  }
  const historyKey = readKeyFile(e.QFEXT_HISTORY_UNLINK_KEY_FILE, 16);
  if (e.QFEXT_HISTORY_UNLINK_DIR && historyKey) {
    ports.historyUnlink = require('./history-unlink.cjs')
      .createHistoryUnlink({ dataDir: e.QFEXT_HISTORY_UNLINK_DIR, hashKey: historyKey, now });
    ports.historyUnlinkPolicy = 'retain-audit'; // G8 确认口径定版
  }
  if (e.QFEXT_LICENSE_CLOSE_DIR) {
    ports.licenseClose = require('./g3-license-close.cjs')
      .createLicenseClose({ dir: e.QFEXT_LICENSE_CLOSE_DIR, now });
  }
  if (e.QFEXT_UNATTRIBUTED_FEEDBACK_FILE &&
      typeof verifiedIdentities === 'function') {
    ports.unattributedFeedback = createUnattributedFeedbackPurge({
      file: e.QFEXT_UNATTRIBUTED_FEEDBACK_FILE, verifiedIdentities,
    });
  }
  const fp = createFingerprintPurge(fingerprintPorts);
  if (fp) ports.fingerprintPurge = fp;

  return ports;
}

module.exports = {
  readKeyFile, createLoginAssertionSigner, buildLedgerWiring,
  createUnattributedFeedbackPurge, createFingerprintPurge,
  FINGERPRINT_PORT_IDS, createClockEvidence, buildStepPorts, sha256,
};
