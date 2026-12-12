import { assertIsolated } from './guard.mjs';
// Host session contract: open -> click/input -> elevate -> disconnect/reconnect.
// Transport is injected; real host E2E (K2.md item 1) plugs a real transport in.
export class HostSession {
  constructor({ transport, endpoint = null, sleep = ms => new Promise(r => setTimeout(r, ms)), maxReconnect = 3 }) {
    assertIsolated(endpoint);
    if (!transport || typeof transport.send !== 'function') throw new Error('K2_TRANSPORT_REQUIRED');
    this.transport = transport; this.sleep = sleep; this.maxReconnect = maxReconnect;
    this.state = 'idle'; this.elevated = false; this.attempts = 0;
  }
  async open(deviceId) {
    if (this.state === 'open') return { ok: true, state: this.state, reused: true };
    this.state = 'connecting';
    const r = await this.transport.send({ op: 'open', deviceId });
    if (!r?.ok) { this.state = 'idle'; return { ok: false, reason: r?.reason || 'OPEN_FAILED' }; }
    this.state = 'open'; this.deviceId = deviceId; this.attempts = 0;
    return { ok: true, state: this.state };
  }
  async #act(op, payload) {
    if (this.state !== 'open') return { ok: false, reason: 'SESSION_NOT_OPEN' };
    const r = await this.transport.send({ op, deviceId: this.deviceId, ...payload });
    return r?.ok ? { ok: true } : { ok: false, reason: r?.reason || 'ACT_FAILED' };
  }
  click(x, y) { return this.#act('click', { x, y }); }
  input(text) { return this.#act('input', { text }); }
  async elevate() {
    const r = await this.#act('elevate', {});
    if (r.ok) this.elevated = true;
    return r;
  }
  async disconnect() {
    if (this.state !== 'open') return { ok: true, state: this.state };
    await this.transport.send({ op: 'close', deviceId: this.deviceId });
    this.state = 'idle'; this.elevated = false;
    return { ok: true, state: this.state };
  }
  async reconnect() {
    // Restart-reconnect contract: exponential backoff, bounded attempts.
    while (this.attempts < this.maxReconnect) {
      this.attempts++;
      await this.sleep(100 * 2 ** (this.attempts - 1));
      const used = this.attempts;
      const r = await this.open(this.deviceId);
      if (r.ok) return { ok: true, attempts: used };
    }
    return { ok: false, reason: 'RECONNECT_EXHAUSTED', attempts: this.attempts };
  }
}
