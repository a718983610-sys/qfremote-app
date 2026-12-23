'use strict';

const INVITE_END_MS = Date.parse('2030-01-01T00:00:00+08:00');
const OPEN_KINDS = new Set(['ordinary', 'founder']);

function inviteView({ now = Date.now(), kind = 'ordinary', bypass = false } = {}) {
  const ended = !(Number.isFinite(now) && now < INVITE_END_MS);
  if (ended || bypass || !OPEN_KINDS.has(kind)) {
    return { open: false, message: '活动已结束', until: '2030-01-01' };
  }
  return {
    open: true,
    message: kind === 'founder' ? '星耀创始者' : '普通邀新',
    until: '2030-01-01',
  };
}

module.exports = { inviteView, INVITE_END_MS };
