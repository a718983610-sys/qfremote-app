'use strict';

const fs = require('node:fs');
const path = require('node:path');

function createFeedbackStore({ dataDir } = {}) {
  const file = dataDir ? path.join(dataDir, 'account-feedback.jsonl') : null;
  const rows = [];
  if (file) {
    try {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { rows.push(JSON.parse(line)); } catch (e) { /* skip torn line */ }
      }
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  function persist(row) {
    if (!file) return;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o640 });
  }
  return {
    submit(account, text) {
      const me = String(account || '').trim().toLowerCase();
      const body = String(text || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
      if (!me) return { ok: false, code: 'LOGIN' };
      if (body.length < 2 || body.length > 2000) return { ok: false, code: 'VALIDATION' };
      const row = { account: me, text: body, at: Date.now() };
      rows.push(row);
      persist(row);
      return { ok: true, account: me };
    },
    list(account) {
      const me = String(account || '').trim().toLowerCase();
      return rows.filter((r) => r.account === me);
    },
    purge(account) {
      const me = String(account || '').trim().toLowerCase();
      let n = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].account === me) { rows.splice(i, 1); n++; }
      }
      if (file) {
        fs.mkdirSync(dataDir, { recursive: true });
        const body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
        fs.writeFileSync(file, body, { mode: 0o640 });
      }
      return { ok: true, removed: n };
    }
  };
}

module.exports = { createFeedbackStore };
