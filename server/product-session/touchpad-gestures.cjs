'use strict';

// Pure touchpad recognizer shared-decisions module (no DOM/Flutter imports).
// Client wiring is still required; this module only turns pointer samples into
// touch5 actions: move {dx,dy}, scroll {delta,dx}, tap, double, right.
// App-level drag uses down/move/up supplied by the same clients.
const { applySensitivity } = require('./touchpad-settings.cjs');

function createTouchpadRecognizer({ onAction, sensitivity = 1, moveThreshold = 3,
    tapMs = 260, longMs = 450, twoFingerTapMs = 260 } = {}) {
    if (typeof onAction !== 'function') throw new TypeError('onAction required');
    const pointers = new Map();
    let startAvg = null, lastAvg = null, moved = false, twoTap = false;
    let longTimer = null, tapTimer = null, pendingTap = null, tapHold = false;
    let active = 1, startedAt = 0, moved2 = false;
    const emit = (a) => { try { onAction(a); } catch (e) {} };
    const clearLong = () => { if (longTimer) clearTimeout(longTimer); longTimer = null; };
    const avg = () => { let x = 0, y = 0; for (const p of pointers.values()) { x += p.x; y += p.y; } return { x: x / pointers.size, y: y / pointers.size }; };
    function reset() {
        clearLong(); if (tapTimer) clearTimeout(tapTimer); tapTimer = null; pendingTap = null;
        pointers.clear(); startAvg = null; lastAvg = null; moved = false; twoTap = false; active = 1; moved2 = false; tapHold = false;
    }
    function down(id, x, y, t) {
        if (pendingTap && tapHold) { if (tapTimer) clearTimeout(tapTimer); tapTimer = null; }
        pointers.set(id, { x, y });
        if (pointers.size === 1) {
            active = 1; startedAt = t; moved = false; moved2 = false; twoTap = false;
            startAvg = { x, y }; lastAvg = { x, y };
            clearLong();
            longTimer = setTimeout(() => { if (active === 1 && pointers.size === 1 && !moved) { tapHold = true; emit({ action: 'right' }); } }, longMs);
            if (longTimer.unref) longTimer.unref();
        } else if (pointers.size === 2) {
            active = 2; clearLong(); if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; } pendingTap = null;
            startAvg = avg(); lastAvg = { ...startAvg }; moved2 = false; twoTap = false;
        }
    }
    function move(id, x, y, t) {
        if (!pointers.has(id)) return;
        pointers.set(id, { x, y });
        if (active === 1 && pointers.size === 1) {
            if (tapHold) return;
            const p = pointers.get(id);
            if (!moved && Math.hypot(p.x - startAvg.x, p.y - startAvg.y) < moveThreshold) return;
            moved = true; clearLong();
            const d = applySensitivity(p.x - lastAvg.x, p.y - lastAvg.y, sensitivity);
            lastAvg = { x: p.x, y: p.y };
            if (d.dx || d.dy) emit({ action: 'move', ...d });
        } else if (active === 2 && pointers.size === 2) {
            const cur = avg();
            if (!twoTap && Math.hypot(cur.x - startAvg.x, cur.y - startAvg.y) >= moveThreshold) moved2 = true;
            if (!moved2) return;
            const dx = Math.round(-(cur.x - lastAvg.x)), dy = Math.round(-(cur.y - lastAvg.y));
            lastAvg = cur;
            if (dx || dy) emit({ action: 'scroll', ...(dy ? { delta: Math.max(-1200, Math.min(1200, dy)) } : { delta: 0 }), ...(dx ? { dx: Math.max(-1200, Math.min(1200, dx)) } : {}) });
        }
    }
    function up(id, x, y, t) {
        if (!pointers.has(id)) return;
        if (x != null) pointers.set(id, { x, y });
        if (active === 2) {
            if (pointers.size === 2) { /* first finger lifts; average not valid until all up */ }
            pointers.delete(id);
            if (pointers.size === 0) {
                if (!moved2 && Math.max(0, t - startedAt) <= twoFingerTapMs) { emit({ action: 'right' }); reset(); }
                else reset();
            }
            return;
        }
        pointers.delete(id);
        if (pointers.size !== 0) return;
        clearLong();
        const heldLong = tapHold;
        if (moved || heldLong) { reset(); return; }
        if (pendingTap && tapHold === false) {
            // second tap within window
            if (tapTimer) clearTimeout(tapTimer); tapTimer = null; pendingTap = null;
            emit({ action: 'double' }); reset(); return;
        }
        pendingTap = { id };
        tapTimer = setTimeout(() => { emit({ action: 'tap' }); pendingTap = null; tapTimer = null; reset(); }, tapMs);
        if (tapTimer.unref) tapTimer.unref();
        // Keep pendingTap across the up until timer/double. Pointers empty.
        pointers.clear();
    }
    function cancel() { reset(); }
    function setSensitivity(v) { sensitivity = v; }
    return { down, move, up, cancel, reset, setSensitivity };
}

module.exports = { createTouchpadRecognizer };
