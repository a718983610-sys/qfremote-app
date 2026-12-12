// Moderation loop contract (K2.md item 4): submit -> review ->
// effective/rejected -> record. Idempotent submit by client token.
export class ModerationLoop {
  constructor() { this.items = new Map(); this.records = []; }
  submit(token, payload) {
    if (this.items.has(token)) return { ok: true, deduped: true, item: this.items.get(token) };
    const item = { token, payload, status: 'pending' };
    this.items.set(token, item); this.records.push({ token, event: 'submitted' });
    return { ok: true, deduped: false, item };
  }
  decide(token, approve, reason = '') {
    const item = this.items.get(token);
    if (!item) return { ok: false, reason: 'NOT_FOUND' };
    if (item.status !== 'pending') return { ok: false, reason: 'ALREADY_DECIDED', status: item.status };
    item.status = approve ? 'effective' : 'rejected'; item.reason = reason;
    this.records.push({ token, event: item.status, reason });
    return { ok: true, item };
  }
}
