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

function rectView(r) {
    // A rect is immutable after ingest. Base64 is expensive for a full
    // 1080p tile; compute it once and reuse for every repaint recipe instead
    // of re-encoding all rects on every subsequent tile (the 2026-12-25
    // stream/snapshot timeout hot path).
    if (r.jpeg && r._jpegBase64 == null) r._jpegBase64 = r.jpeg.toString('base64');
    return {
        x: r.x, y: r.y, w: r.w, h: r.h, sha256: r.sha256, strip: r.strip === true,
        jpegBase64: r.jpeg ? r._jpegBase64 : null,
    };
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
        gaps: 0, awaitingKeyframe: false, lastHash: null, staticFrames: 0, history: [],
    };
    function fail(code, extra) {
        return { ok: false, code, complete: false, impersonatesFull: false, video: false, ...extra };
    }
    function invalidate(reason) {
        state.rects = [];
        state.awaitingKeyframe = true;
        state.reason = reason;
    }
    function watchdog() {
        if (now() - (state.lastArrival ?? state.startedAt) >= maxAgeMs) invalidate('FRAME_STALLED');
        return state.reason;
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
        state.lastHash = null;
        return { changed: true, code: 'RESOLUTION_CHANGED' };
    }
    function screen() { return { w: state.screenW, h: state.screenH }; }
    function ingest(tile) {
        if (!tile || !Buffer.isBuffer(tile.jpeg)) return fail('FRAME_UNREADABLE');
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
        if (!size || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0) {
            invalidate('FRAME_UNREADABLE');
            return fail('FRAME_UNREADABLE');
        }
        // JPEG encoders pad the bottom/right by up to one MCU row (16 px) or a
        // 8-row block, so a real 1920x1088 full frame legitimately covers a
        // 1920x1080 display. Refuse only frames that fall SHORT of the screen
        // or overflow it by more than that fixed padding allowance — the old
        // strict check marked every padded full frame unreadable, which is why
        // the plane never published a first frame and the stream stalled.
        const PAD = 32;
        const overW = (x + size.width) - state.screenW;
        const overH = (y + size.height) - state.screenH;
        if (overW > PAD || overH > PAD) {
            invalidate('FRAME_UNREADABLE');
            return fail('FRAME_UNREADABLE');
        }
        const keyframe = x === 0 && y === 0 && size.width === state.screenW &&
            overH >= 0 && overH <= PAD;
        if (state.awaitingKeyframe && !keyframe) return fail(state.reason || 'KEYFRAME_REQUIRED');
        const strip = !keyframe && (size.height <= 64 || role.strip === true);
        const digest = sha256(tile.jpeg);
        if (keyframe) state.rects = [];
        state.rects = state.rects.filter(r => !(x <= r.x && y <= r.y &&
            x + size.width >= r.x + r.w && y + size.height >= r.y + r.h));
        state.rects.push({x,y,w:size.width,h:size.height,sourceSeq,sha256:digest,jpeg:Buffer.from(tile.jpeg),strip});
        state.lastArrival = now();
        if (state.rects.length > 512 || state.rects.reduce((sum,r)=>sum+r.jpeg.length,0)>16*1024*1024) {
            invalidate('FRAME_BUDGET');
            return fail('FRAME_BUDGET');
        }
        const covered = keyframe || unionCovers(state.screenW, state.screenH, state.rects);
        if (!covered) {
            return fail(strip || size.height <= 64 ? 'STRIP_NOT_FULL' : 'REGION_NOT_FULL', {
                encodedWidth: size.width, encodedHeight: size.height, seq: state.complete && state.complete.seq,
            });
        }
        state.seq += 1;
        const compositeHash = sha256(Buffer.from(state.rects.map(r => [r.x,r.y,r.w,r.h,r.sha256].join(':')).join('|')));
        const changed = state.lastHash !== compositeHash;
        state.staticFrames = changed ? 0 : state.staticFrames + 1;
        state.lastHash = compositeHash;
        let black = false;
        if (keyframe && tile.jpeg.length < 4000) {
            const seen = new Set();
            for (let i = 0; i < tile.jpeg.length; i += 17) seen.add(tile.jpeg[i]);
            black = seen.size <= 8;
        }
        const picture = {
            seq: state.seq,
            at: wallNow(),
            width: state.screenW,
            height: state.screenH,
            kind: keyframe ? 'keyframe' : 'composite',
            jpeg: keyframe ? tile.jpeg : null,
            rects: state.rects.map(rectView),
            gap: state.gaps > 0,
            black,
        };
        state.complete = picture;
        state.awaitingKeyframe = false;
        state.reason = null;
        state.history.push(picture);
        if (state.history.length > 8) state.history.shift();
        return { ok: true, frame: publicFrame(picture, { awaitingKeyframe: false, current: true }) };
    }
    function latest() {
        watchdog();
        if (state.awaitingKeyframe) return fail(state.reason || "KEYFRAME_REQUIRED", {awaitingKeyframe:true});
        if (!state.complete) {
            const last = state.rects[state.rects.length - 1];
            return fail(last && last.strip ? 'STRIP_NOT_FULL' : 'NO_COMPLETE_FRAME', {
                encodedWidth: last && last.w, encodedHeight: last && last.h, awaitingKeyframe: state.awaitingKeyframe,
            });
        }
        return {
            ok: true,
            frame: publicFrame(state.complete, { awaitingKeyframe: state.awaitingKeyframe, current: !state.awaitingKeyframe }),
        };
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
    return { ingest, latest, region, bySeq, requestKeyframe, setScreen, adapt, screen, watchdog };
}

module.exports = { createFramePlane, unionCovers };
