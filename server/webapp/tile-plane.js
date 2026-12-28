/* Video tile plane. Browser global QFTiles and CommonJS.
   Snapshot sessions do not consume tiles. Thresholds match quality-core. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QFTiles = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var HEALTHY_RTT = 150;
  var BAD_RTT = 300;
  var SEVERE_RTT = 800;

  function fpsForRtt(rttMs) {
    var rtt = Number(rttMs);
    if (!isFinite(rtt) || rtt < 0) return { fps: 30, reason: 'unknown-rtt' };
    if (rtt < 40) return { fps: 30, reason: 'fast' };
    if (rtt < 80) return { fps: 20, reason: 'ok' };
    if (rtt < 150) return { fps: 12, reason: 'slow' };
    if (rtt < 300) return { fps: 8, reason: 'congested' };
    return { fps: 4, reason: 'very-congested' };
  }

  function qualifyRtt(rttMs) {
    var rtt = Number(rttMs);
    var pace = fpsForRtt(rtt);
    if (!isFinite(rtt) || rtt < 0) return { ok: false, code: 'RTT', grade: 'unknown', fps: pace.fps };
    if (rtt > SEVERE_RTT) return { ok: false, code: 'SEVERE', grade: 'severe', fps: pace.fps };
    if (rtt > BAD_RTT) return { ok: false, code: 'BAD', grade: 'bad', fps: pace.fps };
    if (rtt < HEALTHY_RTT) return { ok: true, code: 'HEALTHY', grade: 'healthy', fps: pace.fps };
    return { ok: true, code: 'OK', grade: 'ok', fps: pace.fps };
  }

  function createTilePlane() {
    var sessions = new Map();
    function get(id) { return sessions.get(id) || null; }
    return {
      open: function (id, channel) {
        id = String(id || '');
        if (!id) return { ok: false, code: 'NO_SESSION', consumed: 0 };
        if (channel !== 'video') return { ok: false, code: 'NOT_VIDEO', consumed: 0 };
        if (sessions.has(id)) return { ok: false, code: 'DUPLICATE', consumed: get(id).consumed };
        sessions.set(id, {
          id: id, channel: 'video', seq: 0, consumed: 0, dropped: 0,
          connectedAt: null, firstAt: null, fps: 8, rttMs: null
        });
        return { ok: true, id: id, channel: 'video', consumed: 0 };
      },
      markConnected: function (id, t) {
        var s = get(id);
        if (!s || s.connectedAt != null) return { ok: false };
        s.connectedAt = Number(t);
        return { ok: true };
      },
      feed: function (id, tiles, opts) {
        var s = get(id);
        if (!s) return { ok: false, code: 'NO_SESSION', consumed: 0 };
        opts = opts || {};
        var qual = qualifyRtt(opts.rttMs);
        s.fps = qual.fps;
        s.rttMs = opts.rttMs;
        var list = Array.isArray(tiles) ? tiles : [];
        var accepted = 0;
        for (var i = 0; i < list.length; i++) {
          var tile = list[i] || {};
          var seq = Number(tile.seq);
          var owner = tile.session ? String(tile.session) : String(id);
          if (owner !== String(id) || !isFinite(seq) || seq !== s.seq + 1) {
            s.dropped += 1;
            continue;
          }
          var bytes = Number(tile.bytes) || 0;
          if (qual.code === 'SEVERE' && bytes > 2048) {
            s.dropped += 1;
            s.seq = seq;
            continue;
          }
          s.seq = seq;
          s.consumed += 1;
          accepted += 1;
          if (s.firstAt == null && tile.t != null) s.firstAt = Number(tile.t);
        }
        return {
          ok: true,
          consumed: s.consumed,
          dropped: s.dropped,
          accepted: accepted,
          fps: s.fps,
          grade: qual.code,
          alive: true,
          firstFrameMs: (s.connectedAt != null && s.firstAt != null) ? (s.firstAt - s.connectedAt) : null
        };
      },
      foreignConsumed: function (id) {
        var n = 0;
        sessions.forEach(function (s, sid) { if (sid !== id) n += s.consumed; });
        return n;
      }
    };
  }

  var shared = createTilePlane();

  function attachSession(ctx) {
    if (!ctx || ctx.channel !== 'video') return { ok: false, code: 'NOT_VIDEO', consumed: 0 };
    return shared.open(String(ctx.nodeid || ctx.name || ''), 'video');
  }

  return {
    HEALTHY_RTT: HEALTHY_RTT,
    BAD_RTT: BAD_RTT,
    SEVERE_RTT: SEVERE_RTT,
    fpsForRtt: fpsForRtt,
    qualifyRtt: qualifyRtt,
    createTilePlane: createTilePlane,
    attachSession: attachSession
  };
});
