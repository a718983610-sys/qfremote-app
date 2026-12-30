'use strict';
// Relay wire codec (round12): chunking / reassembly / backpressure
// primitives shared by the server-side relay and the host-side
// forwarder.
//
// Why chunking: the cross-machine leg (LEA channel / bridge) is a
// message channel with a per-message cap far below the 256 KiB host
// frame cap (a 64 KiB clipboard paste expands past 85 KiB on the
// wire). Frames larger than one channel message are split into
// sequenced chunks and reassembled on the far side. Reassembly
// tolerates reordering and duplicates, is hard-capped in total bytes
// and chunk count, and expires incomplete streams -- a partial frame
// is never delivered upward.
//
// Channel contract (both directions):
//   channel.send(msgObject) -> boolean   // false = apply backpressure
//   channel.onMessage(cb)                // cb(msgObject)
//   channel.onClose(cb)
//   channel.close()
// Messages are plain JSON objects; the concrete LEA/bridge binding
// only has to move them. createTcpRelayChannel below is the candidate
// concrete binding (length-prefixed JSON over TCP) used to prove the
// codec over a real socket; production binding to the LEA/bridge
// session is registered residual, not claimed here.
const net = require('node:net');
const { randomUUID } = require('node:crypto');

const MAX_FRAME_BYTES = 262144;        // round10 host frame cap
const DEFAULT_CHUNK_BYTES = 16384;     // per channel message payload
const MAX_CHUNKS = 64;                 // 64*16KiB >> 256KiB frame cap
const REASSEMBLY_TTL_MS = 10000;

// Split one frame object into channel messages. Small frames travel
// as a single {relay:'frame'} message; large ones as sequenced
// {relay:'chunk'} messages carrying base64url slices of the frame's
// UTF-8 JSON. Returns null if the frame exceeds the host frame cap.
function encodeFrame(frame, { chunkBytes = DEFAULT_CHUNK_BYTES } = {}) {
  const raw = Buffer.from(JSON.stringify(frame), 'utf8');
  if (raw.length > MAX_FRAME_BYTES) return null;
  if (raw.length <= chunkBytes) return [{ relay: 'frame', frame }];
  const total = Math.ceil(raw.length / chunkBytes);
  if (total > MAX_CHUNKS) return null;
  const streamId = randomUUID();
  const out = [];
  for (let seq = 0; seq < total; seq++) {
    out.push({
      relay: 'chunk', streamId, seq, total,
      data: raw.subarray(seq * chunkBytes, (seq + 1) * chunkBytes)
        .toString('base64url'),
    });
  }
  return out;
}

// Stateful reassembler: feed channel messages, get whole frames out.
// onFrame(frame) for each completed frame; stats count drops.
function createReassembler({ onFrame, now = Date.now,
                             ttlMs = REASSEMBLY_TTL_MS } = {}) {
  const streams = new Map(); // streamId -> {total, parts, bytes, at}
  const stats = { frames: 0, chunks: 0, duplicates: 0, dropped: 0,
                  expired: 0 };
  function sweep() {
    const t = now();
    for (const [id, s] of streams) {
      if (t - s.at > ttlMs) { streams.delete(id); stats.expired++; }
    }
  }
  function feed(msg) {
    sweep();
    if (!msg || typeof msg !== 'object') { stats.dropped++; return; }
    if (msg.relay === 'frame') {
      if (!msg.frame || typeof msg.frame !== 'object') {
        stats.dropped++; return;
      }
      stats.frames++;
      onFrame(msg.frame);
      return;
    }
    if (msg.relay !== 'chunk' || typeof msg.streamId !== 'string' ||
        !Number.isSafeInteger(msg.seq) || !Number.isSafeInteger(msg.total) ||
        msg.total < 2 || msg.total > MAX_CHUNKS ||
        msg.seq < 0 || msg.seq >= msg.total ||
        typeof msg.data !== 'string') { stats.dropped++; return; }
    let s = streams.get(msg.streamId);
    if (!s) {
      if (streams.size >= 32) { stats.dropped++; return; }
      s = { total: msg.total, parts: new Map(), bytes: 0, at: now() };
      streams.set(msg.streamId, s);
    }
    if (s.total !== msg.total) { stats.dropped++; return; }
    if (s.parts.has(msg.seq)) { stats.duplicates++; return; }
    const part = Buffer.from(msg.data, 'base64url');
    s.bytes += part.length;
    if (s.bytes > MAX_FRAME_BYTES) {
      streams.delete(msg.streamId); stats.dropped++; return;
    }
    s.parts.set(msg.seq, part);
    s.at = now();
    stats.chunks++;
    if (s.parts.size < s.total) return;
    streams.delete(msg.streamId);
    const raw = Buffer.concat(
      Array.from({ length: s.total }, (_, i) => s.parts.get(i)));
    let frame;
    try { frame = JSON.parse(raw.toString('utf8')); } catch {
      stats.dropped++; return;
    }
    if (!frame || typeof frame !== 'object') { stats.dropped++; return; }
    stats.frames++;
    onFrame(frame);
  }
  return Object.freeze({ feed, stats: () => Object.freeze({ ...stats,
    openStreams: streams.size }) });
}

// Priority send queue with backpressure over a channel. Two lanes:
// 'consent' (consent challenges/decisions, handshake) always drains
// before 'inject' (inject/receipt), so an inject flood cannot starve
// a consent roundtrip inside its 15 s challenge window. send()
// returns false when the channel signals backpressure; the queue
// pauses until notifyDrain(). Queue caps are hard: enqueue returns
// false past the cap and the caller settles that frame honestly
// (never silently buffers unboundedly).
function createSendQueue({ channel, maxQueuedMessages = 256,
                           maxQueuedBytes = 4 * 1024 * 1024 } = {}) {
  const lanes = { consent: [], inject: [] };
  let queuedBytes = 0;
  let paused = false;
  const stats = { sent: 0, enqueued: 0, rejected: 0, pauses: 0 };
  const sizeOf = msg => Buffer.byteLength(JSON.stringify(msg), 'utf8');
  function drain() {
    if (paused) return;
    for (const lane of ['consent', 'inject']) {
      while (lanes[lane].length) {
        const msg = lanes[lane][0];
        let ok;
        try { ok = channel.send(msg); } catch { ok = false; }
        lanes[lane].shift();
        queuedBytes -= sizeOf(msg);
        stats.sent++;
        if (ok === false) { paused = true; stats.pauses++; return; }
      }
    }
  }
  function enqueue(lane, msg) {
    const total = lanes.consent.length + lanes.inject.length;
    const bytes = sizeOf(msg);
    if (total >= maxQueuedMessages ||
        queuedBytes + bytes > maxQueuedBytes) {
      stats.rejected++;
      return false;
    }
    lanes[lane === 'consent' ? 'consent' : 'inject'].push(msg);
    queuedBytes += bytes;
    stats.enqueued++;
    drain();
    return true;
  }
  return Object.freeze({
    enqueue,
    notifyDrain() { paused = false; drain(); },
    clear() {
      lanes.consent.length = 0; lanes.inject.length = 0;
      queuedBytes = 0; paused = false;
    },
    stats: () => Object.freeze({ ...stats,
      queued: lanes.consent.length + lanes.inject.length, queuedBytes }),
  });
}

// Candidate concrete channel: length-prefixed JSON over TCP.
// send() honours socket backpressure (write() === false); the owner
// wires socket 'drain' to queue.notifyDrain() via onDrain.
function createTcpRelayChannel(socket) {
  let buffer = Buffer.alloc(0);
  const messageCbs = [];
  const closeCbs = [];
  const drainCbs = [];
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 4) return;
      const len = buffer.readUInt32BE(0);
      if (len > MAX_FRAME_BYTES * 2) { socket.destroy(); return; }
      if (buffer.length < 4 + len) return;
      const body = buffer.subarray(4, 4 + len);
      buffer = buffer.subarray(4 + len);
      let msg;
      try { msg = JSON.parse(body.toString('utf8')); } catch { continue; }
      for (const cb of messageCbs) cb(msg);
    }
  });
  socket.on('drain', () => { for (const cb of drainCbs) cb(); });
  let closed = false;
  const fireClose = () => {
    if (closed) return; closed = true;
    for (const cb of closeCbs) cb();
  };
  socket.on('close', fireClose);
  socket.on('error', fireClose);
  return Object.freeze({
    send(msg) {
      const body = Buffer.from(JSON.stringify(msg), 'utf8');
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length, 0);
      return socket.write(Buffer.concat([head, body]));
    },
    onMessage(cb) { messageCbs.push(cb); },
    onClose(cb) { closeCbs.push(cb); },
    onDrain(cb) { drainCbs.push(cb); },
    close() { try { socket.destroy(); } catch { /* gone */ } },
  });
}

module.exports = { encodeFrame, createReassembler, createSendQueue,
  createTcpRelayChannel, MAX_FRAME_BYTES, DEFAULT_CHUNK_BYTES };
