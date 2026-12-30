'use strict';
// Kept byte-identical in independently deployed services by tests/json-store.test.js.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function createJsonStore(file, initial, validate) {
  const versions = new WeakMap();
  const marker = file + '.initialized';
  const error = code => Object.assign(new Error('Persistent data unavailable. Validate and restore the data file before retrying.'), {code});
  function readBytes() {
    try { return fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e.code === 'ENOENT' && !fs.existsSync(marker)) return null;
      throw error('STORE_UNAVAILABLE');
    }
  }
  function mark() {
    try { fs.writeFileSync(marker, '1\n', {flag:'wx',mode:0o600}); }
    catch (e) { if(e.code !== 'EEXIST') throw error('STORE_UNAVAILABLE'); }
  }
  function read() {
    const raw = readBytes();
    let value;
    try { value = raw === null ? initial() : JSON.parse(raw); }
    catch (e) { throw error('STORE_UNAVAILABLE'); }
    if (!record(value) || !validate(value)) throw error('STORE_UNAVAILABLE');
    if (raw !== null) mark();
    versions.set(value, raw);
    return value;
  }
  // A staged replacement must be committed against the snapshot it was
  // derived from. Never mutate the rollback object while preparing a save.
  function save(value, previous = value) {
    if (!versions.has(previous) || !record(value) || !validate(value)) throw error('STORE_INVALID_SNAPSHOT');
    fs.mkdirSync(path.dirname(file), {recursive:true});
    const lockFile = file + '.lock';
    let lock;
    try { lock = fs.openSync(lockFile, 'wx', 0o600); }
    catch (e) { throw error(e.code==='EEXIST'?'STORE_BUSY':'STORE_UNAVAILABLE'); }
    const temporary = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(8).toString('hex');
    try {
      const current = readBytes();
      if (current !== versions.get(previous)) throw error('STORE_CONFLICT');
      const raw = JSON.stringify(value, null, 1);
      fs.writeFileSync(temporary, raw, {flag:'wx',mode:0o600});
      fs.renameSync(temporary, file);
      if (previous !== value) versions.delete(previous);
      versions.set(value, raw);
      mark();
    } finally {
      try { fs.unlinkSync(temporary); } catch (e) { /* No temporary file after successful rename. */ }
      fs.closeSync(lock);
      fs.unlinkSync(lockFile);
    }
  }
  return {read, save, update(change) { const value=read(); const result=change(value); save(value); return result; }};
}
module.exports = {createJsonStore, record};
