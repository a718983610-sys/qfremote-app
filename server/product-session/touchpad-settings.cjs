'use strict';

// Touchpad mode settings shared by the web and Android clients. This is a
// pure state container, not a claim that the page/gesture UI exists yet.
const MODES = Object.freeze(['touch', 'touchpad']);
const DEFAULTS = Object.freeze({ mode: 'touch', sensitivity: 1 });
const MIN_SENSITIVITY = 0.25;
const MAX_SENSITIVITY = 3;

function clampSensitivity(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULTS.sensitivity;
    return Math.round(Math.min(MAX_SENSITIVITY, Math.max(MIN_SENSITIVITY, n)) * 100) / 100;
}

function normalizeTouchpadSettings(input) {
    const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    return {
        mode: src.mode === 'touchpad' ? 'touchpad' : 'touch',
        sensitivity: clampSensitivity(src.sensitivity),
    };
}

function createTouchpadSettings(initial) {
    let current = normalizeTouchpadSettings(initial);
    let generation = 0;
    return {
        snapshot: () => ({ ...current, generation }),
        setMode(next) {
            if (!MODES.includes(next)) return { ok: false, code: 'bad-touchpad-mode' };
            if (current.mode === next) return { ok: true, changed: false, ...this.snapshot() };
            current.mode = next;
            generation += 1;
            // Callers MUST clear gesture/pointer/pending state and send up for
            // any held left button before switching either way.
            return { ok: true, changed: true, ...this.snapshot() };
        },
        setSensitivity(next) {
            if (!Number.isFinite(Number(next))) return { ok: false, code: 'bad-touchpad-sensitivity' };
            const sens = clampSensitivity(next);
            if (sens === current.sensitivity) return { ok: true, changed: false, ...this.snapshot() };
            current.sensitivity = sens;
            generation += 1;
            return { ok: true, changed: true, ...this.snapshot() };
        },
    };
}

function applySensitivity(dx, dy, sensitivity) {
    const s = clampSensitivity(sensitivity);
    return { dx: Math.round(dx * s) || 0, dy: Math.round(dy * s) || 0 };
}

module.exports = {
    MODES, DEFAULTS, MIN_SENSITIVITY, MAX_SENSITIVITY,
    normalizeTouchpadSettings, createTouchpadSettings, applySensitivity,
};
