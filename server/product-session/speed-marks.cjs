'use strict';

const SPEED_MARKS = Object.freeze(['firstFeedback', 'firstFrame', 'firstInputEcho', 'reconnectRecovery']);

function createSpeedLog(now = () => Date.now()) {
  const marks = {};
  return {
    mark(name, source) {
      if (source === 'screenshot') return { ok: false, code: 'SCREENSHOT_NOT_DIRECT' };
      if (!SPEED_MARKS.includes(name)) return { ok: false, code: 'UNKNOWN_MARK' };
      if (marks[name]) return { ok: true, duplicate: true, ...marks[name] };
      marks[name] = { name, at: now(), source: source || 'direct' };
      return { ok: true, duplicate: false, ...marks[name] };
    },
    snapshot() {
      return SPEED_MARKS.map((name) => marks[name] || null);
    },
  };
}

module.exports = { createSpeedLog, SPEED_MARKS };
