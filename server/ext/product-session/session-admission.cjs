'use strict';

// Account session cap. Within the cap, every live session stays.
// One login past the cap removes only the oldest other session.
// The incoming session is never the one removed. Extra legacy sessions
// beyond a single oldest eviction are left in place; this does not
// wipe the list. Not a device-binding deletion. Pro expiry still
// pauses extra bindings and does not delete them.

function admitSession(live, incoming, cap) {
  const limit = Number(cap);
  if (!Number.isInteger(limit) || limit < 1) return { ok: false, code: 'BAD_CAP' };
  if (!incoming || typeof incoming.id !== 'string' || incoming.id.length === 0 || !Number.isFinite(incoming.startedAt)) {
    return { ok: false, code: 'BAD_SESSION' };
  }
  const others = (Array.isArray(live) ? live : [])
    .filter((row) => row && typeof row.id === 'string' && row.id !== incoming.id && Number.isFinite(row.startedAt))
    .map((row) => ({ id: row.id, startedAt: row.startedAt }))
    .sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
  let evicted = null;
  if (others.length >= limit) {
    evicted = others.shift();
  }
  const kept = others.concat([{ id: incoming.id, startedAt: incoming.startedAt }]);
  return { ok: true, kept, evicted, evictedCount: evicted ? 1 : 0 };
}

module.exports = { admitSession };
