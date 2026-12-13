'use strict';
/* 会话顶栏状态真值回归（假已连修复，8 组）。
 * 纯逻辑 session-state.js + 真探针脚本 SESSION_DETECT_JS（合成 DOM）
 * + main/session-bar/desktop-window 源码接线断言。无 Electron/真机，
 * 真机录屏验收另计，离线数不抵真机。 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { stateOnPageEvent, nextSessionState, CONNECT_TIMEOUT_MS } = require('../session-state');
const { SESSION_DETECT_JS } = require('../watchdog');

const WIN = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(WIN, 'main.js'), 'utf8');
const bar = fs.readFileSync(path.join(WIN, 'session-bar.html'), 'utf8');
const deskWin = fs.readFileSync(path.join(WIN, 'desktop-window.js'), 'utf8');
let pass = 0;
function check(name, fn) { fn(); pass++; console.log('PASS ' + name); }

// 合成 DOM 跑真探针脚本
function probe({ statusText = '已连接', statusVisible = true, nodeId = 'node//abc', deskNodeId = 'node//abc', state = 3, mState = 3 } = {}) {
  const statusEl = {
    textContent: statusText, children: [],
    getBoundingClientRect: () => statusVisible ? { width: 60, height: 16 } : { width: 0, height: 0 }
  };
  const sandbox = {
    document: {
      querySelector: (sel) => sel === '#deskstatus' ? statusEl : null,
      querySelectorAll: () => []
    },
    window: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      currentNode: { _id: nodeId },
      desktop: { nodeid: deskNodeId, State: state, m: { State: mState } }
    }
  };
  sandbox.window.window = sandbox.window;
  return vm.runInNewContext(SESSION_DETECT_JS, sandbox);
}
const desk = (over) => nextSessionState(Object.assign(
  { mode: 'desktop', current: 'connecting', expectedNodeId: 'abc', badStreak: 0, connectingSince: 1000, now: 2000 }, over));

// 1. did-finish-load 普通 URL → 仍 connecting（本缺陷回归）
check('1 finish-load desktop stays connecting, main no longer flips connected', () => {
  assert.equal(stateOnPageEvent({ mode: 'desktop', event: 'finish-load', url: 'https://x/?node=abc&viewmode=11' }), 'connecting');
  const i = main.indexOf("wc.on('did-finish-load'", main.indexOf('function createSessionView'));
  const block = main.slice(i, main.indexOf('});', i));
  assert.ok(block.includes('markLoaded'), 'markLoaded kept');
  assert.ok(!block.includes("'connected'"), 'finish-load must not set connected');
  assert.ok(block.includes('stateOnPageEvent'), 'finish-load goes through truth table');
});

// 2. offline→lost；did-fail-load→failed；render-process-gone→lost
check('2 offline/fail/gone mapping', () => {
  assert.equal(stateOnPageEvent({ mode: 'desktop', event: 'finish-load', url: 'file:///offline.html' }), 'lost');
  assert.equal(stateOnPageEvent({ mode: 'desktop', event: 'fail-load' }), 'failed');
  assert.equal(stateOnPageEvent({ mode: 'desktop', event: 'renderer-gone' }), 'lost');
  assert.ok(main.includes("setSessionState('failed')"), 'fail-load wiring');
  assert.ok(main.includes("render-process-gone', () => { if (sessionCtx) setSessionState('lost')"), 'gone wiring');
});

// 3. 严格 ok（已连接+node 匹配+双 State 3）→ connected
check('3 strict ok with matching node connects', () => {
  const p = probe();
  assert.equal(p.state, 'ok');
  assert.equal(p.nodeId, 'node//abc');
  assert.equal(desk({ detect: p.state, pageNodeId: p.nodeId }).state, 'connected');
});

// 4. node 不匹配 / State≠3 / deskstatus 不可见 → 不得 connected
check('4 mismatch/state/invisible never connect', () => {
  assert.equal(probe({ state: 2 }).state, 'unknown');
  assert.equal(probe({ mState: 1 }).state, 'unknown');
  assert.equal(probe({ statusVisible: false }).state, 'unknown');
  assert.equal(probe({ deskNodeId: 'node//other' }).state, 'unknown');
  const p = probe(); // 页面 ok 但是连错机（目标 xyz）
  assert.notEqual(desk({ detect: p.state, pageNodeId: p.nodeId, expectedNodeId: 'xyz' }).state, 'connected');
  assert.notEqual(desk({ detect: 'unknown', pageNodeId: '' }).state, 'connected');
});

// 5. connected 后 disconnected/login 两拍降级；一拍不降；超时 failed
check('5 two bad beats downgrade, timeout fails', () => {
  let r = desk({ current: 'connected', detect: 'disconnected', badStreak: 0 });
  assert.equal(r.state, 'connected');
  r = desk({ current: r.state, detect: 'disconnected', badStreak: r.badStreak });
  assert.equal(r.state, 'lost');
  r = desk({ current: 'connected', detect: 'login', badStreak: 1 });
  assert.equal(r.state, 'failed');
  r = desk({ detect: 'unknown', connectingSince: 1000, now: 1000 + CONNECT_TIMEOUT_MS });
  assert.equal(r.state, 'failed');
  // failed 后真 ok 仍可恢复
  assert.equal(desk({ current: 'failed', detect: 'ok', pageNodeId: 'abc' }).state, 'connected');
});

// 6. terminal/files/device 载入完成 → 中性 loaded，不得桌面式已连接
check('6 non-desktop modes report loaded, never connected', () => {
  for (const mode of ['terminal', 'files', 'device']) {
    assert.equal(stateOnPageEvent({ mode, event: 'finish-load', url: 'https://x/' }), 'loaded');
    assert.notEqual(nextSessionState({ mode, current: 'loaded', detect: 'ok', pageNodeId: 'abc', expectedNodeId: 'abc' }).state, 'connected');
  }
  assert.ok(bar.includes("loaded:'页面已载入'"), 'neutral aria label');
});

// 7. session-bar connecting 绿点不亮、aria 连接中；loaded 非绿
check('7 session-bar connecting/loaded are not green', () => {
  assert.ok(bar.includes('.dot[data-state="connected"] { background:var(--success); }'));
  assert.ok(!/\.dot\[data-state="connecting"\][^}]*--success/.test(bar));
  assert.ok(!/\.dot\[data-state="loaded"\][^}]*--success/.test(bar));
  assert.ok(bar.includes("connecting:'连接中'") && bar.includes("connected:'已连接'"));
  assert.ok(bar.includes('data-state="connecting" role="status" aria-label="连接中"'), 'initial state connecting');
});

// 8. 分离窗透传同一状态（假绿不进独立窗）；轮询接线在位
check('8 detached window passes through same truthful state', () => {
  assert.ok(deskWin.includes('state: r.context.state'), 'desktop-window passthrough');
  assert.ok(main.includes('startSessionStatePoll(sessionCtx)'), 'poll starts on open');
  assert.ok(main.includes('stopSessionStatePoll()'), 'poll stops on close');
  assert.ok(main.includes('SESSION_DETECT_JS'), 'poll uses strict probe');
});

console.log('session-state-truth: PASS=' + pass + ' FAIL=0');
