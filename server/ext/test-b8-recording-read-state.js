'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRecordingCore } = require('./recording-core');

test('empty and unreadable recording index are not equivalent', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-rec-read-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const rec = createRecordingCore({dir});
  assert.deepEqual(rec.listRecordings('fixture'), []);
  const index = path.join(dir, 'recordings');
  fs.rmdirSync(index);
  fs.writeFileSync(index, 'not a directory');
  assert.throws(() => rec.listRecordings('fixture'), {code:'ENOTDIR'});
});
