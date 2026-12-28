'use strict';

// Package-loadable pipe bridge body. Named-pipe transport stays in QFRLEA.
// This file does not require anything outside the Windows package.
// Input events are queued and drained on the next turn, never awaited inline.

function createPipeBridge() {
  const q = [];
  let draining = false;
  return {
    encode(obj) {
      const line = JSON.stringify(obj);
      if (line.length > 65536) return { ok: false, code: 'TOO_BIG' };
      return { ok: true, frame: line + '\n' };
    },
    decode(frame) {
      const line = String(frame || '').replace(/\r?\n$/, '');
      if (!line) return { ok: false, code: 'EMPTY' };
      try { return { ok: true, msg: JSON.parse(line) }; }
      catch (e) { return { ok: false, code: 'BAD_JSON' }; }
    },
    enqueue(obj) {
      const enc = this.encode(obj);
      if (!enc.ok) return enc;
      q.push(enc.frame);
      return { ok: true, queued: q.length, blocked: false };
    },
    drain(handler) {
      if (draining) return { ok: true, skipped: true };
      draining = true;
      const batch = q.splice(0, q.length);
      setImmediate(() => {
        try { batch.forEach((frame) => handler(this.decode(frame))); }
        finally { draining = false; }
      });
      return { ok: true, scheduled: batch.length, blocked: false };
    }
  };
}

function createCompanionBridge() {
  const bridge = createPipeBridge();
  const inputQueue = [];
  return {
    bridge,
    postInput(ev) {
      inputQueue.push({ t: Date.now(), ev });
      const queued = bridge.enqueue({ op: 'input', ev });
      return { ok: queued.ok === true, blocked: false, depth: inputQueue.length };
    },
    pendingInputs() { return inputQueue.length; }
  };
}

module.exports = { createPipeBridge, createCompanionBridge };
