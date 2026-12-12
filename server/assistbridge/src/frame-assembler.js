'use strict';
// Frame assembler for the assistant control bridge (P4, view-only).
//
// Snapshot model (honest, no fabrication):
//   - The agent's (0,0) tile IS the full-screen JPEG (q50, native size).
//     VERIFIED against recorded live tiles (ruling §11.1; see
//     IMPLEMENTATION-REPORT.md §3): in two independent live-proven
//     sessions the (0,0) tiles decode to full-screen JPEG dimensions
//     (1024x768) while delta tiles decode to small regions (32x64).
//     Staging must re-confirm this on each run by comparing the (0,0)
//     JPEG dimensions against the cmd-7 screen size (screenW/screenH).
//     The claim is therefore VERIFIED_SCOPED, not assumed.
//   - maxw/q query params are accepted and validated (480–2560 / 30–90 per
//     DESIGN §5) but the frame is returned at the agent's native size and
//     quality; the response headers state the ACTUAL width/height/quality so
//     no caller can mistake it for a rescaled frame. Rescale/re-encode is a
//     deferred P4 item (needs a JPEG codec on the server).
//   - frameComplete is only true when a (0,0) frame exists AND the tile
//     stream has been quiet >= quietMs. Anything else returns the latest
//     frame with frameComplete=false — never a fabricated frame.
//   - P2 (BRIDGE-IDLE-FREEZE): frameComplete (structural) and frameFresh
//     (recently verified) are SEPARATE. A frame can be complete but stale.
//     This module is the HTTP-facing boundary, so it applies the ruling
//     §11.1 conservative compatibility rule: when the picture is stale,
//     the response MUST NOT carry a success marker an old caller could
//     read as "current complete frame" — status becomes 'stale' and
//     X-Bridge-Frame-Complete is reported 'false' even though the cached
//     frame is structurally complete. New callers must read
//     X-Bridge-Frame-Fresh / X-Bridge-Stale / X-Bridge-Frame-Age-Ms to
//     distinguish. The jpeg bytes are still included in the record so P3
//     can serve an explicitly requested history-diagnosis picture; the
//     HTTP routing decision (200 vs 503/504/410) belongs to P3 — until P3
//     lands, bridge.js still emits stale frames as 200 (known interim gap,
//     see IMPLEMENTATION-REPORT.md §6).
//
// Zone helper: semantic audit logs record mouse coordinates only as a
// nine-grid zone (DESIGN §8.1), never exact pixels.
const crypto = require('crypto');

function zoneOf(x, y, screenW, screenH) {
    if (!screenW || !screenH) return 'unknown';
    const col = x < screenW / 3 ? 'left' : (x < 2 * screenW / 3 ? 'center' : 'right');
    const row = y < screenH / 3 ? 'top' : (y < 2 * screenH / 3 ? 'middle' : 'bottom');
    return row + '-' + col;
}

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

// Build a snapshot record from a KVM session's snapshot() output.
// Returns the HTTP response shape: { status, headers, jpeg }.
// If no frame exists yet: status 'no-frame', jpeg null.
// Statuses: 'complete' (structurally complete AND fresh),
// 'stale' (a frame exists but is past the freshness window — the jpeg is
// still included for P3's explicit history-diagnosis path, but the status
// and X-Bridge-Frame-Complete='false' MUST NOT be read as a current
// complete frame), 'partial' (frame exists, fresh, not yet quiet-complete).
// P2: all shared-contract §四 freshness fields are exposed as headers.
function snapshotResponse(snap, { maxw, q } = {}) {
    // Conservative compatibility (ruling §11.1): a stale picture is never
    // advertised as a current complete frame to callers that only know the
    // old frameComplete field — even when the cached frame is
    // structurally complete.
    const effectiveComplete = !!(snap.frameComplete && snap.frameFresh);
    const headers = {
        'X-Bridge-Frame-Complete': String(effectiveComplete),
        'X-Bridge-Frame-Fresh': String(!!snap.frameFresh),
        'X-Bridge-Stale': String(!!snap.stale),
        'X-Bridge-Frame-Age-Ms': snap.frameAgeMs != null ? String(snap.frameAgeMs) : '',
        'X-Bridge-Captured-At': snap.capturedAt ? String(snap.capturedAt) : '',
        'X-Bridge-Content-Changed-At': snap.contentChangedAt ? String(snap.contentChangedAt) : '',
        'X-Bridge-Last-Tile-At': snap.lastTileAt ? String(snap.lastTileAt) : '',
        'X-Bridge-Last-Full-Refresh-At': snap.lastFullRefreshAt ? String(snap.lastFullRefreshAt) : '',
        'X-Bridge-Last-Refresh-Requested-At': snap.lastRefreshRequestedAt ? String(snap.lastRefreshRequestedAt) : '',
        'X-Bridge-Last-Refresh-Verified-At': snap.lastRefreshVerifiedAt ? String(snap.lastRefreshVerifiedAt) : '',
        'X-Bridge-Desktop-Health': snap.desktopHealth ? String(snap.desktopHealth) : '',
        'X-Bridge-Session-Generation': snap.sessionGeneration != null ? String(snap.sessionGeneration) : '',
        'X-Bridge-Frame-Width': String(snap.width || 0),
        'X-Bridge-Frame-Height': String(snap.height || 0),
        // Actuals, not requested values: the agent's native frame.
        'X-Bridge-Frame-Quality': '50',
        'X-Bridge-Frame-Scaled': 'false',
        'X-Bridge-Frame-Sha256': snap.jpeg ? sha256(snap.jpeg) : '',
        'X-Bridge-Frame-Bytes': snap.jpeg ? String(snap.jpeg.length) : '0',
    };
    if (maxw != null) headers['X-Bridge-Requested-Maxw'] = String(maxw);
    if (q != null) headers['X-Bridge-Requested-Q'] = String(q);
    if (!snap.jpeg) return { status: 'no-frame', headers, jpeg: null };
    if (snap.stale) return { status: 'stale', headers, jpeg: snap.jpeg };
    return { status: snap.frameComplete ? 'complete' : 'partial', headers, jpeg: snap.jpeg };
}

// Offline replay helper (tests + verification): feed recorded tile JPEGs
// (name pattern t<seq>_<x>_<y>.jpg) into a KvmSession-like tile store and
// return the assembled (0,0) full frame. Used by tests to prove the
// assembler against the 2026-10-29 recorded tiles without a live agent.
function replayTiles(tileFiles) {
    // tileFiles: [{x, y, jpeg: Buffer}]
    let full = null;
    for (const t of tileFiles) {
        if (t.x === 0 && t.y === 0) full = t;
    }
    return full;
}

module.exports = { zoneOf, sha256, snapshotResponse, replayTiles };
