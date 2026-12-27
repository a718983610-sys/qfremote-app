'use strict';
// Fail-closed JSON state for small local services (D01/D02).
// A missing file is a first run only before any successful load/save has
// established it. Corruption, schema drift, permission errors and a file that
// disappears after initialization must never turn into a writable empty table.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function unavailable(service, detail) {
  const error = new Error(service + ' state unavailable (' + detail + '). Restore a validated backup before retrying.');
  error.code = 'STATE_UNAVAILABLE';
  return error;
}

function createStrictStateStore({ file, service = 'service', empty, normalize }) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new TypeError('absolute state file required');
  if (typeof empty !== 'function' || typeof normalize !== 'function') throw new TypeError('empty and normalize functions required');
  const marker = file + '.initialized';
  let initialized = fs.existsSync(marker);
  let loaded = false;
  let committed = null;

  function normalized(value) {
    try { return normalize(value); }
    catch (error) { throw unavailable(service, error && error.message ? error.message : 'invalid shape'); }
  }
  function readCurrent() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (error) { const failure = unavailable(service, error.code || 'unreadable'); failure.cause = error; throw failure; }
    let value;
    try { value = JSON.parse(text); }
    catch (error) { throw unavailable(service, 'invalid JSON'); }
    return normalized(value);
  }
  function markInitialized() {
    try { fs.writeFileSync(marker, '1\n', { mode: 0o600, flag: 'w' }); initialized = true; }
    catch (error) { throw unavailable(service, 'initialization marker: ' + (error.code || error.message)); }
  }
  function load() {
    let state;
    if (!initialized) {
      try { state = readCurrent(); }
      catch (error) {
        if (!error.cause || error.cause.code !== 'ENOENT' || fs.existsSync(marker)) throw error;
        loaded = true;
        committed = JSON.stringify(normalized(empty()));
        return JSON.parse(committed);
      }
    } else {
      state = readCurrent();
    }
    if (!initialized) markInitialized();
    loaded = true;
    committed = JSON.stringify(state);
    return JSON.parse(committed);
  }
  function save(state) {
    if (!loaded) throw unavailable(service, 'state was not loaded');
    const candidate = normalized(state);
    // Re-read the last committed bytes before replacing them. This refuses a
    // corrupt/missing/replaced state after startup rather than overwriting the
    // only recoverable copy with the in-memory projection.
    if (fs.existsSync(file)) {
      try {
        const stat = fs.statSync(file);
        if ((stat.mode & 0o222) === 0) throw unavailable(service, 'state file is read-only');
      } catch (error) {
        if (error && error.code === 'STATE_UNAVAILABLE') throw error;
        throw unavailable(service, 'cannot stat state file: ' + (error.code || error.message));
      }
      readCurrent();
    }
    else if (initialized || fs.existsSync(marker)) throw unavailable(service, 'state file disappeared after initialization');
    const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(candidate));
      fs.fsyncSync(fd);
      fs.closeSync(fd); fd = null;
      fs.renameSync(tmp, file);
      if (!initialized) markInitialized();
      loaded = true;
      committed = JSON.stringify(candidate);
    } catch (error) {
      if (fd !== null) { try { fs.closeSync(fd); } catch (closeError) {} }
      try { fs.unlinkSync(tmp); } catch (unlinkError) {}
      if (error && error.code === 'STATE_UNAVAILABLE') throw error;
      throw unavailable(service, 'write failed: ' + (error.code || error.message));
    }
  }
  function restore() {
    if (committed === null) throw unavailable(service, 'no validated state loaded');
    return JSON.parse(committed);
  }
  return { load, save, restore, file, marker };
}

module.exports = { createStrictStateStore, STATE_UNAVAILABLE: 'STATE_UNAVAILABLE' };
