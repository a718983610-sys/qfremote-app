'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Devices this account already reported from the installed computer.
// Stores the hash only. The raw device code is not kept and is not
// something the phone is asked to type.
function createBoundDevices({ dataDir = null } = {}) {
  const file = dataDir ? path.join(dataDir, 'bound-devices.json') : null;
  const byAccount = new Map();
  function load() {
    if (!file) return;
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return; throw e; }
    const rows = parsed && parsed.rows;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row.account !== 'string' || typeof row.deviceId !== 'string') continue;
      const me = row.account.trim().toLowerCase();
      const id = row.deviceId.trim().toLowerCase();
      if (!me || !/^[0-9a-f]{64}$/.test(id)) continue;
      if (!byAccount.has(me)) byAccount.set(me, new Set());
      byAccount.get(me).add(id);
    }
  }
  function persist() {
    if (!file) return;
    const rows = [];
    for (const [account, ids] of byAccount) {
      for (const deviceId of ids) rows.push({ account, deviceId });
    }
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ rows }), { mode: 0o640 });
    fs.renameSync(tmp, file);
  }
  load();
  return {
    record(account, deviceHash) {
      const me = String(account || '').trim().toLowerCase();
      const id = String(deviceHash || '').trim().toLowerCase();
      if (!me || !/^[0-9a-f]{64}$/.test(id)) return { ok: false, code: 'VALIDATION' };
      if (!byAccount.has(me)) byAccount.set(me, new Set());
      byAccount.get(me).add(id);
      persist();
      return { ok: true, account: me, deviceId: id };
    },
    list(account) {
      const me = String(account || '').trim().toLowerCase();
      const ids = byAccount.get(me);
      return ids ? [...ids] : [];
    },
    forget(account) {
      const me = String(account || '').trim().toLowerCase();
      if (!me) return { ok: false, code: 'VALIDATION' };
      const had = byAccount.delete(me);
      persist();
      return { ok: true, account: me, removed: had };
    },
  };
}

module.exports = { createBoundDevices };
