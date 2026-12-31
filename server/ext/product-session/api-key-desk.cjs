'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

// Self-service API key desk. Mounted at /license/api/self-api-key/ on
// server/ext/server.js. A key is issued only after lookupDevice proves the
// device token belongs to this account. The secret is returned once. The
// manual names that account and device only. Disk stores the hash, never
// the secret or the device token.
const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{7,96}$/;

function hashSecret(secret) {
  return createHash('sha256').update(String(secret)).digest('hex');
}

function tokenShapeOk(token) {
  return typeof token === 'string' && token.length >= 8 && token.length <= 256 && !/[\u0000\r\n]/.test(token);
}

function decideApiDeviceGrant({ account, deviceId, token, device } = {}) {
  if (typeof account !== 'string' || !account.trim()) return { ok: false, code: 'VALIDATION' };
  if (typeof deviceId !== 'string' || !DEVICE_RE.test(deviceId)) return { ok: false, code: 'BAD_DEVICE' };
  if (!tokenShapeOk(token)) return { ok: false, code: 'BAD_DEVICE' };
  if (!device || device.lookup !== true) return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' };
  if (device.revoked === true) return { ok: false, code: 'DEVICE_REVOKED' };
  if (device.bound !== true) return { ok: false, code: 'UNBOUND' };
  const owner = typeof device.owner === 'string' ? device.owner.trim().toLowerCase() : '';
  const me = account.trim().toLowerCase();
  if (!owner || owner !== me) return { ok: false, code: 'NOT_OWNED' };
  const presented = hashSecret(token);
  const confirmed = typeof device.deviceId === 'string' ? device.deviceId : '';
  const tokenHash = typeof device.tokenHash === 'string' ? device.tokenHash : '';
  // The desk hashes the presented token itself. A lookup that echoes the
  // requested id is not proof, unless that id is the token hash.
  if (confirmed !== presented || tokenHash !== presented || deviceId !== presented) {
    return { ok: false, code: 'TOKEN_MISMATCH' };
  }
  return { ok: true, account: me, deviceId: presented };
}

const { decideOwnedGrant, canonicalDeviceId } = require('./direct-use.cjs');
// Legacy generate() rows store sha256(device token) as deviceId -- a
// license-slot identity with no derivable relation to the lea node
// id (one-way hash, no join table exists). Such rows carry
// leaDeviceId=null until linkLegacyDevice() backfills it from the
// server-authoritative lea binding ledger (devicesForAccount).
const TOKEN_HASH_RE = /^[0-9a-f]{64}$/;
const isTokenHashForm = (id) => TOKEN_HASH_RE.test(String(id || ''));
const { COMMAND_ITEM, defaults: defaultSettings, normalize: normalizeSettings, ITEMS } = require('../permission-settings');
const { buildManual } = require('../../webapp/entry-contract.js');

function commandList() {
  return Object.keys(COMMAND_ITEM).sort();
}

// The manual NEVER carries the secret plaintext (round11 line1 iron
// rule, merged round12 onto the deviceid desk): secret is delivered
// once, separately, in the generate/replace response `secret` field.
// manualFor takes no secret argument, so no caller can reintroduce it.
function manualFor(row) {
  const built = buildManual({
    account: row.account,
    deviceId: row.leaDeviceId || row.deviceId,
    id: row.id,
    commands: commandList(),
  });
  return built.manual + '\n' + [
    'POST /license/api/self-api-key/settings：master 与 items 设置；openAll 全开。默认全部开启。',
    'POST /license/api/self-api-key/replace：换钥响应只显示一次新密钥；设备和用户设置保留。',
    'GET /license/api/self-api-key/status：查看设置与已存额度；无权威额度表时不编造额度。',
  ].join('\n');
}

// Bot quota honesty: a stored number is reported as STORED, absence is
// NO_TABLE with null -- never invent a quota (planQuota not decided).
function describeQuotaSource(quotaTotal) {
  return Number.isFinite(quotaTotal) && quotaTotal >= 0
    ? { quotaSource: 'STORED', quotaTotal }
    : { quotaSource: 'NO_TABLE', quotaTotal: null };
}

function createApiKeyDesk({ now = () => Date.now(), random = () => randomBytes(16).toString('hex'), dataDir = null, lookupDevice = null } = {}) {
  const file = dataDir ? path.join(dataDir, 'self-api-keys.json') : null;
  // Batch-3 desk merge: night feature set (settings/rekey/quota/device
  // forms) + Bot quota honesty + deletion strict read. Every operation
  // re-reads disk first (a stale instance cannot resurrect or delete a
  // replacement key), malformed/ambiguous stores refuse writes, and a
  // failed commit rolls memory back to the on-disk state. IO error code
  // unified as API_KEY_IO (Bot KEY_IO retired).
  let rows = new Map();
  const io = () => ({ ok: false, code: 'API_KEY_IO' });
  function normalizeRow(row) {
    return {
      id: row.id,
      account: row.account.trim().toLowerCase(),
      deviceId: typeof row.deviceId === 'string' ? row.deviceId : '',
      leaDeviceId: typeof row.leaDeviceId === 'string' && row.leaDeviceId
        ? canonicalDeviceId(row.leaDeviceId)
        : (typeof row.deviceId === 'string' && row.deviceId && !isTokenHashForm(row.deviceId)
          ? canonicalDeviceId(row.deviceId) : null),
      hash: row.hash,
      revoked: row.revoked === true,
      at: Number(row.at) || 0,
      settings: normalizeSettings(row.settings),
      quotaTotal: describeQuotaSource(row.quotaTotal).quotaTotal,
      quotaUsed: Number.isFinite(row.quotaUsed) && row.quotaUsed >= 0 ? row.quotaUsed : 0,
      stopped: row.stopped === 'expired' || row.stopped === 'quota' || row.stopped === 'replaced' ? row.stopped : '',
      pro: { active: !!(row.pro && row.pro.active === true) },
      migratedFrom: typeof row.migratedFrom === 'string' ? row.migratedFrom : '',
      expiresAt: Number.isFinite(row.expiresAt) ? row.expiresAt : null,
      purchaseOrderId: typeof row.purchaseOrderId === 'string' ? row.purchaseOrderId : '',
    };
  }
  function readDisk() {
    if (!file) return new Map([...rows].map(([k, r]) => [k, normalizeRow(r)]));
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT' || rows.size) throw e;
      try { fs.lstatSync(file); } catch (probe) { if (probe.code === 'ENOENT') {
        try { fs.lstatSync(file + '.tmp'); } catch (tmp) { if (tmp.code === 'ENOENT') return new Map(); }
        throw e;
      } }
      throw e;
    }
    if (!parsed || !Array.isArray(parsed.rows)) throw new Error('invalid API key store');
    const disk = new Map();
    for (const row of parsed.rows) {
      if (!row || typeof row.account !== 'string' || !row.account.trim() || /[\r\n]/.test(row.account) ||
          typeof row.id !== 'string' || !row.id || typeof row.hash !== 'string' ||
          !/^[0-9a-f]{64}$/.test(row.hash) || typeof row.revoked !== 'boolean') {
        throw new Error('invalid API key row');
      }
      const norm = normalizeRow(row);
      const key = norm.account + '\n' + norm.id;
      if (disk.has(key)) throw new Error('ambiguous API key owner');
      disk.set(key, norm);
    }
    return disk;
  }
  function refresh() {
    try { rows = readDisk(); return true; } catch { return false; }
  }
  // Read-only snapshot: does NOT update the in-memory baseline, so a
  // stale instance that merely verified/listed cannot then pass
  // revokeAccount's owner-changed check against replacement keys.
  function snapshot() {
    try { return readDisk(); } catch { return null; }
  }
  function persist() {
    if (!file) return true;
    try {
      const payload = {
        rows: [...rows.values()].map((row) => ({
          id: row.id, account: row.account, deviceId: row.deviceId,
          leaDeviceId: row.leaDeviceId || null, hash: row.hash,
          revoked: row.revoked === true, at: row.at, settings: row.settings,
          quotaTotal: row.quotaTotal, quotaUsed: row.quotaUsed,
          stopped: row.stopped, pro: row.pro, migratedFrom: row.migratedFrom,
          expiresAt: row.expiresAt, purchaseOrderId: row.purchaseOrderId,
        })),
      };
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o640 });
      fs.renameSync(tmp, file);
      return true;
    } catch {
      try { rows = readDisk(); } catch { /* keep memory; next refresh refuses */ }
      return false;
    }
  }
  function issueRow(account, deviceId, extra) {
    extra = extra || {};
    const legacyHash = isTokenHashForm(deviceId);
    const leaDeviceId = extra.leaDeviceId ? canonicalDeviceId(extra.leaDeviceId)
      : (legacyHash ? null : canonicalDeviceId(deviceId));
    if (!legacyHash) deviceId = leaDeviceId;
    const id = String(random()).replace(/[^a-z0-9]/gi, '').slice(0, 16);
    const secret = String(random());
    if (id.length < 8 || secret.length < 8 || rows.has(account + '\n' + id)) {
      return { ok: false, code: 'VALIDATION' };
    }
    for (const row of rows.values()) {
      const sameDevice = leaDeviceId
        ? (row.leaDeviceId === leaDeviceId || (!row.leaDeviceId && row.deviceId === deviceId))
        : row.deviceId === deviceId;
      if (row.account === account && sameDevice && row.revoked !== true) row.revoked = true;
    }
    const row = {
      id,
      account,
      deviceId,
      leaDeviceId,
      hash: hashSecret(secret),
      revoked: false,
      at: now(),
      settings: extra.settings ? normalizeSettings(extra.settings) : defaultSettings(),
      quotaTotal: Number.isFinite(extra.quotaTotal) ? extra.quotaTotal : null,
      quotaUsed: Number.isFinite(extra.quotaUsed) && extra.quotaUsed >= 0 ? extra.quotaUsed : 0,
      stopped: '',
      pro: { active: !!(extra.pro && extra.pro.active === true) },
      migratedFrom: typeof extra.migratedFrom === 'string' ? extra.migratedFrom : '',
      expiresAt: Number.isFinite(extra.expiresAt) ? extra.expiresAt : null,
      purchaseOrderId: typeof extra.purchaseOrderId === 'string' ? extra.purchaseOrderId : '',
    };
    rows.set(account + '\n' + id, row);
    if (!persist()) return io();
    const manual = manualFor(row);
    return {
      ok: true,
      id,
      secret,
      deviceId: leaDeviceId || deviceId,
      leaDeviceId,
      deviceIdForm: leaDeviceId ? 'lea-bare' : 'token-hash',
      account,
      shownOnce: true,
      manual,
      containsSecret: manual.includes(secret),
      settings: row.settings,
      pro: row.pro,
      quotaTotal: row.quotaTotal,
      quotaSource: describeQuotaSource(row.quotaTotal).quotaSource,
      quotaUsed: row.quotaUsed,
      migratedFrom: row.migratedFrom,
      expiresAt: row.expiresAt,
      purchaseOrderId: row.purchaseOrderId,
    };
  }
  function liveRow(account, id) {
    return rows.get(account + '\n' + id) || null;
  }
  rows = readDisk();
  return {
    // Gate3 stranger walk (2027-01-01): ext/server.js generate handler
    // calls parseDeviceRequest, but this ext copy of the desk (the one
    // loadProductSession resolves first) lacked it while
    // server/product-session/api-key-desk.cjs had it -> HTTP 500.
    // Same alias/ambiguity semantics as that copy: device_id/deviceId
    // and device_token/deviceToken, conflicting or non-string aliases
    // refused, non-object bodies refused.
    parseDeviceRequest(body) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'BAD_DEVICE' };
      function pick(...names) {
        const seen = names.filter((name) => Object.prototype.hasOwnProperty.call(body, name));
        if (!seen.length) return { ok: true, value: undefined };
        if (seen.some((name) => typeof body[name] !== 'string' || body[name] !== body[seen[0]])) {
          return { ok: false, code: 'BAD_DEVICE' };
        }
        return { ok: true, value: body[seen[0]] };
      }
      const id = pick('deviceId', 'device_id');
      const token = pick('deviceToken', 'device_token');
      if (!id.ok || !token.ok) return { ok: false, code: 'BAD_DEVICE' };
      return { ok: true, deviceId: id.value, deviceToken: token.value };
    },
    // Same drift class: ext/server.js publishBridgeFastAuthority calls
    // activeBinding (present in server/product-session copy, absent
    // here); a missing method would throw inside its try and silently
    // stop fast-authority publication. Strict deviceId equality, as
    // in that copy; leaDeviceId is not accepted as a substitute.
    activeBinding(user, id, deviceId) {
      const snap = snapshot();
      if (!snap) return false;
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = snap.get(account + '\n' + id);
      return !!(row && !row.revoked && row.deviceId === deviceId);
    },
    generate(user, deviceId, token, opts) {
      if (typeof user !== 'string' || !user.trim()) return { ok: false, code: 'VALIDATION' };
      if (typeof deviceId !== 'string' || !DEVICE_RE.test(deviceId)) return { ok: false, code: 'BAD_DEVICE' };
      if (!tokenShapeOk(token)) return { ok: false, code: 'BAD_DEVICE' };
      if (typeof lookupDevice !== 'function') return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' };
      const account = user.trim().toLowerCase();
      let device = null;
      try { device = lookupDevice(account, deviceId, token); }
      catch (e) { return { ok: false, code: 'OWNERSHIP_UNAVAILABLE' }; }
      const grant = decideApiDeviceGrant({ account, deviceId, token, device });
      if (!grant.ok) return { ok: false, code: grant.code };
      if (!refresh()) return io();
      const issued = issueRow(grant.account, grant.deviceId, opts);
      if (!issued.ok) return issued;
      return Object.assign({}, issued, { containsSecret: issued.manual.includes(issued.secret) || issued.manual.includes(token) });
    },
    generateOwned(user, deviceId, ownedIds, opts) {
      const grant = decideOwnedGrant({ account: user, deviceId, ownedIds });
      if (!grant.ok) return { ok: false, code: grant.code, devices: grant.devices, reason: grant.reason };
      if (!refresh()) return io();
      return issueRow(grant.account, grant.deviceId, opts);
    },
    list(user) {
      const snap = snapshot();
      if (!snap) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const items = [];
      for (const row of snap.values()) {
        if (row.account !== account) continue;
        items.push({
          id: row.id,
          deviceId: row.leaDeviceId || row.deviceId,
          leaDeviceId: row.leaDeviceId || null,
          deviceIdForm: row.leaDeviceId ? 'lea-bare' : 'token-hash',
          revoked: row.revoked === true,
          stopped: row.stopped || '',
          quotaUsed: row.quotaUsed || 0,
          quotaTotal: row.quotaTotal,
          quotaSource: describeQuotaSource(row.quotaTotal).quotaSource,
          settings: row.settings,
          pro: row.pro,
          expiresAt: row.expiresAt,
          purchaseOrderId: row.purchaseOrderId,
          migratedFrom: row.migratedFrom,
          at: row.at,
        });
      }
      return { ok: true, account, items };
    },
    downloadManual(user, id) {
      const snap = snapshot();
      if (!snap) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = snap.get(account + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      const manual = manualFor(row);
      return { ok: true, manual, deviceId: row.leaDeviceId || row.deviceId, leaDeviceId: row.leaDeviceId || null, containsSecret: manual.includes(row.hash) };
    },
    revoke(user, id) {
      if (!refresh()) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = rows.get(account + '\n' + id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      row.revoked = true;
      if (!persist()) return io();
      return { ok: true, revoked: true };
    },
    // Internal deletion adapter only. Remove every historical row too so
    // a subsequent registration cannot recover a prior id or its manual.
    // A stale instance whose memory does not match disk hashes for this
    // account refuses (replacement keys are not its to delete).
    revokeAccount(user) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      if (!account) return { ok: false, code: 'VALIDATION' };
      let next;
      try { next = readDisk(); } catch { return io(); }
      let removed = 0;
      for (const [key, row] of [...next]) {
        if (row.account !== account) continue;
        const known = rows.get(key);
        if (!known || known.hash !== row.hash) return { ok: false, code: 'API_KEY_OWNER_CHANGED' };
        next.delete(key);
        removed++;
      }
      rows = next;
      if (removed && !persist()) return io();
      return { ok: true, removed, revoked: removed };
    },
    verify(user, id, secret) {
      const snap = snapshot();
      if (!snap) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = snap.get(account + '\n' + id);
      if (!row || row.revoked || typeof secret !== 'string' || !secret) return { ok: false, code: 'NOT_FOUND' };
      const got = Buffer.from(hashSecret(secret));
      const want = Buffer.from(row.hash);
      if (got.length !== want.length || !require('node:crypto').timingSafeEqual(got, want)) return { ok: false, code: 'NOT_FOUND' };
      return { ok: true, account: row.account, deviceId: row.leaDeviceId || row.deviceId, leaDeviceId: row.leaDeviceId || null, id: row.id };
    },
    setSettings(user, id, patch) {
      if (!refresh()) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      const cur = normalizeSettings(row.settings);
      const next = { master: cur.master, items: Object.assign({}, cur.items) };
      if (patch && patch.openAll === true) {
        const opened = defaultSettings();
        next.master = opened.master;
        next.items = opened.items;
      } else if (patch && typeof patch === 'object') {
        if (typeof patch.master === 'boolean') next.master = patch.master;
        if (patch.items && typeof patch.items === 'object') {
          for (const k of ITEMS) if (typeof patch.items[k] === 'boolean') next.items[k] = patch.items[k];
        }
      }
      row.settings = next;
      // Quota and Pro are entitlement bound to the purchased key. The user
      // settings patch must never raise its own quota or revive a stopped
      // key; quotaTotal/pro in a user patch are ignored and reported.
      const ignored = [];
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'quotaTotal')) ignored.push('quotaTotal');
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'pro')) ignored.push('pro');
      if (!persist()) return io();
      return { ok: true, id: row.id, settings: row.settings, boundTo: 'key', ignored, quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal, quotaSource: describeQuotaSource(row.quotaTotal).quotaSource, stopped: row.stopped || '' };
    },
    openAll(user, id) {
      return this.setSettings(user, id, { openAll: true });
    },
    // Server-only: called from purchase/entitlement wiring, never from a
    // user request body. Sets the quota/Pro bound to this key.
    setEntitlement(user, id, entitlement) {
      if (!refresh()) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      const e = entitlement || {};
      if (Object.prototype.hasOwnProperty.call(e, 'quotaTotal')) {
        row.quotaTotal = e.quotaTotal === null ? null
          : (Number.isFinite(Number(e.quotaTotal)) && Number(e.quotaTotal) >= 0 ? Number(e.quotaTotal) : row.quotaTotal);
      }
      if (e.pro && typeof e.pro === 'object') row.pro = { active: e.pro.active === true };
      if (Object.prototype.hasOwnProperty.call(e, 'expiresAt')) row.expiresAt = Number.isFinite(Number(e.expiresAt)) ? Number(e.expiresAt) : null;
      if (typeof e.purchaseOrderId === 'string') row.purchaseOrderId = e.purchaseOrderId;
      if (row.stopped === 'expired' && row.expiresAt != null && row.expiresAt > now()) row.stopped = '';
      if (row.stopped === 'quota' && (row.quotaTotal == null || row.quotaUsed < row.quotaTotal)) row.stopped = '';
      if (!persist()) return io();
      return { ok: true, id: row.id, quotaTotal: row.quotaTotal, quotaUsed: row.quotaUsed, pro: row.pro, stopped: row.stopped || '' };
    },
    findByPurchaseOrder(user, orderId) {
      const snap = snapshot();
      if (!snap) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      for (const row of snap.values()) {
        if (row.account === account && orderId && row.purchaseOrderId === orderId && row.revoked !== true) {
          return { ok: true, id: row.id, deviceId: row.deviceId, quotaTotal: row.quotaTotal, quotaUsed: row.quotaUsed, pro: row.pro, expiresAt: row.expiresAt, migratedFrom: row.migratedFrom };
        }
      }
      return { ok: false, code: 'NOT_FOUND' };
    },
    stopKey(user, id, why) {
      if (!refresh()) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      if (!row || row.revoked) return { ok: false, code: 'NOT_FOUND' };
      row.stopped = why === 'quota' ? 'quota' : 'expired';
      if (!persist()) return io();
      return { ok: true, id: row.id, stopped: row.stopped, switchKey: true };
    },
    replaceKey(user, id, entitlement) {
      if (!refresh()) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = liveRow(account, id);
      if (!row) return { ok: false, code: 'NOT_FOUND' };
      if (row.revoked && row.stopped === 'replaced') return { ok: false, code: 'NOT_FOUND' };
      if (row.revoked && row.stopped !== 'expired' && row.stopped !== 'quota') return { ok: false, code: 'NOT_FOUND' };
      // Settings and device always migrate. Quota/Pro come from the newly
      // purchased key (entitlement, server-supplied). Without a fresh
      // entitlement this is a plain rotation: usage carries over, so
      // replacing a key can never reset quota for free.
      const fresh = entitlement && typeof entitlement === 'object'
        && (Object.prototype.hasOwnProperty.call(entitlement, 'quotaTotal')
          || Object.prototype.hasOwnProperty.call(entitlement, 'expiresAt')
          || (entitlement.pro && typeof entitlement.pro === 'object'));
      const carried = {
        settings: normalizeSettings(row.settings),
        quotaTotal: fresh && Object.prototype.hasOwnProperty.call(entitlement, 'quotaTotal')
          ? (entitlement.quotaTotal === null ? null : Number(entitlement.quotaTotal))
          : row.quotaTotal,
        quotaUsed: fresh ? 0 : row.quotaUsed,
        pro: fresh && entitlement.pro && typeof entitlement.pro === 'object'
          ? { active: entitlement.pro.active === true } : row.pro,
        migratedFrom: row.id,
        expiresAt: fresh && Object.prototype.hasOwnProperty.call(entitlement, 'expiresAt')
          ? (Number.isFinite(Number(entitlement.expiresAt)) ? Number(entitlement.expiresAt) : null) : row.expiresAt,
        purchaseOrderId: fresh && typeof entitlement.purchaseOrderId === 'string' ? entitlement.purchaseOrderId : row.purchaseOrderId,
        leaDeviceId: row.leaDeviceId || null,
      };
      row.revoked = true;
      row.stopped = 'replaced';
      const issued = issueRow(account, row.deviceId, carried);
      if (!issued.ok) return issued;
      return Object.assign({}, issued, { replaced: id, switched: true });
    },
    // round10 server-only: authorize an AI command that already passed
    // lea bearer authentication + ownership pre-check, charging the
    // desk key bound to this account+device. No secret is presented on
    // the lea path (the lea key is the credential there), so this must
    // never be reachable from a user request body.
    // Row selection: exact account+device live row first; else, if the
    // account has exactly one live row, that row (desk deviceId form
    // may differ from the lea node id -- flagged deviceMatch for the
    // merge ruling); else unmetered (no quota record = no cap, the
    // existing null-quota ruling; never refuse on a missing record).
    boundRow(user, deviceId, assign) {
      const source = assign ? rows : snapshot();
      if (!source) return { row: null, deviceMatch: 'io', needsRelink: false, ioError: true };
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const want = canonicalDeviceId(deviceId);
      const live = [...source.values()].filter((r) => r.account === account && r.revoked !== true);
      // Tier 1: canonical lea identity (bare or node// presentation).
      const exact = want && live.find((r) => r.leaDeviceId && r.leaDeviceId === want);
      if (exact) return { row: exact, deviceMatch: 'exact', needsRelink: false };
      // Tier 2: legacy token-hash presented verbatim (desk-secret path
      // shape; lea execute never presents this, kept for completeness).
      const legacy = live.find((r) => !r.leaDeviceId && r.deviceId === deviceId);
      if (legacy) return { row: legacy, deviceMatch: 'exact-legacy-hash', needsRelink: true };
      // Tier 3: exactly one live row -- unambiguous attribution even
      // before backfill; flag for relink, still meter that row.
      if (live.length === 1) {
        return { row: live[0], deviceMatch: 'account-single',
          needsRelink: live[0].leaDeviceId !== want };
      }
      // Tier 4: multi-row, no canonical match. Never guess (charging
      // another device's row corrupts its quota/switches) and never
      // refuse the operation (no-judgement ruling): execute unmetered
      // and surface needsRelink so the desk row gets backfilled /
      // re-issued via generateOwned before any quota cap is enabled.
      return { row: null, deviceMatch: live.length ? 'ambiguous' : 'none',
        needsRelink: live.length > 0 };
    },
    // Server-only backfill: link a legacy token-hash row to its lea
    // device. ownedIds MUST come from the lea binding ledger
    // (devicesForAccount), never a request body. Idempotent; refuses
    // only the link itself (never an operation) when ambiguous.
    linkLegacyDevice(user, leaDeviceId, ownedIds, deskId) {
      if (!refresh()) return io();
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const want = canonicalDeviceId(leaDeviceId);
      const owned = [...new Set((Array.isArray(ownedIds) ? ownedIds : [])
        .map(canonicalDeviceId).filter(Boolean))];
      if (!account || !want || !owned.includes(want)) {
        return { ok: false, code: 'NOT_OWNED' };
      }
      const live = [...rows.values()].filter((r) => r.account === account && r.revoked !== true);
      const already = live.find((r) => r.leaDeviceId === want);
      if (already && (!deskId || already.id === deskId)) {
        return { ok: true, deskId: already.id, leaDeviceId: want, alreadyLinked: true };
      }
      if (already) return { ok: false, code: 'DEVICE_ALREADY_LINKED', deskId: already.id };
      const candidates = live.filter((r) => !r.leaDeviceId && (!deskId || r.id === deskId));
      if (candidates.length !== 1) {
        return { ok: false, code: candidates.length ? 'AMBIGUOUS_LINK' : 'NO_LEGACY_ROW',
          candidates: candidates.map((r) => r.id) };
      }
      candidates[0].leaDeviceId = want;
      if (!persist()) return io();
      return { ok: true, deskId: candidates[0].id, leaDeviceId: want, alreadyLinked: false };
    },
    // Switch-only peek (no quota consumed): batch authorize checks
    // every step's item switch before consuming the batch cost once.
    peekBoundSwitch(user, deviceId, commands) {
      const { row } = this.boundRow(user, deviceId);
      if (!row) return { ok: true, metered: false };
      for (const command of commands || []) {
        const item = Object.prototype.hasOwnProperty.call(COMMAND_ITEM, command) ? COMMAND_ITEM[command] : null;
        if (!item) return { ok: false, code: 'UNKNOWN_COMMAND', switchKey: false, deskId: row.id, reason: '命令不在说明书清单里。' };
        const { allows } = require('../permission-settings');
        const gate = allows(row.settings, item, { owner: true, credentialValid: true, revoked: false });
        if (!gate.ok) return { ok: false, code: 'ITEM_OFF', item, switchKey: false, deskId: row.id, reason: '这把密钥的「' + item + '」开关已关闭。在 API 设置里打开或一键全开后立即生效，不用换钥。' };
      }
      return { ok: true, metered: true, deskId: row.id };
    },
    aiUseBound(user, deviceId, cost, command) {
      if (!refresh()) return io();
      const { row, deviceMatch, needsRelink } = this.boundRow(user, deviceId, true);
      if (!row) {
        return { ok: true, metered: false, deviceMatch, needsRelink: needsRelink === true, quotaUsed: 0, quotaTotal: null, quotaRemaining: null, deviceId: canonicalDeviceId(deviceId), pro: { active: false } };
      }
      if (!row.stopped && row.expiresAt != null && now() >= row.expiresAt) { row.stopped = 'expired'; if (!persist()) return io(); }
      if (row.stopped === 'expired' || row.stopped === 'quota') {
        return { ok: false, code: row.stopped === 'quota' ? 'QUOTA' : 'KEY_EXPIRED', switchKey: true, deskId: row.id, deviceMatch,
          quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal,
          quotaRemaining: row.quotaTotal == null ? null : Math.max(0, row.quotaTotal - row.quotaUsed),
          reason: '旧密钥已停用。把新密钥和新说明书交给 AI，关闭旧密钥后重连，额度按新密钥重算。' };
      }
      if (typeof command === 'string' && command) {
        const item = Object.prototype.hasOwnProperty.call(COMMAND_ITEM, command) ? COMMAND_ITEM[command] : null;
        if (!item) return { ok: false, code: 'UNKNOWN_COMMAND', switchKey: false, deskId: row.id, reason: '命令不在说明书清单里。' };
        const { allows } = require('../permission-settings');
        const gate = allows(row.settings, item, { owner: true, credentialValid: true, revoked: false });
        if (!gate.ok) return { ok: false, code: 'ITEM_OFF', item, switchKey: false, deskId: row.id, reason: '这把密钥的「' + item + '」开关已关闭。在 API 设置里打开或一键全开后立即生效，不用换钥。' };
      }
      const n = Number.isFinite(cost) && cost > 0 ? cost : 1;
      if (row.quotaTotal != null && row.quotaUsed + n > row.quotaTotal) {
        row.stopped = 'quota'; if (!persist()) return io();
        return { ok: false, code: 'QUOTA', switchKey: true, deskId: row.id, deviceMatch,
          quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal,
          quotaRemaining: Math.max(0, row.quotaTotal - row.quotaUsed),
          reason: '额度用完，请换新密钥：购买新密钥并重新绑定，额度按新密钥重算。把新密钥和新说明书交给 AI，关闭旧密钥后重连。旧密钥立即停用。' };
      }
      row.quotaUsed += n; if (!persist()) return io();
      return { ok: true, metered: true, deskId: row.id, deviceMatch,
        needsRelink: needsRelink === true,
        quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal,
        quotaRemaining: row.quotaTotal == null ? null : Math.max(0, row.quotaTotal - row.quotaUsed),
        expiresAt: row.expiresAt, deviceId: row.leaDeviceId || row.deviceId,
        leaDeviceId: row.leaDeviceId || null, settings: row.settings, pro: row.pro };
    },
    // round10 receipt re-check for the bound row captured at authorize
    // time. Only revocation / replacement / device change / user switch
    // turned off hide a receipt. Health, freshness, membership expiry,
    // host-receipt presence and lists are not read here.
    checkBoundReceipt(user, deskId, deviceId, command) {
      if (!deskId) return { visible: true, metered: false };
      const snap = snapshot();
      if (!snap) return { visible: false, code: 'API_KEY_IO' };
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const row = snap.get(account + '\n' + deskId) || null;
      if (!row || row.revoked) return { visible: false, code: 'RECEIPT_HIDDEN_KEY_GONE' };
      const rowDevice = row.leaDeviceId || row.deviceId;
      if (deviceId && rowDevice !== undefined
          && canonicalDeviceId(rowDevice) !== canonicalDeviceId(deviceId)
          && rowDevice !== deviceId) {
        // Caller passes the authorize-time row deviceId; canonical
        // compare so node// vs bare presentation never hides a receipt.
        return { visible: false, code: 'RECEIPT_HIDDEN_DEVICE_CHANGED' };
      }
      if (typeof command === 'string' && command) {
        const item = Object.prototype.hasOwnProperty.call(COMMAND_ITEM, command) ? COMMAND_ITEM[command] : null;
        if (item) {
          const { allows } = require('../permission-settings');
          const gate = allows(row.settings, item, { owner: true, credentialValid: true, revoked: false });
          if (!gate.ok) return { visible: false, code: 'RECEIPT_HIDDEN_SWITCH_OFF', item };
        }
      }
      return { visible: true, metered: true };
    },
    aiUse(user, id, secret, cost, command) {
      const account = typeof user === 'string' ? user.trim().toLowerCase() : '';
      const verified = this.verify(user, id, secret);
      if (!verified.ok) return { ok: false, code: verified.code === 'API_KEY_IO' ? 'API_KEY_IO' : 'KEY_STOPPED', switchKey: verified.code !== 'API_KEY_IO', reason: '旧密钥已失效。请换上新密钥和新说明书。' };
      if (!refresh()) return io();
      const row = liveRow(account, id);
      if (!verified.ok || !row) {
        return { ok: false, code: 'KEY_STOPPED', switchKey: true, reason: '旧密钥已失效。请换上新密钥和新说明书。' };
      }
      if (!row.stopped && row.expiresAt != null && now() >= row.expiresAt) { row.stopped = 'expired'; if (!persist()) return io(); }
      if (row.stopped === 'expired' || row.stopped === 'quota') {
        return {
          ok: false,
          code: row.stopped === 'quota' ? 'QUOTA' : 'KEY_EXPIRED',
          switchKey: true,
          reason: '旧密钥已停用。把新密钥和新说明书交给 AI，关闭旧密钥后重连，额度按新密钥重算。',
        };
      }
      if (typeof command === 'string' && command) {
        const item = Object.prototype.hasOwnProperty.call(COMMAND_ITEM, command) ? COMMAND_ITEM[command] : null;
        if (!item) return { ok: false, code: 'UNKNOWN_COMMAND', switchKey: false, reason: '命令不在说明书清单里。' };
        const { allows } = require('../permission-settings');
        const gate = allows(row.settings, item, { owner: true, credentialValid: true, revoked: false });
        if (!gate.ok) return { ok: false, code: 'ITEM_OFF', item, switchKey: false, reason: '这把密钥的「' + item + '」开关已关闭。在 API 设置里打开或一键全开后立即生效，不用换钥。' };
      }
      const n = Number.isFinite(cost) && cost > 0 ? cost : 1;
      if (row.quotaTotal != null && row.quotaUsed + n > row.quotaTotal) {
        row.stopped = 'quota';
        if (!persist()) return io();
        return { ok: false, code: 'QUOTA', switchKey: true, quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal, quotaRemaining: Math.max(0, row.quotaTotal - row.quotaUsed), reason: '额度用完，请换新密钥：购买新密钥并重新绑定，额度按新密钥重算。把新密钥和新说明书交给 AI，关闭旧密钥后重连。旧密钥立即停用。' };
      }
      row.quotaUsed += n;
      if (!persist()) return io();
      return { ok: true, quotaUsed: row.quotaUsed, quotaTotal: row.quotaTotal, quotaRemaining: row.quotaTotal == null ? null : Math.max(0, row.quotaTotal - row.quotaUsed), expiresAt: row.expiresAt, deviceId: row.deviceId, settings: row.settings, pro: row.pro };
    },
  };
}

module.exports = { createApiKeyDesk, manualFor, DEVICE_RE, decideApiDeviceGrant, canonicalDeviceId, isTokenHashForm, describeQuotaSource };
