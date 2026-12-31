'use strict';

const fs = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const map = v => !!v && typeof v === 'object' && !Array.isArray(v);
function createAppealStore(file) {
  const versions = new WeakMap();
  let seen = fs.existsSync(file);
  const unavailable = () => Object.assign(new Error('appeal store unavailable'), { code: 'APPEAL_STORE_UNAVAILABLE' });
  function valid(data) {
    if (!map(data) || !Array.isArray(data.appeals)) return false;
    const ids = new Set();
    return data.appeals.every(r => {
      if (!map(r) || typeof r.id !== 'string' || !r.id || ids.has(r.id) ||
          typeof r.status !== 'string' || !r.status) return false;
      ids.add(r.id); return true;
    });
  }
  function raw() {
    try { const bytes = fs.readFileSync(file, 'utf8'); seen = true; return bytes; }
    catch (e) {
      if (e.code !== 'ENOENT' || seen) throw unavailable();
      try {
        fs.lstatSync(file); throw unavailable();
      } catch (probe) { if (probe.code !== 'ENOENT') throw unavailable(); }
      try {
        if (fs.readdirSync(path.dirname(file)).some(n =>
          n.startsWith(path.basename(file) + '.tmp') || n.startsWith(path.basename(file) + '.reset-active-'))) throw unavailable();
      } catch (probe) { if (probe.code !== 'ENOENT') throw unavailable(); }
      return null;
    }
  }
  function parse(bytes) {
    let data;
    try { data = bytes === null ? { appeals: [] } : JSON.parse(bytes); } catch { throw unavailable(); }
    if (!valid(data)) throw unavailable();
    return data;
  }
  function acquire(name, wait) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(name, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
    const result = spawnSync('/usr/bin/flock', wait ? ['-x', '-w', '1', '3'] : ['-x', '-n', '3'],
      { stdio: ['ignore', 'ignore', 'pipe', fd], timeout: 2500 });
    if (result.status !== 0) { fs.closeSync(fd); throw unavailable(); }
    return () => fs.closeSync(fd);
  }
  function write(data) {
    if (!valid(data)) throw unavailable();
    const bytes = JSON.stringify(data, null, 1), tmp = file + '.tmp-reset';
    const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_TRUNC |
      fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      const owner = fs.statSync(path.dirname(file)), actual = fs.fstatSync(fd);
      if (owner.uid !== actual.uid || owner.gid !== actual.gid) fs.fchownSync(fd, owner.uid, owner.gid);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    const dir = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    seen = true; versions.set(data, bytes);
  }
  return {
    read() {
      const bytes = raw(), data = parse(bytes);
      versions.set(data, bytes); return data;
    },
    save(data) {
      if (!versions.has(data)) throw unavailable();
      const release = acquire(file + '.lock', true);
      try {
        const bytes = raw(); parse(bytes);
        if (bytes !== versions.get(data)) throw unavailable();
        write(data);
      } finally { release(); }
    },
    change(before, after) {
      const release = acquire(file + '.lock', true);
      try {
        const data = parse(raw()), index = data.appeals.findIndex(r => r.id === before.id);
        if (index < 0 || JSON.stringify(data.appeals[index]) !== JSON.stringify(before)) throw unavailable();
        data.appeals[index] = after; write(data);
        return structuredClone(after);
      } finally { release(); }
    },
    async withToken(token, work) {
      const name = file + '.reset-active-' + createHash('sha256').update(token).digest('hex');
      let release;
      try { release = acquire(name, false); } catch { return { ok: false, code: 'RESET_BUSY', pending: true }; }
      try { return await work(); } finally { release(); }
    },
  };
}
module.exports = { createAppealStore };
