// Host snapshot contract (K2.md item 6): Win/Android/browser frame
// snapshot over the injected transport. Real host capture plugs in at
// transport.send({op:'snapshot'}); this layer only pins frame shape,
// monotonic sequence and staleness so a frozen/old frame can never be
// reported as live. NOT real-device evidence.
import { assertIsolated } from './guard.mjs';

export const SNAPSHOT_PLATFORMS = Object.freeze(['windows', 'android', 'browser']);
const HASH_RE = /^[a-f0-9]{64}$/;

export function validateFrame(frame, { lastSeq = -1, now = Date.now(), maxAgeMs = 10000 } = {}) {
  if (!frame || typeof frame !== 'object') return { ok: false, reason: 'FRAME_MISSING' };
  if (!SNAPSHOT_PLATFORMS.includes(frame.platform)) return { ok: false, reason: 'BAD_PLATFORM' };
  if (!Number.isSafeInteger(frame.seq) || frame.seq < 0) return { ok: false, reason: 'BAD_SEQ' };
  if (frame.seq <= lastSeq) return { ok: false, reason: 'STALE_SEQ', seq: frame.seq, lastSeq };
  if (!Number.isInteger(frame.width) || frame.width <= 0 || frame.width > 16384) return { ok: false, reason: 'BAD_WIDTH' };
  if (!Number.isInteger(frame.height) || frame.height <= 0 || frame.height > 16384) return { ok: false, reason: 'BAD_HEIGHT' };
  if (typeof frame.hash !== 'string' || !HASH_RE.test(frame.hash)) return { ok: false, reason: 'BAD_HASH' };
  if (!Number.isFinite(frame.capturedAt) || frame.capturedAt > now || now - frame.capturedAt > maxAgeMs)
    return { ok: false, reason: 'STALE_FRAME', capturedAt: frame.capturedAt };
  return { ok: true, seq: frame.seq };
}

export class SnapshotChannel {
  constructor({ transport, endpoint = null, now = () => Date.now(), maxAgeMs = 10000 }) {
    assertIsolated(endpoint);
    if (!transport || typeof transport.send !== 'function') throw new Error('K2_TRANSPORT_REQUIRED');
    this.transport = transport; this.now = now; this.maxAgeMs = maxAgeMs;
    this.lastSeq = -1; this.lastHash = null;
  }
  async capture(deviceId, platform) {
    if (!SNAPSHOT_PLATFORMS.includes(platform)) return { ok: false, reason: 'BAD_PLATFORM' };
    const r = await this.transport.send({ op: 'snapshot', deviceId, platform, afterSeq: this.lastSeq });
    if (!r?.ok) return { ok: false, reason: r?.reason || 'SNAPSHOT_FAILED' };
    const frame = { ...r.frame, platform: r.frame?.platform ?? platform };
    if (frame.platform !== platform) return { ok: false, reason: 'PLATFORM_MISMATCH' };
    const v = validateFrame(frame, { lastSeq: this.lastSeq, now: this.now(), maxAgeMs: this.maxAgeMs });
    if (!v.ok) return v;
    const changed = frame.hash !== this.lastHash;
    this.lastSeq = frame.seq; this.lastHash = frame.hash;
    return { ok: true, seq: frame.seq, width: frame.width, height: frame.height, hash: frame.hash, changed };
  }
}
