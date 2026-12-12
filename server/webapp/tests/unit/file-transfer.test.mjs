import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWebapp } from './load-webapp.mjs';

const json = (value) => ({ status: 200, json: async () => value });
const file = () => Object.assign(new Blob(['abc']), { name: 'test.txt' });
const stream = (offset, fail = false) => {
  let read = 0;
  return {
    status: offset ? 206 : 200,
    headers: new Headers(offset ? { 'Content-Length': '2', 'Content-Range': 'bytes 1-2/3' } : { 'Content-Length': '3' }),
    body: { getReader: () => ({
      read: async () => {
        if (read++ === 0) return { value: new Uint8Array(offset ? [98, 99] : [97]), done: false };
        if (fail) throw Error('disconnected');
        return { done: true };
      },
      cancel: async () => {}, releaseLock() {},
    }) },
  };
};

test('download never reports success with only a partial file after resume fails', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  let calls = 0;
  const tf = QFFileTransfer({ fetchFn: async () => { if (calls++ === 0) return stream(0, true); throw Error('offline'); } });
  const r = await tf.download('file');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NETWORK_ERROR');
  assert.equal(calls, 2);
});

test('resumed download validates Content-Range and reports a fixed total', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  let calls = 0;
  const progress = [];
  const tf = QFFileTransfer({ fetchFn: async (_url, init) => {
    if (calls++ === 0) return stream(0, true);
    assert.equal(init.headers.Range, 'bytes=1-');
    return stream(1);
  } });
  const r = await tf.download('file', (p) => progress.push(p));
  assert.equal(r.ok, true);
  assert.equal(await r.blob.text(), 'abc');
  assert.deepEqual(progress.map((p) => p.total), [3, 3]);
});

test('download rejects a mismatched resumed range', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  let calls = 0;
  const tf = QFFileTransfer({ fetchFn: async () => {
    if (calls++ === 0) return stream(0, true);
    const r = stream(1);
    r.headers.set('Content-Range', 'bytes 0-1/3');
    return r;
  } });
  assert.equal((await tf.download('file')).ok, false);
});

test('download rejects a stream ending before Content-Length', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  const tf = QFFileTransfer({ fetchFn: async () => stream(0) });
  assert.equal((await tf.download('file')).ok, false);
});

test('cancel during the final chunk cannot commit the upload', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  let releaseChunk;
  const chunk = new Promise((r) => { releaseChunk = r; });
  const calls = [];
  const tf = QFFileTransfer({ sha256Fn: async () => 'a'.repeat(64), fetchFn: async (url) => {
    calls.push(url);
    if (url.endsWith('/init')) return json({ ok: true, transferId: 't', chunkSize: 3, totalChunks: 1 });
    if (url.endsWith('/chunk')) return chunk;
    return json({ ok: true, stagedId: 's' });
  } });
  const upload = tf.upload(file(), 'node');
  while (!calls.some((s) => s.endsWith('/chunk'))) await new Promise(setImmediate);
  await tf.cancel();
  releaseChunk(json({ ok: true, received: 1 }));
  const r = await upload;
  assert.equal(r.code, 'CANCELLED');
  assert.equal(tf.state, 'cancelled');
  assert.equal(calls.some((s) => s.endsWith('/commit')), false);
});

test('upload rejects a concurrent call while hashing', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  let releaseHash;
  const tf = QFFileTransfer({ sha256Fn: () => new Promise((r) => { releaseHash = r; }), fetchFn: async () => json({ ok: false, code: 'STOP' }) });
  const first = tf.upload(file(), 'node');
  const second = tf.upload(file(), 'node');
  let result;
  Promise.resolve(second).then((r) => { result = r; });
  await new Promise(setImmediate);
  assert.equal(result && result.code, 'STATE');
  releaseHash('a'.repeat(64));
  await first;
});

test('a normal upload and an INCOMPLETE commit repair preserve the file bytes', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  const sent = [];
  let commits = 0;
  const tf = QFFileTransfer({ sha256Fn: async () => 'a'.repeat(64), fetchFn: async (url, init) => {
    if (url.endsWith('/init')) return json({ ok: true, transferId: 't', chunkSize: 2, totalChunks: 2 });
    if (url.endsWith('/chunk')) { sent.push(JSON.parse(init.body)); return json({ ok: true }); }
    if (commits++ === 0) return json({ ok: false, code: 'INCOMPLETE', missing: [0] });
    return json({ ok: true, stagedId: 's', size: 3 });
  } });
  assert.equal((await tf.upload(file(), 'node')).ok, true);
  assert.deepEqual(sent.map((p) => [p.index, Buffer.from(p.contentBase64, 'base64').toString()]), [[0, 'ab'], [1, 'c'], [0, 'ab']]);
  assert.equal(tf._file, null);
  assert.equal(tf.state, 'staged');
});

test('download can fall back to a full 200 response without duplicating the prefix', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  let calls = 0;
  const tf = QFFileTransfer({ fetchFn: async () => calls++ === 0 ? stream(0, true) : new Response('abc', { headers: { 'Content-Length': '3' } }) });
  const r = await tf.download('file');
  assert.equal(r.ok, true);
  assert.equal(await r.blob.text(), 'abc');
});

test('stream API timeout also covers a response body that never finishes', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const tf = QFFileTransfer({ timeoutMs: 10, fetchFn: async (_url, init) => ({
      status: 200,
      json: () => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Error('aborted')))),
    }) });
    const r = await tf.listSent();
    assert.equal(r.ok, false);
    assert.equal(r.code, 'NETWORK_ERROR');
  } finally { clearTimeout(keepAlive); }
});

test('a local slice read failure releases the upload lock for retry', async () => {
  const { QFFileTransfer } = loadWebapp().__qf;
  const tf = QFFileTransfer({ sha256Fn: async () => 'a'.repeat(64), fetchFn: async () => json({ ok: true, transferId: 't', chunkSize: 3, totalChunks: 1 }) });
  const broken = { name: 'bad', size: 3, slice: () => ({ arrayBuffer: async () => { throw Error('read failed'); } }) };
  assert.equal((await tf.upload(broken, 'node')).code, 'FILE_READ_ERROR');
  assert.equal(tf._uploadBusy, false);
  assert.equal(tf._file, null);
});
