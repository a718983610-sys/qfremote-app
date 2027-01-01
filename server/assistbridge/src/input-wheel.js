'use strict';

// Wheel normalization for the AI control surface (2026-12-26 field fix).
//
// The legacy legacy relay mouse command carries a wheel event as a 12-byte
// packet: [00 02 00 0C 00 00 xHi xLo yHi yLo deltaHi deltaLo]. This module is
// the single place that converts the API-friendly deltaY into that signed
// wheel delta, so /mouse, /batch, /ai/op and /fast/input all agree.
//
// API convention (browser-like): deltaY > 0 scrolls DOWN, deltaY < 0 scrolls
// UP, measured in notches. Values with magnitude >= 120 are treated as raw
// wheel-delta units (120 = one notch) so callers using pixel-style deltas do
// not scroll 120 notches by accident. legacy relay's own convention is the
// opposite sign (positive = ScrollUp), hence the negation below.
const MAX_STEPS = 30;
const WHEEL_UNIT = 120;

function numeric(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
    return null;
}

function normalizeWheel(src) {
    const input = src && typeof src === 'object' ? src : {};
    const pick = (...keys) => {
        for (const key of keys) {
            const value = numeric(input[key]);
            if (value !== null) return value;
        }
        return null;
    };
    const deltaY = pick('deltaY', 'dy', 'scrollY', 'wheel', 'notches', 'amount');
    const deltaX = pick('deltaX', 'dx', 'scrollX');
    if ((deltaY === null || deltaY === 0) && deltaX !== null && deltaX !== 0) {
        return { ok: false, code: 'wheel-horizontal-unsupported' };
    }
    if (deltaY === null || deltaY === 0) return { ok: false, code: 'wheel-delta-required' };
    let steps = deltaY;
    if (Math.abs(steps) >= WHEEL_UNIT) steps /= WHEEL_UNIT;
    steps = Math.trunc(steps);
    if (steps === 0) steps = deltaY > 0 ? 1 : -1;
    steps = Math.max(-MAX_STEPS, Math.min(MAX_STEPS, steps));
    return Object.freeze({ ok: true, steps, delta: -steps * WHEEL_UNIT, deltaY });
}

// legacy relay agent-desktop-0.0.2.js SendMouseMsg SCROLL encoding.
function encodeMouseWheel(x, y, delta) {
    const dx = Math.max(0, Math.min(65535, Math.round(x)));
    const dy = Math.max(0, Math.min(65535, Math.round(y)));
    const d = Math.max(-32768, Math.min(32767, Math.round(delta)));
    const abs = Math.abs(d);
    const high = d < 0 ? 255 - (abs >> 8) : (d >> 8) & 0xff;
    const low = d < 0 ? 255 - (abs & 0xff) : d & 0xff;
    return Buffer.from([0x00, 0x02, 0x00, 0x0c, 0x00, 0x00,
        (dx >> 8) & 0xff, dx & 0xff, (dy >> 8) & 0xff, dy & 0xff,
        high & 0xff, low & 0xff]);
}

module.exports = { normalizeWheel, encodeMouseWheel, WHEEL_UNIT, MAX_STEPS };
