'use strict';

const crypto = require('crypto');
const {performance}=require('node:perf_hooks');
const { tileRole } = require('./frame-assembler');
const { fpsForRtt } = require('./direct-lane');

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function unionCovers(screenW, screenH, rects) {
    if (!screenW || !screenH) return false;
    const xs = [0, screenW];
    for (const r of rects) {
        xs.push(Math.max(0, r.x), Math.min(screenW, r.x + r.w));
    }
    xs.sort((a, b) => a - b);
    const uniq = [];
    for (const x of xs) if (!uniq.length || uniq[uniq.length - 1] !== x) uniq.push(x);
    let area = 0;
    for (let i = 0; i < uniq.length - 1; i++) {
        const x0 = uniq[i];
        const x1 = uniq[i + 1];
        if (x1 <= x0) continue;
        const spans = [];
        for (const r of rects) {
            if (r.x <= x0 && r.x + r.w >= x1) {
                const y0 = Math.max(0, r.y);
                const y1 = Math.min(screenH, r.y + r.h);
                if (y1 > y0) spans.push([y0, y1]);
            }
        }
        spans.sort((a, b) => a[0] - b[0]);
        let end = 0;
        let cover = 0;
        for (const [y0, y1] of spans) {
            if (y1 <= end) continue;
            cover += y1 - Math.max(y0, end);
            end = y1;
        }
        area += cover * (x1 - x0);
    }
    return area >= screenW * screenH;
}

// Keep one immutable descriptor across consecutive repaint recipes. A blocked
// socket can skip a whole burst without converting discarded tiles to Base64.
// Own the bytes while conversion is deferred, then keep only the encoded text.
function rectView(x, y, w, h, sha256, strip, jpeg, encodedHeight) {
    let encoded = null;
    return Object.freeze({
        x, y, w, h, sha256, strip, ...(encodedHeight === h ? {} : {encodedHeight}),
        get jpegBase64() {
            if (encoded === null) {
                encoded = jpeg.toString('base64');
                jpeg = null;
            }
            return encoded;
        },
    });
}

function publicFrame(picture, extra) {
    return {
        seq: picture.seq,
        at: picture.at,
        width: picture.width,
        height: picture.height,
        kind: picture.kind,
        complete: true,
        impersonatesFull: false,
        jpeg: picture.kind === 'keyframe' ? picture.jpeg : null,
        rects: picture.rects,
        gap: picture.gap === true,
        black: picture.black === true,
        video: false,
        ...extra,
    };
}

function createFramePlane({ screenW = 0, screenH = 0, now = () => performance.now(), wallNow = Date.now, maxAgeMs = 30000 } = {}) {
    const state = {
        startedAt: now(), screenW, screenH, rects: [], complete: null, seq: 0, lastSourceSeq: null, lastArrival: null, reason: null,
        gaps: 0, awaitingKeyframe: false, staticFrames: 0, history: [],
    };
    function fail(code, extra) {
        return { ok: false, code, complete: false, impersonatesFull: false, video: false, ...extra };
    }
    function invalidate(reason) {
        state.rects = [];
        state.awaitingKeyframe = true;
        state.staticFrames = 0;
        state.reason = reason;
    }
    function watchdog() {
        // A quiet desktop legitimately sends no dirty rectangles. Time alone
        // cannot erase known pixels or force the next small delta to wait for
        // a new keyframe. Sequence gaps/resize/corruption still invalidate.
        return now() - (state.lastArrival ?? state.startedAt) >= maxAgeMs ? 'FRAME_STALLED' : state.reason;
    }
    function setScreen(w, h) {
        if (w === state.screenW && h === state.screenH) return { changed: false };
        state.screenW = w;
        state.screenH = h;
        state.rects = [];
        state.complete = null;
        state.history = [];
        state.lastArrival = null;
        state.startedAt = now();
        state.awaitingKeyframe = true;
        state.reason = "RESOLUTION_CHANGED";
        state.staticFrames = 0;
        return { changed: true, code: 'RESOLUTION_CHANGED' };
    }
    function screen() { return { w: state.screenW, h: state.screenH }; }
    // A fast subscriber may arrive after the initial KVM full frame. Reuse
    // only an exact-geometry JPEG on a pristine plane. This is separate
    // from ingest so incoming tiles cannot supply their own freshness clocks.
    function seedFullFrame({ jpeg, sourceSeq, ageMs, arrivedAt } = {}) {
        if (state.lastSourceSeq !== null || state.awaitingKeyframe) return fail('BASELINE_STARTED');
        if (!Number.isSafeInteger(sourceSeq) || sourceSeq < 0 ||
            !Number.isFinite(ageMs) || ageMs < 0 ||
            !Number.isFinite(arrivedAt) || arrivedAt < 0 ||
            tileRole(jpeg, state.screenW, state.screenH).role !== 'keyframe') {
            return fail('SEED_UNAVAILABLE');
        }
        return ingestTile({ jpeg, sourceSeq }, { ageMs, arrivedAt });
    }
    function ingest(tile) {
        return ingestTile(tile, null);
    }
    function ingestTile(tile, seed) {
        if (!tile || !Buffer.isBuffer(tile.jpeg)) {
            invalidate('FRAME_UNREADABLE');
            return fail('FRAME_UNREADABLE');
        }
        watchdog();
        const x = tile.x ?? 0, y = tile.y ?? 0;
        const sourceSeq = tile.sourceSeq ?? (state.lastSourceSeq === null ? 0 : state.lastSourceSeq + 1);
        if (!Number.isSafeInteger(sourceSeq) || sourceSeq < 0 ||
            (state.lastSourceSeq !== null && sourceSeq <= state.lastSourceSeq)) return fail('STALE_SEQ');
        if (state.lastSourceSeq !== null && sourceSeq > state.lastSourceSeq + 1) {
            state.gaps += 1;
            invalidate('FRAME_GAP');
        }
        state.lastSourceSeq = sourceSeq;
        const role = tileRole(tile.jpeg, state.screenW, state.screenH);
        const size = role.size;
        const keyframe = x === 0 && y === 0 && role.role === 'keyframe';
        if (!size || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) ||
            x < 0 || y < 0 || x + size.width > state.screenW || (!keyframe && y + size.height > state.screenH)) {
            invalidate('FRAME_UNREADABLE');
            return fail('FRAME_UNREADABLE');
        }
        const strip = !keyframe && (size.height <= 64 || role.strip === true);
        const w = size.width, h = keyframe ? state.screenH : size.height;
        let bytes = tile.jpeg.length;
        let area = w * h;
        const kept = [];
        if (!keyframe) {
            for (const r of state.rects) {
                // A removed rectangle is covered in its entirety by this tile.
                if (x <= r.x && y <= r.y && x + w >= r.x + r.w && y + h >= r.y + r.h) continue;
                bytes += r.bytes;
                area += r.w * r.h;
                kept.push(r);
            }
        }
        state.lastArrival = seed ? now() - seed.ageMs : now();
        if (kept.length >= 512 || bytes > 16 * 1024 * 1024) {
            invalidate('FRAME_BUDGET');
            return fail('FRAME_BUDGET');
        }
        const digest = sha256(tile.jpeg);
        const previous = state.rects.at(-1);
        const same = previous && previous.x === x && previous.y === y &&
            previous.w === w && previous.h === h && previous.sha256 === digest;
        const rect = same ? previous : {
            x, y, w, h, sha256: digest, strip, bytes: tile.jpeg.length,
            view: rectView(x, y, w, h, digest, strip, Buffer.from(tile.jpeg), size.height),
        };
        kept.push(rect);
        state.rects = kept;

        // A complete recipe cannot lose coverage by adding a tile and removing
        // only rectangles it replaces. After a gap, resize or keyframe request
        // invalidate() has cleared the old recipe. Allow a *new* contiguous
        // set of strips to recover only once it covers every pixel, even on
        // hosts that never send a single full-screen JPEG.
        const alreadyCovered = !state.awaitingKeyframe && state.complete !== null;
        const covered = keyframe || alreadyCovered ||
            (area >= state.screenW * state.screenH && unionCovers(state.screenW, state.screenH, kept));
        if (!covered) {
            if (state.awaitingKeyframe) return fail(state.reason || 'KEYFRAME_REQUIRED');
            return fail(strip ? 'STRIP_NOT_FULL' : 'REGION_NOT_FULL', {
                encodedWidth: w, encodedHeight: h, seq: state.complete && state.complete.seq,
            });
        }
        const contentChanged = !(alreadyCovered && same && state.complete.rects.length === kept.length &&
            state.complete.rects.every((r, i) => r === kept[i].view));
        // Appending can leave an ordered recipe unchanged only when its last
        // rectangle is replaced by the same bytes at the same coordinates.
        state.staticFrames = contentChanged ? 0 : state.staticFrames + 1;
        if (!contentChanged) {
            // Keep source/arrival observation clocks, but do not advance a
            // chargeable picture sequence or evict useful history on silence.
            return {ok:true,changed:false,frame:publicFrame(state.complete,{awaitingKeyframe:false,current:true})};
        }
        state.seq += 1;
        let black = false;
        if (keyframe && tile.jpeg.length < 4000) {
            const seen = new Set();
            for (let i = 0; i < tile.jpeg.length; i += 17) seen.add(tile.jpeg[i]);
            black = seen.size <= 8;
        }
        const picture = {
            seq: state.seq,
            at: seed ? seed.arrivedAt : wallNow(),
            width: state.screenW,
            height: state.screenH,
            kind: keyframe ? 'keyframe' : 'composite',
            jpeg: keyframe ? tile.jpeg : null,
            rects: Object.freeze(kept.map(r => r.view)),
            gap: state.gaps > 0,
            black,
        };
        state.complete = picture;
        state.awaitingKeyframe = false;
        state.reason = null;
        state.history.push(picture);
        if (state.history.length > 8) state.history.shift();
        return { ok: true, changed: contentChanged, frame: publicFrame(picture, { awaitingKeyframe: false, current: true }) };
    }
    function latest() {
        const diagnostic = watchdog();
        if (state.awaitingKeyframe) return fail(state.reason || "KEYFRAME_REQUIRED", {awaitingKeyframe:true});
        if (!state.complete) {
            const last = state.rects[state.rects.length - 1];
            return fail(last && last.strip ? 'STRIP_NOT_FULL' : 'NO_COMPLETE_FRAME', {
                encodedWidth: last && last.w, encodedHeight: last && last.h, awaitingKeyframe: state.awaitingKeyframe,
            });
        }
        return {
            ok: true,
            frame: publicFrame(state.complete, { awaitingKeyframe: state.awaitingKeyframe, current: !state.awaitingKeyframe,
                frameAgeMs: Math.max(0, now() - state.lastArrival), frameFresh: diagnostic !== 'FRAME_STALLED',
                ...(diagnostic === 'FRAME_STALLED' ? {diagnostic} : {}) }),
        };
    }
    // An explicitly requested historical snapshot may still be useful
    // while refreshing a static desktop. A resize clears the entire history.
    // No stream, pointer mapping or input decision uses this as live data.
    function available() {
        const view = latest();
        if (view.ok || !state.complete) return view;
        return {ok:true, stale:true, reason:view.code, frame:publicFrame(state.complete,
            {current:false,complete:false,historicalComplete:true,awaitingKeyframe:true})};
    }
    function region(box) {
        const current = latest();
        if (!current.ok) return current;
        const rects = state.complete.rects.filter((r) => r.x < box.x + box.w && r.x + r.w > box.x && r.y < box.y + box.h && r.y + r.h > box.y);
        if (!rects.length) return fail('REGION_EMPTY');
        return { ok: true, seq: state.complete.seq, rects, impersonatesFull: false, video: false };
    }
    function bySeq(n) {
        const found = state.history.find((p) => p.seq === n);
        if (!found) return fail('STALE_SEQ');
        const current=latest().ok && state.complete && state.complete.seq===n;
        return {ok:true,frame:publicFrame(found,{current,complete:current,historicalComplete:!current,awaitingKeyframe:state.awaitingKeyframe})};
    }
    function requestKeyframe() {
        invalidate("KEYFRAME_REQUIRED");
        return { ok: true, awaitingKeyframe: true, seq: state.complete && state.complete.seq };
    }
    function adapt(rttMs) {
        const base = fpsForRtt(rttMs);
        if (state.staticFrames >= 2) return { fps: 1, reason: 'static', bandwidth: 'hold' };
        return { fps: base.fps, reason: base.reason, bandwidth: 'live' };
    }
    return { ingest, seedFullFrame, latest, available, region, bySeq, requestKeyframe, setScreen, adapt, screen, watchdog };
}

module.exports = { createFramePlane, unionCovers };
