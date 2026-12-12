// AI adapter contract (K2.md item 3): channel switch, key validity,
// failure degradation. Validator/call injected; no real channel here.
export class AiAdapter {
  constructor({ enabled, validateKey, call, fallback }) {
    this.enabled = enabled === true; this.validateKey = validateKey; this.call = call; this.fallback = fallback;
  }
  async run(key, input) {
    if (!this.enabled) return { ok: false, degraded: true, reason: 'CHANNEL_CLOSED', output: this.fallback?.(input) };
    if (!(await this.validateKey(key))) return { ok: false, degraded: true, reason: 'KEY_INVALID', output: this.fallback?.(input) };
    try { return { ok: true, degraded: false, output: await this.call(input) }; }
    catch { return { ok: false, degraded: true, reason: 'CALL_FAILED', output: this.fallback?.(input) }; }
  }
}
