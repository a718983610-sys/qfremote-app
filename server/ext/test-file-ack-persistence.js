'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFilesCore } = require('./files-core');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-file-ack-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settings = { dir, lic: { readConfig: () => ({}) } };
  const now = Date.now();
  const core = createFilesCore(settings);
  const staged = core.stageBuffer('alice', { toNode: 'device', filename: 'hello.txt', buf: Buffer.from('fixture') }, now);
  assert.equal(staged.ok, true);
  const download = core.blobPathFor('alice', staged.id, now + 1);
  assert.ok(download);
  download.release?.();
  return { core, settings, staged, now, blob: path.join(dir, 'file-stage-blobs', staged.id + '.bin'),
    index: path.join(dir, 'file-stage.json') };
}

function failRename(t, target, attempt) {
  const rename = fs.renameSync;
  let calls = 0;
  return t.mock.method(fs, 'renameSync', (src, dest) => {
    if (dest === target && ++calls === attempt) throw Object.assign(new Error('test index unavailable'), { code: 'EACCES' });
    return rename(src, dest);
  });
}

test('receipt write failure leaves file staged, downloadable and retryable across restart', t => {
  const { core, settings, staged, now, blob, index } = fixture(t);
  const spy = failRename(t, index, 1);
  const failed = core.ack('alice', staged.id, now + 2);
  spy.mock.restore();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'IO');
  assert.equal(core.inbox('alice', 'device', now + 3)[0].id, staged.id);
  assert.equal(fs.readFileSync(blob, 'utf8'), 'fixture');
  const restarted = createFilesCore(settings);
  assert.equal(restarted.inbox('alice', 'device', now + 3)[0].id, staged.id);
  assert.equal(restarted.ack('bob', staged.id, now + 4).code, 'NOT_FOUND');
  assert.deepEqual(restarted.ack('alice', staged.id, now + 4), { ok: true, id: staged.id, status: 'delivered' });
  assert.equal(restarted.inbox('alice', 'device', now + 5).length, 0);
  assert.equal(fs.existsSync(blob), false);
});

test('cleanup index failure cannot undo the already committed receipt', t => {
  const { core, settings, staged, now, blob, index } = fixture(t);
  const spy = failRename(t, index, 2);
  const ack = core.ack('alice', staged.id, now + 2);
  spy.mock.restore();
  assert.deepEqual(ack, { ok: true, id: staged.id, status: 'delivered' });
  const committed = JSON.parse(fs.readFileSync(index, 'utf8')).items[staged.id];
  assert.equal(committed.status, 'delivered');
  assert.equal(committed.pendingDelete, true);
  assert.equal(fs.existsSync(blob), false);
  const restarted = createFilesCore(settings);
  assert.deepEqual(restarted.ack('alice', staged.id, now + 3), ack);
  const repaired = JSON.parse(fs.readFileSync(index, 'utf8')).items[staged.id];
  assert.equal(repaired.blob, null);
  assert.equal(repaired.pendingDelete, undefined);
});
