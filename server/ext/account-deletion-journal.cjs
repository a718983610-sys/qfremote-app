'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');

const stamp = n => Number.isSafeInteger(n) && n > 0 && Number.isFinite(new Date(n).getTime());
const map = v => !!v && typeof v === 'object' && !Array.isArray(v);
const validSubject = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s;
const error = code => Object.assign(new Error(code), { code });

// Linux ext is a single-host service. flock(2) belongs to the inherited open
// file description, so the Node owner keeps it after the helper exits; close
// and SIGKILL release it. Never steal a live worker's lock based on elapsed time.
function lock(file, wait) {
  if (!file) return () => {};
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const args = wait ? ['-x', '-w', '1', '3'] : ['-x', '-n', '3'];
    const r = spawnSync('/usr/bin/flock', args, { stdio: ['ignore', 'ignore', 'pipe', fd], timeout: 2500 });
    if (r.status !== 0) throw error(r.status === 1 ? 'DELETION_BUSY' : 'DELETION_LOCK_UNAVAILABLE');
    return () => fs.closeSync(fd);
  } catch (e) { fs.closeSync(fd); throw e; }
}

function createDeletionJournal({ dataDir, items, now, audit, resolveSubject }) {
  const file = dataDir && path.join(dataDir, 'account-selfservice.json');
  const ids = items.filter(item => item.kind === 'purge').map(item => item.id);
  let memory = { deletions: {} };
  let seen = Boolean(file && fs.existsSync(file));

  // Detect torn or accidentally edited records even if the JSON still parses.
  // This is a consistency check, not a signature or an approval.
  function checksum(user, { checksum: ignored, ...row }) {
    return createHash('sha256').update(JSON.stringify([user, row])).digest('hex');
  }
  function started(r) {
    return Boolean(r?.work || r?.steps?.some(s => ['DONE', 'FAILED'].includes(s.result)));
  }
  function validRecord(r) {
    if (!map(r) || !['pending', 'cancelled', 'executed'].includes(r.status) ||
        !stamp(r.requestedAt) || !stamp(r.executeAfter) || r.executeAfter <= r.requestedAt ||
        (r.status === 'cancelled' && !stamp(r.cancelledAt)) ||
        (r.status === 'executed' && !stamp(r.executedAt)) ||
        (r.steps !== undefined && (!Array.isArray(r.steps) || !r.steps.every(s =>
          map(s) && typeof s.id === 'string' && ['DONE', 'RETAINED', 'FAILED', 'NOT_RUN'].includes(s.result)))) ||
        (r.subject !== undefined && !validSubject(r.subject)) ||
        (r.operationId !== undefined && !validSubject(r.operationId))) return false;
    if (r.work === undefined) return true; // legacy records
    const w = r.work;
    return map(w) && validSubject(r.operationId) && stamp(w.startedAt) && w.startedAt >= r.executeAfter &&
      r.status !== 'cancelled' && isDeepStrictEqual(w.plan, ids) &&
      Number.isInteger(w.done) && w.done >= 0 && w.done <= ids.length &&
      (w.active === null || (w.done < ids.length && w.active === ids[w.done])) &&
      (r.status !== 'executed' || w.done === ids.length);
  }

  function snapshot() {
    if (!file) return structuredClone(memory);
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT' || seen) throw error('DELETION_STATUS_UNAVAILABLE');
      try {
        const files = fs.readdirSync(dataDir);
        if (files.some(name => name === 'account-selfservice.json' || name.startsWith('account-selfservice.json.'))) {
          throw error('DELETION_STATUS_UNAVAILABLE');
        }
      } catch (probe) { if (probe.code !== 'ENOENT') throw probe; }
      return { deletions: {} };
    }
    if (!map(data) || !map(data.deletions) ||
        !Object.entries(data.deletions).every(([u, r]) => u && u === u.trim().toLowerCase() && validRecord(r) &&
          ((r.operationId === undefined && r.checksum === undefined) || r.checksum === checksum(u, r)))) {
      throw error('DELETION_STATUS_UNAVAILABLE');
    }
    seen = true;
    return data;
  }

  function read(username) {
    const { deletions } = snapshot();
    return Object.hasOwn(deletions, username) ? deletions[username] : undefined;
  }

  function persist(data) {
    if (!file) { memory = structuredClone(data); return; }
    const tmp = file + '.tmp';
    const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_TRUNC |
      fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(data, null, 1)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    seen = true;
    const dir = fs.openSync(dataDir, 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  }

  // Hold this short lock only for a synchronous compare-and-swap. Unrelated
  // users can request/cancel while a remote cleanup is in progress.
  function replace(username, before, after) {
    if (!validRecord(after)) throw error('DELETION_INVALID_STATE');
    if (after.operationId !== undefined) after.checksum = checksum(username, after);
    const release = lock(file && path.join(dataDir, 'account-selfservice.lock'), true);
    try {
      const data = snapshot();
      const current = Object.hasOwn(data.deletions, username) ? data.deletions[username] : undefined;
      if (!isDeepStrictEqual(current, before)) throw error('DELETION_CHANGED');
      Object.defineProperty(data.deletions, username, { value: after, enumerable: true, configurable: true });
      persist(data);
    } finally { release(); }
    return after;
  }

  // A subject is an immutable registration generation, never an email supplied
  // by the caller. A previously bound request cannot fall back to username.
  function subjectFor(user) {
    if (!resolveSubject) return undefined;
    const subject = resolveSubject(user);
    if (!validSubject(subject)) throw error('SUBJECT_UNAVAILABLE');
    return subject;
  }

  function owns(user, record) {
    return record.subject === subjectFor(user);
  }

  function status(user) {
    try {
      const r = read(user);
      if (!r || !owns(user, r)) return { pending: false };
      const result = { pending: r.status === 'pending', status: r.status,
        requestedAt: r.requestedAt, executeAfter: r.executeAfter };
      if (result.pending && started(r) && !r.work) result.phase = 'uncertain';
      if (r.work && result.pending) {
        result.phase = r.work.active ? 'uncertain' : 'retry';
        result.failedStep = r.work.active || ids[r.work.done];
      }
      return result;
    } catch { return { ok: false, code: 'DELETION_STATUS_UNAVAILABLE', msg: '暂时无法核对注销状态，请稍后再试。' }; }
  }

  function receipt(user, rec, ok, code, failed) {
    const done = rec.work?.done || 0;
    const steps = items.map(({ id, kind }) => {
      if (kind === 'retain') return { id, result: ok ? 'RETAINED' : 'NOT_RUN' };
      if (ids.indexOf(id) < done) return { id, result: 'DONE' };
      return id === failed ? { id, result: 'FAILED', detail: code } : { id, result: 'NOT_RUN' };
    });
    return { username: user, ok, code, steps };
  }

  async function runOne(user, rec, steps, at) {
    const fail = (code, id) => receipt(user, rec, false, code, id);
    const update = fields => { rec = replace(user, rec, { ...rec, ...fields }); };
    if (!owns(user, rec)) return fail('SUBJECT_CHANGED');
    if (!rec.work && started(rec)) {
      return fail('LEGACY_RECEIPT_REQUIRED');
    }
    // Preflight every *remaining* adapter before allowing any side effect.
    for (const id of ids.slice(rec.work?.done || 0)) {
      const fn = steps[id];
      try {
        if (typeof fn !== 'function' || (fn.available !== undefined &&
            (typeof fn.available !== 'function' || await fn.available(user) !== true))) {
          return fail('NOT_ARMED');
        }
      } catch { return fail('NOT_ARMED'); }
    }
    if (!rec.work) {
      update({ operationId: rec.operationId || randomUUID(), lastAttemptAt: at,
        work: { plan: ids, startedAt: at, done: 0, active: null } });
    }
    while (rec.work.done < ids.length) {
      const w = rec.work;
      const id = ids[w.done], fn = steps[id];
      const ctx = Object.freeze({ operationId: rec.operationId, subject: rec.subject,
        idempotencyKey: rec.operationId + '/' + id, requestedAt: rec.requestedAt });
      let confirmed = false;
      // A crash between applying a side effect and committing its receipt
      // is ambiguous. Only an adapter that can reconcile or safely repeat
      // this exact operation may continue.
      if (w.active && fn.idempotent !== true) {
        let proof;
        try { proof = await fn.reconcile?.(user, ctx); } catch { /* unavailable */ }
        if (proof?.idempotencyKey !== ctx.idempotencyKey || typeof proof.applied !== 'boolean') {
          return fail('RECEIPT_REQUIRED', id);
        }
        confirmed = proof.applied;
      }
      if (!confirmed) {
        if (!owns(user, rec)) return fail('SUBJECT_CHANGED', id);
        update({ work: { ...w, active: id } });
        let out;
        try { out = await fn(user, ctx); } catch { /* unknown outcome */ }
        if (out?.ok !== true || out.error) {
          if (out?.noEffect === true || fn.idempotent === true) update({ work: { ...w, active: null } });
          const code = typeof out?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(out.code) ? out.code : 'STEP_FAILED';
          return fail(code, id);
        }
      }
      update({ work: { ...w, active: null, done: w.done + 1 } });
    }
    const result = receipt(user, rec, true, 'EXECUTED');
    update({ status: 'executed', executedAt: Math.max(rec.work.startedAt, now()), steps: result.steps });
    return result;
  }

  let sweeping = false;
  async function executeDue(deps) {
    if (sweeping) return [];
    sweeping = true;
    let release;
    const results = [];
    try {
      release = lock(file && path.join(dataDir, 'account-selfservice.sweep.lock'), false);
      const users = Object.keys(snapshot().deletions);
      for (const username of users) {
        let result;
        try {
          const rec = read(username);
          const at = now();
          if (!rec || rec.status !== 'pending' || (!rec.work && at < rec.executeAfter)) continue;
          result = await runOne(username, rec, deps?.steps || {}, at);
        } catch (e) {
          result = { username, ok: false, code: e.code === 'DELETION_CHANGED' ? 'DELETION_CHANGED' : 'IO' };
        }
        results.push(result);
        audit({ ev: 'account-delete-execute', username, ok: result.ok, code: result.code,
          steps: result.steps?.map(s => s.id + ':' + s.result).join(',') });
      }
    } catch (e) {
      if (e.code !== 'DELETION_BUSY') results.push({ ok: false, code: 'DELETION_STATUS_UNAVAILABLE' });
    } finally {
      if (release) release();
      sweeping = false;
    }
    return results;
  }

  async function executeOne(username, deps) {
    const release = lock(file && path.join(dataDir, 'account-selfservice.sweep.lock'), false);
    if (!release) return { ok: false, code: 'SWEEP_BUSY', username };
    try {
      const rec = read(username);
      const at = now();
      if (!rec || rec.status !== 'pending' || (!rec.work && at < rec.executeAfter)) {
        return { ok: false, code: 'NO_LONGER_DUE', username };
      }
      const result = await runOne(username, rec, (deps && deps.steps) || {}, at);
      audit({ ev: 'account-delete-execute', username, ok: result.ok, code: result.code,
        steps: result.steps && result.steps.map(x => x.id + ':' + x.result).join(',') });
      return result;
    } catch (e) {
      return { ok: false, code: e.code === 'DELETION_CHANGED' ? 'DELETION_CHANGED' : 'IO', username };
    }
    finally { release(); }
  }
  return { read, replace, status, snapshot, executeDue, executeOne, subjectFor, owns, started };
}

module.exports = { createDeletionJournal };
