'use strict';
const fs = require('node:fs'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const map = v => !!v && typeof v === 'object' && !Array.isArray(v);
const stamp = n => Number.isSafeInteger(n) && n > 0;
function valid(s) {
  return map(s) && map(s.devices) && map(s.ipWindows) &&
    Object.values(s.devices).every(r => map(r) && typeof r.day === 'string' &&
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(r.day) && Number.isSafeInteger(r.fails) && r.fails >= 0 &&
      (r.bannedUntil == null || stamp(r.bannedUntil))) &&
    Object.values(s.ipWindows).every(rows => Array.isArray(rows) && rows.every(stamp));
}
function createRegistrationState(file, { priorReceipts } = {}) {
  let seen = fs.existsSync(file);
  const versions = new WeakMap();
  const unavailable = () => Object.assign(new Error('registration state unavailable'), { code: 'REGISTRATION_STATE_UNAVAILABLE' });
  function checkReceipts() {
    if (!priorReceipts) return;
    let text;
    try { text = fs.readFileSync(priorReceipts, 'utf8'); }
    catch (e) { if (e.code === 'ENOENT') return; throw unavailable(); }
    try {
      for (const line of text.split('\n').filter(s => s.trim())) {
        const r = JSON.parse(line);
        if (!map(r) || typeof r.username !== 'string' || !r.username.trim() ||
            !Number.isFinite(Date.parse(r.at))) throw unavailable();
      }
    } catch { throw unavailable(); }
  }
  function bytes() {
    try { const raw = fs.readFileSync(file, 'utf8'); seen = true; return raw; }
    catch (e) {
      if (e.code !== 'ENOENT' || seen) throw unavailable();
      try { fs.lstatSync(file); throw unavailable(); } catch (probe) { if (probe.code !== 'ENOENT') throw unavailable(); }
      try {
        if (fs.readdirSync(path.dirname(file)).some(n => n.startsWith(path.basename(file) + '.tmp'))) throw unavailable();
        if (priorReceipts && fs.existsSync(priorReceipts) && fs.statSync(priorReceipts).size > 0) throw unavailable();
      } catch (probe) { if (probe.code !== 'ENOENT') throw unavailable(); }
      return null;
    }
  }
  return {
    read() {
      checkReceipts();
      const raw = bytes();
      let data;
      try { data = raw === null ? { devices: {}, ipWindows: {} } : JSON.parse(raw); } catch { throw unavailable(); }
      if (!valid(data)) throw unavailable();
      versions.set(data, raw);
      return data;
    },
    checkReceipts,
    save(data) {
      if (!valid(data) || !versions.has(data)) throw unavailable();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const lock = fs.openSync(file + '.lock', fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
      try {
        const result = spawnSync('/usr/bin/flock', ['-x', '-w', '1', '3'],
          { stdio: ['ignore', 'ignore', 'pipe', lock], timeout: 2500 });
        if (result.status !== 0 || bytes() !== versions.get(data)) throw unavailable();
        const next = JSON.stringify(data);
        const fd = fs.openSync(file + '.tmp', fs.constants.O_CREAT | fs.constants.O_TRUNC |
          fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
        try { fs.writeFileSync(fd, next); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        fs.renameSync(file + '.tmp', file);
        const dir = fs.openSync(path.dirname(file), 'r');
        try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
        seen = true; versions.set(data, next);
      } finally { fs.closeSync(lock); }
    },
  };
}
module.exports = { createRegistrationState };
