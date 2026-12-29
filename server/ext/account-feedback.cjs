'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TICKET_RE = /^[A-Za-z0-9_-]{4,40}$/;

function createFeedbackStore({ dataDir } = {}) {
  const file = dataDir ? path.join(dataDir, 'account-feedback.jsonl') : null;
  let rows = [];
  if (file) {
    try {
      const byKey = new Map();
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (!parsed || typeof parsed.account !== 'string' || typeof parsed.id !== 'string') continue;
          const key = parsed.account + '\n' + parsed.id;
          if (byKey.has(key)) {
            rows[byKey.get(key)] = parsed;
          } else {
            byKey.set(key, rows.length);
            rows.push(parsed);
          }
        } catch (e) { /* skip torn line */ }
      }
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  function commit(next) {
    if (file) {
      const tmp = file + '.tmp-' + process.pid;
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        const body = next.map((r) => JSON.stringify(r)).join('\n') + (next.length ? '\n' : '');
        fs.writeFileSync(tmp, body, { mode: 0o640 });
        fs.renameSync(tmp, file);
      } catch (e) {
        try { fs.unlinkSync(tmp); } catch (_) {}
        return false;
      }
    }
    rows = next;
    return true;
  }
  return {
    submit(account, text, opts) {
      const me = String(account || '').trim().toLowerCase();
      const body = String(text || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
      const hasTicket = !!(opts && opts.ticket !== undefined && opts.ticket !== null && opts.ticket !== '');
      if (hasTicket && (typeof opts.ticket !== 'string' || !TICKET_RE.test(opts.ticket))) {
        return { ok: false, code: 'BAD_TICKET' };
      }
      const ticket = hasTicket ? opts.ticket : '';
      if (!me) return { ok: false, code: 'LOGIN' };
      const prior = ticket ? rows.find((r) => r.account === me && r.id === ticket) : null;
      if (prior && prior.status === 'stored') return { ok: true, account: me, id: prior.id, duplicate: true };
      if (body.length < 2 || body.length > 2000) {
        if (!ticket) return { ok: false, code: 'VALIDATION' };
        if (prior) return { ok: false, code: 'VALIDATION', id: ticket };
        const failed = { id: ticket, account: me, text: body, at: Date.now(), status: 'failed', code: 'VALIDATION' };
        if (!commit([...rows, failed])) return { ok: false, code: 'FEEDBACK_IO', id: ticket };
        return { ok: false, code: 'VALIDATION', id: ticket };
      }
      if (prior && prior.status === 'failed') {
        const updated = { ...prior, status: 'stored', text: body, code: undefined, at: Date.now() };
        if (!commit(rows.map((r) => r === prior ? updated : r))) return { ok: false, code: 'FEEDBACK_IO', id: ticket };
        return { ok: true, account: me, id: prior.id };
      }
      const row = { id: ticket || ('fb_' + crypto.randomBytes(6).toString('hex')), account: me, text: body, at: Date.now(), status: 'stored' };
      if (!commit([...rows, row])) return { ok: false, code: 'FEEDBACK_IO', id: row.id };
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
      const next = rows.filter((r) => r.account !== me);
      const n = rows.length - next.length;
      if (!commit(next)) return { ok: false, code: 'FEEDBACK_IO' };
      return { ok: true, removed: n };
    }
  };
}

module.exports = { createFeedbackStore, TICKET_RE };
