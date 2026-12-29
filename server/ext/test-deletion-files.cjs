'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFilesCore } = require('./files-core');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const open = () => createFilesCore({ dir, lic: { readConfig: () => ({}) } });
  const service = open(), now = Date.now();
  const stage = username => {
    const r = service.stage(username, { toNode: 'office', filename: 'x.txt',
      contentBase64: Buffer.from(username).toString('base64') }, now);
    assert.equal(r.ok, true);
    return r.id;
  };
  const id = stage('Alice'), peer = stage('bob');
  const blob = id => path.join(dir, 'file-stage-blobs', id + '.bin');
  const file = path.join(dir, 'file-stage.json');
  const read = () => JSON.parse(fs.readFileSync(file));
  return { open, service, now, stage, file, blob, read, id, peer };
}

test('deletion removes staged bytes, delivered and expired indices, and no peer data', t => {
  const { open, service, now, stage, id, peer, read, blob } = fixture(t);
  const delivered = stage('alice');
  service.blobPathFor('alice', delivered, now).release();
  assert.equal(service.ack('alice', delivered, now).ok, true);
  const peerRecord = read().items[peer];
  const out = service.purgeAccount?.('alice');
  assert.equal(fs.existsSync(blob(id)), false);
  assert.equal(out.removed, 2);
  assert.deepEqual(read().items, { [peer]: peerRecord });
  assert.equal(fs.readFileSync(blob(peer), 'utf8'), 'bob');
  assert.equal(open().purgeAccount('alice').removed, 0);
  service.sweep(now + 86400000);
  assert.equal(service.purgeAccount('bob').removed, 1);
});

test('active download pins delay deletion and never orphan the blob', t => {
  const { service, now, id, read, blob } = fixture(t);
  const pin = service.blobPathFor('Alice', id, now);
  assert.equal(service.purgeAccount('alice').ok, false);
  assert.ok(read().items[id]);
  assert.ok(fs.existsSync(blob(id)));
  pin.release();
  assert.equal(service.purgeAccount('alice').ok, true);
  assert.equal(fs.existsSync(blob(id)), false);
});

test('a mid-purge unlink error leaves sufficient disk evidence for a restart retry', t => {
  const { open, service, id, stage, blob, read, peer } = fixture(t);
  const second = stage('ALICE');
  const unlink = fs.unlinkSync;
  const fail = t.mock.method(fs, 'unlinkSync', f => {
    if (f === blob(second)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return unlink(f);
  });
  assert.equal(service.purgeAccount('alice').ok, false);
  assert.ok(read().items[second]);
  fail.mock.restore();
  assert.equal(open().purgeAccount('alice').ok, true);
  assert.equal(fs.existsSync(blob(id)), false);
  assert.equal(fs.existsSync(blob(second)), false);
  assert.equal(fs.readFileSync(blob(peer), 'utf8'), 'bob');
});

test('failed index commit after unlink retries even when the blob is already absent', t => {
  const { service, file, read, id } = fixture(t);
  fs.mkdirSync(file + '.tmp');
  assert.equal(service.purgeAccount('alice').ok, false);
  assert.ok(read().items[id]);
  fs.rmdirSync(file + '.tmp');
  assert.equal(service.purgeAccount('alice').removed, 1);
  assert.equal(read().items[id], undefined);
});

test('a damaged or quarantined index cannot turn into an empty success or lose other files', t => {
  const { service, open, file, read, blob, peer } = fixture(t);
  const before = read();
  fs.writeFileSync(file, '{damaged');
  assert.equal(service.purgeAccount('alice').ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{damaged');
  const boot = open();
  assert.equal(boot.purgeAccount('alice').ok, false);
  fs.writeFileSync(file, JSON.stringify(before));
  assert.equal(boot.purgeAccount('alice').ok, true);
  assert.equal(fs.readFileSync(blob(peer), 'utf8'), 'bob');
});

test('mismatched id or duplicate blob ownership never authorizes a delete', t => {
  const { service, read, file, blob, peer, id } = fixture(t);
  const before = read();
  before.items[id].blob = before.items[peer].blob;
  fs.writeFileSync(file, JSON.stringify(before));
  assert.equal(service.purgeAccount('alice').ok, false);
  assert.equal(fs.readFileSync(blob(peer), 'utf8'), 'bob');
  assert.equal(fs.readFileSync(blob(id), 'utf8'), 'Alice');
});
