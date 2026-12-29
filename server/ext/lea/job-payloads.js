'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Keep images and other large results out of the job and replay indexes.
// Only a server-created field on the record can reference a file. Never
// interpret nested client data as metadata, including a field named _blobs.
function createJobPayloads(root) {
  const dir = path.join(root, 'job-payloads');
  const hash = text => crypto.createHash('sha256').update(text).digest('hex');
  const valid = id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);

  function put(text) {
    const id = hash(text);
    const full = path.join(dir, id);
    if (fs.existsSync(full)) return id;
    fs.mkdirSync(dir, {recursive:true, mode:0o700});
    const tmp = full + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, text, {mode:0o600, flag:'wx'});
      fs.renameSync(tmp, full);
    } finally { fs.rmSync(tmp,{force:true}); }
    return id;
  }

  function pack(row, patch = row) {
    const stored = {...row};
    const refs = {...row._blobs};
    for (const field of ['result','results']) {
      if (!Object.hasOwn(patch,field)) continue;
      delete refs[field];
      const text = JSON.stringify(patch[field]);
      if (text && text.length > 32768) {
        refs[field] = put(text);
        delete stored[field];
      }
    }
    if (Object.keys(refs).length) stored._blobs = refs;
    else delete stored._blobs;
    return stored;
  }
  function unpack(row) {
    if (!row?._blobs) return row;
    const item = {...row};
    delete item._blobs;
    for (const [field,id] of Object.entries(row._blobs)) {
      if (!['result','results'].includes(field) || !valid(id)) throw Error('invalid-result-reference');
      const text = fs.readFileSync(path.join(dir,id),'utf8');
      if (hash(text) !== id) throw Error('result-damaged');
      item[field] = JSON.parse(text);
    }
    return item;
  }
  function prune(jobs, entries) {
    if (!fs.existsSync(dir)) return;
    const keep = new Set();
    for (const rows of [jobs, entries]) {
      for (const row of rows) for (const id of Object.values(row?._blobs || {})) keep.add(id);
    }
    for (const id of fs.readdirSync(dir)) {
      if (valid(id) && !keep.has(id)) fs.unlinkSync(path.join(dir,id));
    }
  }
  return {pack, unpack, prune};
}

module.exports = {createJobPayloads};
