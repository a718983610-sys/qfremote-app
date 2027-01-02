import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const web = new URL('../../', import.meta.url);
const asset = JSON.parse(readFileSync(new URL('ASSETS.json', web))).files['app.js'];
const app = readFileSync(new URL(asset, web), 'utf8');
const source = app.slice(app.indexOf('async function qfReadNativeView('), app.indexOf('// TOUCH5 CLIENT BEGIN'));
const type = 'application/vnd.qfr.view-rgba.v1';
const origin = 'https://fixture.invalid';
const proof = '1'.repeat(64);
const maxBytes = 960 * 540 * 4;

function frame(seq, w, h, color) {
  const bytes = Buffer.alloc(20 + w * h * 4, color);
  bytes.write('QFV1');
  bytes.writeBigUInt64BE(BigInt(seq), 4);
  bytes.writeUInt32BE(w, 12);
  bytes.writeUInt32BE(h, 16);
  return bytes;
}

function read(chunks, paint, options = {}) {
  const fetch = async url => ({
    url, status: 200, headers: new Headers({
      'content-type': type, 'cache-control': 'private, no-store',
      'cross-origin-resource-policy': 'same-origin',
      'X-QFR-View-Continuity': options.responseProof ?? proof,
    }),
    body: new ReadableStream({ start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    } }),
  });
  const readView = vm.runInNewContext(source + '\nqfReadNativeView', {
    URL, Uint8Array, fetch, location: new URL(origin), qfProductId: () => true,
    QF_VIEW_PATH: '/view', QF_VIEW_TYPE: type, QF_VIEW_MAX: maxBytes,
  });
  return readView('device', new AbortController().signal, paint, '2'.repeat(32), options.resume);
}

test('two full RGBA records can share one large fetch chunk without a frame copy', async () => {
  const chunk = Buffer.concat([frame(1, 960, 540, 17), frame(2, 960, 540, 42)]);
  const paints = [];
  const result = await read([chunk], (w, h, bytes, receivedProof) => {
    assert.equal(bytes.buffer, chunk.buffer);
    assert.equal(receivedProof, proof);
    assert.equal(bytes.byteLength, maxBytes);
    assert.equal(bytes[0], bytes.at(-1));
    paints.push([w, h, bytes[0], bytes.byteOffset - chunk.byteOffset]);
    return true;
  });
  assert.equal(result, 'ended');
  assert.deepEqual(paints, [[960, 540, 17, 20], [960, 540, 42, maxBytes + 40]]);
});

test('split records reuse one operation-local scratch buffer while preserving exact pixels and dimensions', async () => {
  const chunks = [];
  for (let i = 1; i <= 60; i++) {
    const bytes = frame(i, i % 2 ? 960 : 320, 540, i);
    for (let n = 0; n < bytes.length; n += 65531) chunks.push(bytes.subarray(n, n + 65531));
  }
  const buffers = new Set();
  let n = 0;
  const result = await read(chunks, (w, h, bytes) => {
    n++;
    assert.equal(bytes.length, w * h * 4);
    assert.equal(bytes[0], n);
    assert.equal(bytes.at(-1), n);
    buffers.add(bytes.buffer);
    return true;
  });
  assert.equal(result, 'ended');
  assert.equal(n, 60);
  assert.equal(buffers.size, 1);
});

test('split header, stale or oversized frame, partial payload and invalid continuation fail closed', async () => {
  const ok = frame(1, 8, 8, 4);
  let painted = 0;
  const paint = () => { painted++; return true; };
  assert.equal(await read([ok.subarray(0, 3), ok.subarray(3), ok], paint), 'unavailable');
  assert.equal(await read([frame(2, 961, 1, 0)], paint), 'unavailable');
  assert.equal(await read([ok], paint, { resume: proof, responseProof: 'broken' }), 'unavailable');
  await assert.rejects(read([ok.subarray(0, -1)], paint), /partial view record/);
  assert.equal(painted, 1);
});
