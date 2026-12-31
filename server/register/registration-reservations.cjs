'use strict';

const fs = require('node:fs'), path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const map = v => !!v && typeof v === 'object' && !Array.isArray(v);
const digest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const unavailable = () => ({ ok: false, code: 'REGISTRATION_RESERVATION_UNAVAILABLE', pending: true });

// A claim reserves registration-policy resources. It is never evidence of
// account ownership. Unknown remote outcomes stay reserved without a timeout.
function createRegistrationReservations(file) {
  let seen = fs.existsSync(file);
  function read() {
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT' || seen || fs.readdirSync(path.dirname(file)).some(n =>
        n.startsWith(path.basename(file) + '.tmp'))) throw e;
      return { version: 1, claims: {} };
    }
    if (!map(data) || data.version !== 1 || !map(data.claims) ||
        (data.checksum !== undefined && data.checksum !== digest({ version: 1, claims: data.claims }))) throw new Error('invalid claims');
    const resources = new Set();
    for (const [id, r] of Object.entries(data.claims)) {
      if (!/^[a-f0-9-]{36}$/.test(id) || !map(r) || typeof r.username !== 'string' ||
          (r.inviteCode !== undefined && (typeof r.inviteCode !== 'string' || r.inviteCode.length > 128)) ||
          !['reserved', 'created'].includes(r.stage) || !Number.isSafeInteger(r.at) || r.at <= 0 ||
          !Array.isArray(r.resources) || !r.resources.length) throw new Error('invalid claim');
      for (const resource of r.resources) {
        if (!/^[a-f0-9]{64}$/.test(resource) || resources.has(resource)) throw new Error('overlapping claims');
        resources.add(resource);
      }
    }
    seen = true;
    return data;
  }
  function write(data) {
    data.checksum = digest({ version: 1, claims: data.claims });
    const fd = fs.openSync(file + '.tmp', fs.constants.O_CREAT | fs.constants.O_TRUNC |
      fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(file + '.tmp', file); seen = true;
    const dir = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  }
  function transaction(action) {
    let fd;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fd = fs.openSync(file + '.lock', fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
      const result = spawnSync('/usr/bin/flock', ['-x', '-w', '1', '3'],
        { stdio: ['ignore', 'ignore', 'pipe', fd], timeout: 2500 });
      if (result.status !== 0) return unavailable();
      return action(read());
    } catch { return unavailable(); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return {
    claim({ username, ip = '', deviceHash = '', inviteCode = '' }) {
      if (typeof username !== 'string' || !/^[a-z0-9]{8,32}$/.test(username) ||
          typeof inviteCode !== 'string' || inviteCode.length > 128 ||
          typeof ip !== 'string' || ip.length > 128 || typeof deviceHash !== 'string' || deviceHash.length > 256) return unavailable();
      const wanted = [digest(['username', username]),
        ...(ip ? [digest(['ip', ip])] : []), ...(deviceHash ? [digest(['device', deviceHash])] : [])];
      return transaction(data => {
        if (Object.values(data.claims).some(r => r.resources.some(k => wanted.includes(k)))) {
          return { ok: false, code: 'REGISTRATION_PENDING', pending: true };
        }
        const id = randomUUID();
        data.claims[id] = { username, resources: wanted, stage: 'reserved', at: Date.now(), ...(inviteCode ? { inviteCode } : {}) };
        write(data);
        return { ok: true, id };
      });
    },
    created(id) {
      return transaction(data => {
        if (!Object.hasOwn(data.claims, id)) return unavailable();
        data.claims[id].stage = 'created'; write(data);
        return { ok: true };
      });
    },
    release(id) {
      return transaction(data => {
        if (!Object.hasOwn(data.claims, id)) return { ok: false, code: 'CLAIM_NOT_FOUND' };
        delete data.claims[id]; write(data);
        return { ok: true };
      });
    },
  };
}
module.exports = { createRegistrationReservations };
