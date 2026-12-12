import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export class GatewayError extends Error {
  constructor(code, status = 403, details = {}) { super(code); this.code = code; this.status = status; this.details = details; }
}
export const digest = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
export function readBytes(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('not a regular file');
  return fs.readFileSync(file);
}
export const readJSON = file => JSON.parse(readBytes(file).toString('utf8'));
export function writeJSON(file, value) {
  const dir = path.dirname(file), tmp = path.join(dir, `.write-${randomBytes(12).toString('hex')}`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.renameSync(tmp, file);
    const d = fs.openSync(dir, 'r'); try { fs.fsyncSync(d); } finally { fs.closeSync(d); }
  } finally { if (fd !== undefined) fs.closeSync(fd); if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}

// Trusted host/offline provisioning only. None of these mutations is exposed over HTTP/MCP.
export function provision(root, records = []) {
  if (fs.existsSync(root)) throw new Error('STORE_ALREADY_EXISTS');
  fs.mkdirSync(root, { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'audit.key'), randomBytes(32), { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(root, 'audit.jsonl'), '', { mode: 0o600, flag: 'wx' });
  writeJSON(path.join(root, 'audit.head.json'), { seq: 0, head: '0'.repeat(64) });
  writeJSON(path.join(root, 'credentials.json'), { version: 1, records });
  writeJSON(path.join(root, 'requests.json'), { version: 1, entries: {} });
}
export function syntheticCredential({ subject = 'synthetic-owner', deviceId = 'synthetic-device', expiresAt = Date.now() + 3600000 } = {}) {
  const token = randomBytes(32).toString('base64url');
  return { token, record: { id: randomBytes(12).toString('hex'), subject, deviceId, digest: digest(token), version: 1,
    expiresAt, revoked: false, securityState: 'active', membershipAllowed: true } };
}

export class CredentialRegistry {
  constructor(root, now = Date.now) { this.file = path.join(root, 'credentials.json'); this.now = now; }
  read() {
    try {
      const db = readJSON(this.file);
      if (db.version !== 1 || !Array.isArray(db.records)) throw new Error('schema');
      const ids = new Set(), hashes = new Set();
      for (const r of db.records) {
        if (!id(r.id) || !id(r.subject) || !id(r.deviceId) || !hex(r.digest) || !Number.isInteger(r.version) || r.version < 1 ||
            !Number.isSafeInteger(r.expiresAt) || typeof r.revoked !== 'boolean' || typeof r.membershipAllowed !== 'boolean' ||
            !['active', 'disabled', 'banned'].includes(r.securityState) || ids.has(r.id) || hashes.has(r.digest)) throw new Error('schema');
        ids.add(r.id); hashes.add(r.digest);
      }
      return db;
    } catch { throw new GatewayError('CREDENTIAL_STORE_UNAVAILABLE', 503); }
  }
  validate(token, deviceId) {
    if (!token) throw new GatewayError('CREDENTIAL_MISSING', 401);
    if (typeof token !== 'string' || token.length > 512) throw new GatewayError('CREDENTIAL_INVALID', 401);
    const hash = Buffer.from(digest(token), 'hex');
    const r = this.read().records.find(x => timingSafeEqual(hash, Buffer.from(x.digest, 'hex')));
    if (!r) throw new GatewayError('CREDENTIAL_INVALID', 401);
    const ctx = { credentialId: r.id, subject: r.subject, deviceId: r.deviceId, version: r.version };
    if (r.revoked) throw new GatewayError('AUTH_REVOKED', 403, ctx);
    if (r.expiresAt <= this.now()) throw new GatewayError('CREDENTIAL_EXPIRED', 403, ctx);
    if (r.securityState !== 'active') throw new GatewayError(r.securityState === 'banned' ? 'ACCOUNT_BANNED' : 'ACCOUNT_DISABLED', 403, ctx);
    if (!r.membershipAllowed) throw new GatewayError('MEMBERSHIP_RESTRICTED', 403, ctx);
    if (deviceId !== r.deviceId) throw new GatewayError('DEVICE_NOT_BOUND', 403, ctx);
    return ctx;
  }
}

export class AuditLog {
  constructor(root, now = Date.now) {
    this.root = root; this.now = now;
    this.log = path.join(root, 'audit.jsonl'); this.head = path.join(root, 'audit.head.json'); this.key = path.join(root, 'audit.key');
    this.verify();
  }
  verify() {
    try {
      const key = readBytes(this.key); if (key.length !== 32) throw new Error('key');
      const raw = readBytes(this.log).toString('utf8'), checkpoint = readJSON(this.head);
      if (raw && !raw.endsWith('\n')) throw new Error('partial line');
      const entries = raw ? raw.slice(0, -1).split('\n').map(JSON.parse) : [];
      let seq = 0, head = '0'.repeat(64);
      for (const e of entries) {
        if (e.seq !== seq + 1 || e.prev !== head || !hex(e.mac) || Object.keys(e).sort().join(',') !== 'mac,payload,prev,seq') throw new Error('chain');
        const expected = createHmac('sha256', key).update(JSON.stringify({ seq: e.seq, prev: e.prev, payload: e.payload })).digest();
        if (!timingSafeEqual(expected, Buffer.from(e.mac, 'hex'))) throw new Error('mac');
        seq = e.seq; head = e.mac;
      }
      if (checkpoint.seq !== seq || checkpoint.head !== head) throw new Error('checkpoint');
      return { key, seq, head, entries };
    } catch { throw new GatewayError('AUDIT_UNAVAILABLE', 503); }
  }
  append({ subject = null, credentialId = null, deviceId = null, sessionId = null, requestId = null, action, result, details = {} }) {
    try {
      const state = this.verify();
      const payload = { at: new Date(this.now()).toISOString(), subject, credentialId, deviceId, sessionId, requestId, action, result, details };
      const body = { seq: state.seq + 1, prev: state.head, payload };
      const mac = createHmac('sha256', state.key).update(JSON.stringify(body)).digest('hex');
      const fd = fs.openSync(this.log, 'a');
      try { fs.writeFileSync(fd, JSON.stringify({ ...body, mac }) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      writeJSON(this.head, { seq: body.seq, head: mac });
      return body.seq;
    } catch { throw new GatewayError('AUDIT_UNAVAILABLE', 503); }
  }
}

export class RequestJournal {
  constructor(root) { this.file = path.join(root, 'requests.json'); this.read(); }
  read() {
    try {
      const db = readJSON(this.file);
      if (db.version !== 1 || !db.entries || Array.isArray(db.entries) || typeof db.entries !== 'object') throw new Error('schema');
      for (const [k, e] of Object.entries(db.entries)) {
        if (!hex(k) || !hex(e.fingerprint) || !['DISPATCHING', 'FINISHED'].includes(e.state) || !e.reply || typeof e.reply !== 'object') throw new Error('schema');
      }
      return db;
    } catch { throw new GatewayError('REQUEST_STORE_UNAVAILABLE', 503); }
  }
  key(ctx, requestId) { return digest(JSON.stringify([ctx.subject, ctx.deviceId, requestId])); }
  find(ctx, requestId, fingerprint) {
    const entry = this.read().entries[this.key(ctx, requestId)];
    if (!entry) return null;
    if (entry.fingerprint !== fingerprint) throw new GatewayError('REQUEST_ID_CONFLICT', 409);
    return entry.state === 'DISPATCHING' ? { state: 'UNKNOWN_OUTCOME', code: 'PREVIOUS_DISPATCH_UNCERTAIN', replayed: false } : entry.reply;
  }
  put(ctx, requestId, fingerprint, state, reply) {
    try {
      const db = this.read();
      db.entries[this.key(ctx, requestId)] = { fingerprint, state, reply };
      writeJSON(this.file, db);
    } catch { throw new GatewayError('REQUEST_STORE_UNAVAILABLE', 503); }
  }
}
