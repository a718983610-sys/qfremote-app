'use strict';

// Candidate state machine for a light controlled endpoint.
// There is no downloadable package. Asking for one returns 暂未开放.
function createLightHost() {
  let state = 'absent';
  let binding = null;
  return {
    state() { return state; },
    download() {
      return { ok: false, code: 'NOT_OPEN', packageUrl: null, msg: '暂未开放' };
    },
    install() {
      if (state === 'disabled') return { ok: false, code: 'DISABLED' };
      state = 'installed';
      return { ok: true, state };
    },
    activate(key) {
      if (state !== 'installed') return { ok: false, code: 'NOT_INSTALLED' };
      if (typeof key !== 'string' || !/^qh_[a-z0-9]{8}$/.test(key)) return { ok: false, code: 'BAD_KEY' };
      binding = { keyId: key.slice(0, 7), at: 'activated' };
      state = 'activated';
      return { ok: true, state, bound: true };
    },
    disable() {
      if (state !== 'activated') return { ok: false, code: 'NOT_ACTIVE' };
      state = 'disabled';
      return { ok: true, state, bound: binding !== null };
    },
    uninstall() {
      state = 'absent';
      binding = null;
      return { ok: true, state, bound: false };
    },
  };
}

module.exports = { createLightHost };
