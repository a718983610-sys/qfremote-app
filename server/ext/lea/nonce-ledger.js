'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MINUTE = 60000;
const SEGMENT = /^(0|[1-9][0-9]{0,11})\.jsonl$/;

// One ext process owns a ledger. Append the reservation before dispatch,
// never rewrite the entire ten-minute window on the input path. The previous
// JSON snapshot remains readable across the change of storage format.
function createNonceLedger({file, now, retentionMs, writeAtomic, log}) {
  const dir = file + '.d';
  const seen = new Map();
  const segments = new Map();
  let loaded = false, lastMinute = null, legacyEnd = null, hasSnapshot = false;
  function remember(id, nonce, at, minute) {
    let bucket = seen.get(id);
    if (!bucket) seen.set(id, bucket = new Map());
    const old = bucket.get(nonce);
    if (old !== undefined && old >= at) return;
    bucket.set(nonce, at);
    let entries = segments.get(minute);
    if (!entries) segments.set(minute, entries = []);
    entries.push([id, nonce, at]);
  }
  function readSnapshot(at) {
    let snapshot;
    try { snapshot = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return; throw err; }
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw Error('bad snapshot');
    hasSnapshot = true;
    for (const [id, entries] of Object.entries(snapshot)) {
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw Error('bad bucket');
      for (const [nonce, stamp] of Object.entries(entries)) {
        if (!Number.isSafeInteger(stamp)) throw Error('bad stamp');
        legacyEnd = Math.max(legacyEnd ?? 0, stamp + retentionMs);
        if (at - stamp <= retentionMs) remember(id, nonce, stamp, Math.floor(stamp / MINUTE));
      }
    }
  }
  function load(at) {
    seen.clear();
    segments.clear();
    legacyEnd = lastMinute = null;
    hasSnapshot = false;
    readSnapshot(at);
    let names;
    try { names = fs.readdirSync(dir); }
    catch (err) { if (err.code === 'ENOENT') names = []; else throw err; }
    for (const name of names) {
      const m = name.match(SEGMENT);
      if (!m) continue;
      const minute = Number(m[1]);
      const segment = path.join(dir, name);
      if ((minute + 1) * MINUTE + retentionMs <= at) {
        // Try removal again at the next rotation if the volume is busy.
        segments.set(minute, []);
        continue;
      }
      const data = fs.readFileSync(segment, 'utf8');
      if (data && !data.endsWith('\n')) throw Error('truncated segment');
      for (const line of data.split('\n')) {
        if (!line) continue;
        const row = JSON.parse(line);
        if (!Array.isArray(row) || row.length !== 3) throw Error('bad segment');
        const [id, nonce, stamp] = row;
        if (typeof id !== 'string' || typeof nonce !== 'string' || !Number.isSafeInteger(stamp) ||
            Math.floor(stamp / MINUTE) !== minute) throw Error('bad record');
        if (at - stamp <= retentionMs) remember(id, nonce, stamp, minute);
      }
      if (!segments.has(minute)) segments.set(minute, []);
    }
    loaded = true;
  }
  function rotate(at, minute) {
    if (!hasSnapshot || (legacyEnd !== null && at > legacyEnd)) {
      writeAtomic(file, {});
      legacyEnd = null;
      hasSnapshot = true;
    }
    fs.mkdirSync(dir, {recursive:true,mode:0o700});
    for (const [stamp, entries] of segments) {
      if ((stamp + 1) * MINUTE + retentionMs > at) continue;
      try { fs.unlinkSync(path.join(dir, stamp + '.jsonl')); }
      catch (err) { if (err.code !== 'ENOENT') continue; }
      for (const [id, nonce, when] of entries) {
        const bucket = seen.get(id);
        // The same nonce may have been used legitimately in a later minute.
        if (bucket?.get(nonce) === when) bucket.delete(nonce);
        if (bucket?.size === 0) seen.delete(id);
      }
      segments.delete(stamp);
    }
    lastMinute = minute;
  }
  function reserve(id, nonce) {
    const at = now(), minute = Math.floor(at / MINUTE);
    try {
      if (!loaded) load(at);
      if (minute !== lastMinute) rotate(at, minute);
      const previous = seen.get(id)?.get(nonce);
      if (previous !== undefined && at - previous <= retentionMs) return false;
      fs.appendFileSync(path.join(dir, minute + '.jsonl'), JSON.stringify([id, nonce, at]) + '\n', {mode:0o600});
      remember(id, nonce, at, minute);
      return true;
    } catch {
      // A partial write must be examined again before accepting new work.
      loaded = false;
      log?.({ev:'lea-nonce-storage-unavailable'});
      throw Object.assign(new Error('request journal unavailable'), {code:'QFR_REPLAY_STORE_UNAVAILABLE'});
    }
  }
  // Call only with the writer stopped, before using a snapshot-only binary.
  function checkpoint() {
    const at = now();
    load(at);
    if (!hasSnapshot && !segments.size) throw Error('no replay ledger');
    const result = Object.create(null);
    for (const [id, bucket] of seen) result[id] = Object.fromEntries(bucket);
    writeAtomic(file, result);
  }
  // Rebuild on startup. A transient read error only affects new admissions
  // and can be repaired without restarting the whole extension.
  try { load(now()); } catch { loaded = false; }
  return {seen, reserve, checkpoint};
}

module.exports = {createNonceLedger};

// Offline compatibility utility. Do not print any ledger contents on error.
if (require.main === module) {
  try {
    const root = process.argv[3];
    if (process.argv.length !== 4 || process.argv[2] !== '--checkpoint-offline' || !path.isAbsolute(root)) {
      throw Error('usage');
    }
    const file = path.join(root, 'nonce-seen.json');
    const writeAtomic = (target, value) => {
      const tmp = target + '.checkpoint-' + require('node:crypto').randomUUID();
      fs.writeFileSync(tmp, JSON.stringify(value), {mode:0o600,flag:'wx'});
      try { fs.renameSync(tmp, target); } finally { fs.rmSync(tmp,{force:true}); }
    };
    createNonceLedger({file,now:Date.now,retentionMs:600000,writeAtomic}).checkpoint();
    console.log('Replay snapshot saved. Keep the minute journals with the backup.');
  } catch {
    console.error('Cannot checkpoint replay history. Stop the writer and check --checkpoint-offline <absolute LEA data directory>.');
    process.exitCode=1;
  }
}
