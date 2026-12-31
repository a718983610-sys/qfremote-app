'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TICKET_RE = /^[A-Za-z0-9_-]{4,40}$/;

function createFeedbackStore({ dataDir } = {}) {
  const file = dataDir ? path.join(dataDir, 'account-feedback.jsonl') : null;
  let rows = [];
  // Preserve the earlier store's read-only tolerance for torn historical
  // lines. Writers must instead parse the entire current file or do nothing.
  function read(strict) {
    if (!file) return rows;
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e.code !== 'ENOENT' || rows.length) throw e;
      try {
        if (fs.readdirSync(dataDir).some(name => name === path.basename(file) ||
            name.startsWith(path.basename(file) + '.'))) throw new Error('unresolved feedback store');
      } catch (probe) { if (probe.code !== 'ENOENT') throw probe; }
      return [];
    }
    const current = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (typeof r?.account !== 'string' || !r.account.trim() || typeof r.id !== 'string' ||
            !r.id.trim()) throw new Error('invalid feedback row');
        current.push(r);
      } catch (e) { if (strict) throw e; }
    }
    return current;
  }
  const latest = records => [...new Map(records.map(r => [JSON.stringify([r.account, r.id]), r])).values()];
  rows = latest(read(false));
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
    rows = latest(next);
    return true;
  }
  return {
    submit(account, text, opts) {
      try { rows = latest(read(true)); }
      catch { return { ok: false, code: 'FEEDBACK_IO' }; }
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
      if (!me) return { ok: false, code: 'VALIDATION' };
      let current;
      try { current = read(true); } catch { return { ok: false, code: 'FEEDBACK_IO' }; }
      const next = current.filter(r => r.account.trim().toLowerCase() !== me);
      const n = current.length - next.length;
      if (n && !commit(next)) return { ok: false, code: 'FEEDBACK_IO' };
      if (!n) rows = latest(next);
      return { ok: true, removed: n };
    }
  };
}

module.exports = { createFeedbackStore, TICKET_RE };
