'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
  function rewrite() {
    if (!file) return;
    fs.mkdirSync(dataDir, { recursive: true });
    const body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
    fs.writeFileSync(file, body, { mode: 0o640 });
  }
  return {
    submit(account, text, opts) {
      const me = String(account || '').trim().toLowerCase();
      const body = String(text || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
      const ticket = opts && typeof opts.ticket === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(opts.ticket) ? opts.ticket : '';
      if (!me) return { ok: false, code: 'LOGIN' };
      const prior = ticket ? rows.find((r) => r.account === me && r.id === ticket) : null;
      if (prior && prior.status === 'stored') return { ok: true, account: me, id: prior.id, duplicate: true };
      if (body.length < 2 || body.length > 2000) {
        if (!ticket) return { ok: false, code: 'VALIDATION' };
        if (prior) return { ok: false, code: 'VALIDATION', id: ticket };
        const failed = { id: ticket, account: me, text: body, at: Date.now(), status: 'failed', code: 'VALIDATION' };
        rows.push(failed);
        persist(failed);
        return { ok: false, code: 'VALIDATION', id: ticket };
      }
      if (prior && prior.status === 'failed') {
        prior.status = 'stored';
        prior.text = body;
        prior.code = undefined;
        prior.at = Date.now();
        rewrite();
        return { ok: true, account: me, id: prior.id };
      }
      const row = { id: ticket || ('fb_' + crypto.randomBytes(6).toString('hex')), account: me, text: body, at: Date.now(), status: 'stored' };
      rows.push(row);
      persist(row);
      return { ok: true, account: me, id: row.id };
    },
    list(account) {
      const me = String(account || '').trim().toLowerCase();
      return rows.filter((r) => r.account === me);
    },
    get(account, id) {
      const me = String(account || '').trim().toLowerCase();
      return rows.find((r) => r.account === me && r.id === id) || null;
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
