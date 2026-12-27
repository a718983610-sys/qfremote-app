'use strict';
// Frame assembler for the assistant control bridge (P4, view-only).
//
// Snapshot model (honest, no fabrication):
//   - The (0,0) tile was a full-screen JPEG in the scoped sample.
//     VERIFIED against recorded live tiles (ruling §11.1; see
//     IMPLEMENTATION-REPORT.md §3): in two independent live-proven
//     sessions the (0,0) tiles decode to full-screen JPEG dimensions
//     (1024x768) while delta tiles decode to small regions (32x64).
//     Staging must re-confirm this on each run by comparing the (0,0)
//     JPEG dimensions against the cmd-7 screen size (screenW/screenH).
//     The claim is therefore VERIFIED_SCOPED, not assumed.
//   - maxw/q query params are accepted and validated (480–2560 / 30–90 per
//     DESIGN §5) but the frame is returned at the agent's native size and
//     quality. The JPEG header can identify encoded dimensions and table
//     values, NOT the encoder's quality slider or applied policy. Rescale/
//     re-encode is deferred (needs a JPEG codec on the server).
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

function jpegSize(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 8 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    let p = 2;
    while (p + 4 < buf.length && p < 65536) {
        if (buf[p] !== 0xff) { p += 1; continue; }
        const marker = buf[p + 1];
        if (marker === 0xd9 || marker === 0xda) return null;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
        const len = buf.readUInt16BE(p + 2);
        if (len < 2 || p + 2 + len > buf.length) return null;
        if (marker === 0xc0 || marker === 0xc2) {
            if (len < 8) return null;
            const height = buf.readUInt16BE(p + 5);
            const width = buf.readUInt16BE(p + 7);
            if (!width || !height) return null;
            return { width, height };
        }
        p += 2 + len;
    }
    return null;
}

// A (0,0) tile is not a full screen unless its encoded size covers the
// display. 1920x32 and 1024x64 are strips. No SOF means the legacy path
// (tests and agents that do not send a readable header).
function tileRole(jpeg, screenW, screenH) {
    const size = jpegSize(jpeg);
    if (!size || !screenW || !screenH) return { role: 'legacy', size };
    // JPEG encoders pad the last MCU row. A real full frame can therefore be
    // logically 1920x1080 while its SOF is 1920x1088. Extra rows are harmless
    // (they cover the whole screen); a frame SHORTER than the logical display
    // (for example old 1920x984 after the work area grows to 1080) is missing
    // bottom pixels and must never become the current full frame.
    if (size.width === screenW && size.height >= screenH && size.height - screenH <= 32) {
        return { role: 'keyframe', size };
    }
    const strip = size.height <= 64 || size.height < screenH * 0.25 || size.width < screenW * 0.25;
    return { role: 'region', size, strip };
}

// Ordinary snapshot: a strip is refused immediately. Do not enter the
// refresh wait, and do not hand the strip bytes out as the picture.
// A previous keyframe still uses the existing snapshot path.
function ordinarySnapshotDecision(snap, kvm) {
    const region = kvm && kvm.lastRegion;
    if (region && !(snap && snap.jpeg)) {
        return {
            action: 'refuse',
            code: region.strip ? 'strip-not-full' : 'region-not-full',
            waited: false,
            impersonatesFull: false,
            encodedWidth: region.w,
            encodedHeight: region.h,
        };
    }
    return { action: 'legacy', waited: false, impersonatesFull: false };
}

function mapPointer({ x, y, space, clientW, clientH, screenW, screenH, display } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, code: 'bad-pointer' };
    const view = display && Number.isFinite(display.w) && Number.isFinite(display.h)
        ? display
        : { x: 0, y: 0, w: screenW, h: screenH };
    if (!Number.isFinite(view.w) || !Number.isFinite(view.h) || view.w <= 0 || view.h <= 0) {
        return { ok: false, code: 'bad-screen' };
    }
    let px = x;
    let py = y;
    if (space === 'client') {
        if (!Number.isFinite(clientW) || !Number.isFinite(clientH) || clientW <= 0 || clientH <= 0) {
            return { ok: false, code: 'bad-pointer' };
        }
        px = (x / clientW) * view.w;
        py = (y / clientH) * view.h;
    } else if (space && space !== 'screen') {
        return { ok: false, code: 'bad-pointer' };
    }
    const ox = Number.isFinite(view.x) ? view.x : 0;
    const oy = Number.isFinite(view.y) ? view.y : 0;
    if (!Number.isFinite(screenW) || !Number.isFinite(screenH) || screenW<=0 || screenH<=0 ||
        ox<0 || oy<0 || ox+view.w>screenW || oy+view.h>screenH) return {ok:false,code:'display-outside-screen'};
    const sx = Math.round(ox + px);
    const sy = Math.round(oy + py);
    if (sx < ox || sy < oy || sx >= ox + view.w || sy >= oy + view.h) return { ok: false, code: 'pointer-outside' };
    return { ok: true, x: sx, y: sy, display: { x: ox, y: oy, w: view.w, h: view.h } };
}

// Read only the existing frame header, not pixels or EXIF. Restrict the
// observation to 8-bit baseline, one scan, all components. No decode, no
// JPEG quality estimate, no inferred bitrate/FPS, no control-plane ACK.
function jpegParameters(snap) {
    const b = snap.jpeg;
    if (snap.frameComplete !== true || snap.frameFresh !== true || snap.stale !== false ||
        !Number.isSafeInteger(snap.sessionGeneration) || snap.sessionGeneration < 1 ||
        !Buffer.isBuffer(b) || b.length < 8 || b.readUInt16BE(0) !== 0xffd8 ||
        b.readUInt16BE(b.length - 2) !== 0xffd9) return null;
    const limit = Math.min(b.length - 2, 65536);
    const tables = new Map(), components = new Map();
    let width, height, p = 2;
    for (let i = 0; i < 128 && p + 4 <= limit; i++) {
        if (b[p++] !== 0xff) return null;
        const marker = b[p++];
        const length = b.readUInt16BE(p), start = p + 2;
        p += length;
        if (length < 2 || p > limit) return null;
        if (marker === 0xdb) { // DQT: selector + 64 nonzero 8-bit coefficients.
            if (start === p || (p - start) % 65) return null;
            for (let j = start; j < p; j += 65) {
                const id = b[j];
                if (id > 3 || tables.has(id) || b.subarray(j + 1, j + 65).includes(0)) return null;
                tables.set(id, b.subarray(j, j + 65));
            }
        } else if (marker === 0xc0) { // SOF0: do not mistake a delta tile for the full display.
            if (components.size || length < 11 || b[start] !== 8) return null;
            height = b.readUInt16BE(start + 1); width = b.readUInt16BE(start + 3);
            const n = b[start + 5];
            if (!width || !height || width !== snap.width || height < snap.height || height - snap.height > 32 ||
                (n !== 1 && n !== 3) || length !== 8 + 3 * n) return null;
            for (let j = start + 6; j < p; j += 3) {
                const h = b[j + 1] >> 4, v = b[j + 1] & 15;
                if (components.has(b[j]) || h < 1 || h > 4 || v < 1 || v > 4) return null;
                components.set(b[j], b[j + 2]);
            }
        } else if (marker === 0xda) { // SOS: every component must use a known table.
            if (!components.size || length !== 6 + 2 * components.size || b[start] !== components.size ||
                b[p - 3] !== 0 || b[p - 2] !== 63 || b[p - 1] !== 0 || p >= b.length - 2) return null;
            const used = new Set();
            for (let j = start + 1; j < p - 3; j += 2) {
                const id = components.get(b[j]);
                if (!tables.has(id)) return null;
                used.add(id);
                components.delete(b[j]);
            }
            const selected = [...used].sort().map(id => tables.get(id));
            return {
                'X-Bridge-Encoded-Width': String(width),
                'X-Bridge-Encoded-Height': String(height),
                'X-Bridge-Jpeg-Dqt-DC': selected.map(t => t[0] + ':' + t[1]).join(','),
                'X-Bridge-Jpeg-Dqt-Sha256': sha256(Buffer.concat(selected)),
            };
        } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xfe, 0xdd, 0xc4].includes(marker)) {
            return null; // Only skip APP, COM, DRI and DHT. Unknown formats stay unreported.
        }
    }
    return null;
}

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
    const parameters = jpegParameters(snap);
    const encoded = snap.jpeg ? jpegSize(snap.jpeg) : null;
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
        'X-Bridge-Frame-Encoded-Width': encoded ? String(encoded.width) : '',
        'X-Bridge-Frame-Encoded-Height': encoded ? String(encoded.height) : '',
        // q50 in the outbound compression request is not a measured value.
        'X-Bridge-Frame-Quality': 'unknown',
        'X-Bridge-Frame-Parameters': parameters ? 'jpeg-sof0-dqt' : 'unavailable',
        ...parameters,
        'X-Bridge-Frame-Scaled': 'false',
        'X-Bridge-Frame-Sha256': snap.jpeg ? sha256(snap.jpeg) : '',
        'X-Bridge-Frame-Bytes': snap.jpeg ? String(snap.jpeg.length) : '0',
    };
    if (maxw != null) headers['X-Bridge-Requested-Maxw'] = String(maxw);
    if (q != null) headers['X-Bridge-Requested-Q'] = String(q);
    if (!snap.jpeg) return { status: 'no-frame', headers, jpeg: null };
    if (encoded && (encoded.width !== snap.width || encoded.height < snap.height || encoded.height - snap.height > 32)) {
        // Markers/headers alone are not enough: never return a picture with a
        // different encoded geometry under the current screen dimensions.
        headers['X-Bridge-Frame-Dimension-Mismatch'] = 'true';
        return { status: 'dimension-mismatch', headers, jpeg: null };
    }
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

module.exports = { zoneOf, sha256, snapshotResponse, replayTiles, jpegSize, tileRole, ordinarySnapshotDecision, mapPointer };
