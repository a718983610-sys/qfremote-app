'use strict';

// Minimal synchronous event emitter used by the isolated video modules. A
// throwing consumer must never corrupt frame delivery or a session teardown, so
// listener errors are contained and reported through the optional onError hook.
function createEmitter(options = {}) {
    const listeners = new Map();
    const onError = typeof options.onError === 'function' ? options.onError : null;

    function on(event, listener) {
        if (typeof event !== 'string' || typeof listener !== 'function') throw new TypeError('invalid listener');
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(listener);
        return () => off(event, listener);
    }

    function off(event, listener) {
        const set = listeners.get(event);
        if (set) set.delete(listener);
    }

    function emit(event, payload) {
        const set = listeners.get(event);
        if (!set) return 0;
        let count = 0;
        for (const listener of [...set]) {
            try {
                listener(payload);
                count += 1;
            } catch (error) {
                if (onError) {
                    try { onError(error, event); } catch { /* contained */ }
                }
            }
        }
        return count;
    }

    function clear() { listeners.clear(); }

    return Object.freeze({ on, off, emit, clear });
}

module.exports = { createEmitter };
