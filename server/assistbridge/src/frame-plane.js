'use strict';

const crypto = require('crypto');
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
    return {
        x: r.x, y: r.y, w: r.w, h: r.h, sha256: r.sha256, strip: r.strip === true,
        jpegBase64: r.jpeg ? r.jpeg.toString('base64') : null,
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

function createFramePlane({ screenW = 0, screenH = 0 } = {}) {
    const state = {
        screenW, screenH, rects: [], complete: null, seq: 0, lastSourceSeq: 0,
        gaps: 0, awaitingKeyframe: false, lastHash: null, staticFrames: 0, history: [],
    };
    function fail(code, extra) {
        return { ok: false, code, complete: false, impersonatesFull: false, video: false, ...extra };
    }
    function setScreen(w, h) {
        if (w === state.screenW && h === state.screenH) return { changed: false };
        state.screenW = w;
        state.screenH = h;
        state.rects = [];
        state.complete = null;
        state.lastHash = null;
        return { changed: true, code: 'RESOLUTION_CHANGED' };
    }
    function screen() { return { w: state.screenW, h: state.screenH }; }
    function ingest(tile) {
        if (!tile || !Buffer.isBuffer(tile.jpeg)) return fail('FRAME_UNREADABLE');
        const x = Number.isFinite(tile.x) ? tile.x : 0;
        const y = Number.isFinite(tile.y) ? tile.y : 0;
        const sourceSeq = Number.isFinite(tile.sourceSeq) ? tile.sourceSeq : state.lastSourceSeq + 1;
        if (state.lastSourceSeq && sourceSeq < state.lastSourceSeq) return fail('STALE_SEQ', { seq: state.complete && state.complete.seq });
        if (state.lastSourceSeq && sourceSeq > state.lastSourceSeq + 1) state.gaps += 1;
        state.lastSourceSeq = sourceSeq;
        const role = tileRole(tile.jpeg, state.screenW, state.screenH);
        const size = role.size;
        if (!size) return fail('FRAME_UNREADABLE');
        const strip = role.role === 'region' && (role.strip === true || size.height <= 64);
        state.rects = state.rects.filter((r) => !(r.x === x && r.y === y && r.w === size.width && r.h === size.height));
        const digest = sha256(tile.jpeg);
        state.rects.push({ x, y, w: size.width, h: size.height, sourceSeq, sha256: digest, jpeg: tile.jpeg, strip });
        const keyframe = role.role === 'keyframe' && x === 0 && y === 0;
        if (keyframe) state.rects = [state.rects[state.rects.length - 1]];
        const covered = keyframe || unionCovers(state.screenW, state.screenH, state.rects);
        if (!covered) {
            return fail(strip || size.height <= 64 ? 'STRIP_NOT_FULL' : 'REGION_NOT_FULL', {
                encodedWidth: size.width, encodedHeight: size.height, seq: state.complete && state.complete.seq,
            });
        }
        state.seq += 1;
        const changed = state.lastHash !== digest;
        state.staticFrames = changed ? 0 : state.staticFrames + 1;
        if (keyframe) state.lastHash = digest;
        let black = false;
        if (keyframe && tile.jpeg.length < 4000) {
            const seen = new Set();
            for (let i = 0; i < tile.jpeg.length; i += 17) seen.add(tile.jpeg[i]);
            black = seen.size <= 8;
        }
        const picture = {
            seq: state.seq,
            at: Date.now(),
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
        state.history.push(picture);
        if (state.history.length > 8) state.history.shift();
        return { ok: true, frame: publicFrame(picture, { awaitingKeyframe: false, current: true }) };
    }
    function latest() {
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
        if (!state.complete) return fail('NO_COMPLETE_FRAME');
        const rects = state.complete.rects.filter((r) => r.x < box.x + box.w && r.x + r.w > box.x && r.y < box.y + box.h && r.y + r.h > box.y);
        if (!rects.length) return fail('REGION_EMPTY');
        return { ok: true, seq: state.complete.seq, rects, impersonatesFull: false, video: false };
    }
    function bySeq(n) {
        const found = state.history.find((p) => p.seq === n);
        if (!found) return fail('STALE_SEQ');
        return { ok: true, frame: publicFrame(found, { current: state.complete && state.complete.seq === n, awaitingKeyframe: state.awaitingKeyframe }) };
    }
    function requestKeyframe() {
        state.awaitingKeyframe = true;
        return { ok: true, awaitingKeyframe: true, seq: state.complete && state.complete.seq };
    }
    function adapt(rttMs) {
        const base = fpsForRtt(rttMs);
        if (state.staticFrames >= 2) return { fps: 1, reason: 'static', bandwidth: 'hold' };
        return { fps: base.fps, reason: base.reason, bandwidth: 'live' };
    }
    return { ingest, latest, region, bySeq, requestKeyframe, setScreen, adapt, screen };
}

module.exports = { createFramePlane, unionCovers };
