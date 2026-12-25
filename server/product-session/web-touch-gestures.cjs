'use strict';

// Web touch contract. The viewer function qfTouchGesture must keep these
// numbers. A tap does not open the keyboard by itself. The keyboard opens only
// after the host receipt says openKeyboard. Both axes scroll: vertical swipes
// carry delta, horizontal swipes add axis:'x' and signed horizontal delta.
const MOVE_PX = 4;
const LONG_PRESS_MS = 500;
const DOUBLE_MS = 350;
const DOUBLE_PX = 20;

function decideWebTouch(start, end, last) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) >= MOVE_PX) {
    const axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    const delta = Math.max(-1200, Math.min(1200, Math.round(-(axis === 'x' ? dx : dy))));
    return { action: 'scroll', delta, axis, opensKeyboard: false, controllable: false };
  }
  if (end.t - start.t >= LONG_PRESS_MS) return { action: 'right', opensKeyboard: false, controllable: false };
  if (last && start.t >= last.t && end.t - last.t <= DOUBLE_MS && Math.hypot(end.x - last.x, end.y - last.y) <= DOUBLE_PX) {
    return { action: 'double', opensKeyboard: false, controllable: false };
  }
  return { action: 'tap', opensKeyboard: false, controllable: false };
}

module.exports = { decideWebTouch, MOVE_PX, LONG_PRESS_MS, DOUBLE_MS, DOUBLE_PX };
