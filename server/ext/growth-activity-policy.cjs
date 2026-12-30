'use strict';
const ACTIVITY_END = Date.parse('2030-01-02T00:00:00+08:00');
function activityStatus(now, launched, ledger) {
  if (!Number.isSafeInteger(now) || now <= 0) return null;
  if (now >= ACTIVITY_END) return { state: 'ended', endsAt: ACTIVITY_END };
  if (!launched) return { state: 'not_launched', endsAt: ACTIVITY_END };
  if (!ledger) return null;
  try {
    if (ledger.availabilityError()) return null;
    const status = ledger.activity(now);
    if (!status || !['open', 'ended', 'not_launched'].includes(status.state)) return null;
    return { ...status, endsAt: ACTIVITY_END };
  } catch { return null; }
}
module.exports = { ACTIVITY_END, activityStatus };
