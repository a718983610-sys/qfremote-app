'use strict';
/* Same-device session recovery. The shell supplies the original sessionCtx.
 * User disconnect, view closure and replaced attempts cancel recovery. Two
 * observations and capped backoff limit retries; no health/receipt gate is used.
 * Native engine authentication and device permissions remain authoritative.
 */

// Operate only on the session intent owned by the shell. Device-list labels
// are presentation; they must never choose a reconnect target.
function nativeSessionAction(intent, click) {
  if (!intent || !intent.nodeId || !intent.url) return 'unknown';
  var bare = function (id) { return String(id || '').replace(/^node\/\//, '').replace(/^node\//, ''); };
  var want = bare(intent.nodeId), url, expected;
  try { url = new URL(location.href); expected = new URL(intent.url); } catch (e) { return 'unknown'; }
  if (url.origin !== expected.origin || url.pathname !== expected.pathname ||
      url.searchParams.getAll('node').length !== 1 || bare(url.searchParams.get('node')) !== want ||
      url.searchParams.get('viewmode') !== expected.searchParams.get('viewmode')) return 'unknown';
  var key = intent.url + ':' + want, owner = window.__qfWatchdogIntent;
  if (!owner || owner.key !== key) {
    owner = window.__qfWatchdogIntent = { key: key, stopped: false };
    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest && e.target.closest('button,input,a');
      if (!el || window.__qfWatchdogIntent !== owner) return;
      if (['disconnectbutton1', 'disconnectbutton2', 'p13Disconnect'].indexOf(el.id) >= 0) owner.stopped = true;
      if (['connectbutton1', 'connectbutton2', 'p13Connect'].indexOf(el.id) >= 0) owner.stopped = false;
    }, true);
  }
  if (owner.stopped) return 'stopped';
  if (typeof currentNode === 'undefined' || !currentNode || bare(currentNode._id) !== want) return 'binding';
  var vm = expected.searchParams.get('viewmode');
  var channel = vm === '12' ? window.terminal : vm === '13' ? window.files : window.desktop;
  if (channel && channel.nodeid && bare(channel.nodeid) !== want) return 'binding';
  if (channel && channel.State === 3) return 'ok';
  if (channel && channel.State !== 0) return 'connecting';
  if (window.xxdialogMode) return 'connecting';
  if (!click) return 'disconnected';
  var fn = vm === '12' ? window.connectTerminal : vm === '13' ? window.connectFiles : window.connectDesktop;
  if (typeof fn !== 'function') return false;
  fn(null, 1);
  return true;
}
const scriptFor = (intent, click) => '(' + nativeSessionAction.toString() + ')(' + JSON.stringify(intent) + ',' + click + ')';
const DETECT_JS = scriptFor(null, false);
const CLICK_JS = scriptFor(null, true);

function createWatchdog(getWebContents, options) {
  const opts = Object.assign({
    pollMs: 4000,
    confirmScans: 2,
    backoffStartMs: 5000,
    backoffMaxMs: 30000,
    enabled: () => true,
    getIntent: () => null,
    onStatus: () => {},
    log: () => {}
  }, options || {});

  let stopped = true, generation = 0;
  let timer = null;
  let confirmCount = 0;
  let backoffMs = opts.backoffStartMs;
  let nextAttemptAt = 0;
  let reconnecting = false;

  function schedule(ms) {
    if (stopped) return;
    clearTimeout(timer);
    const g = generation;
    timer = setTimeout(() => tick(g), ms);
  }

  function setReconnecting(v) {
    if (reconnecting === v) return;
    reconnecting = v;
    try { opts.onStatus(v ? 'reconnecting' : 'ok'); } catch (e) { /* ignore */ }
  }

  async function tick(g) {
    if (stopped || g !== generation) return;
    timer = null;
    let wc = null;
    try { wc = getWebContents(); } catch (e) { wc = null; }
    if (!wc || wc.isDestroyed() || !opts.enabled()) { schedule(opts.pollMs); return; }

    let intent = null;
    try { intent = opts.getIntent(); } catch (e) {}
    const key = JSON.stringify(intent);
    const current = () => {
      try { return !stopped && g === generation && getWebContents() === wc && !wc.isDestroyed() && opts.enabled() && JSON.stringify(opts.getIntent()) === key; } catch (e) { return false; }
    };
    let state = 'unknown';
    try {
      state = await wc.executeJavaScript(scriptFor(intent, false), true);
    } catch (e) {
      state = 'unknown'; // 页面正在跳转/重载：这一拍跳过，下一拍再看
    }
    if (!current()) { schedule(opts.pollMs); return; }
    opts.log('detect=' + state);

    if (state === 'disconnected') {
      confirmCount++;
      const now = Date.now();
      if (confirmCount >= opts.confirmScans && now >= nextAttemptAt) {
        setReconnecting(true);
        let clicked = false;
        try { clicked = (await wc.executeJavaScript(scriptFor(intent, true), true)) === true; } catch (e) { clicked = false; }
        if (!current()) { schedule(opts.pollMs); return; }
        opts.log('reconnect click -> ' + clicked);
        if (clicked && typeof opts.onReconnect === 'function') {
          try { opts.onReconnect(); } catch (e) { /* ignore */ }
        }
        nextAttemptAt = Date.now() + backoffMs;
        backoffMs = Math.min(backoffMs * 2, opts.backoffMaxMs);
        confirmCount = 0;
      }
      schedule(opts.pollMs);
      return;
    }

    if (state === 'ok') {
      // 恢复正常：退避清零，工具栏状态行消失
      confirmCount = 0;
      backoffMs = opts.backoffStartMs;
      nextAttemptAt = 0;
      setReconnecting(false);
    } else {
      // login / partial / unknown：不动作，只把断开确认计数清掉，避免跨状态攒确认数
      confirmCount = 0;
    }
    schedule(opts.pollMs);
  }

  return {
    start() { if (stopped) { stopped = false; generation++; confirmCount = 0; nextAttemptAt = 0; backoffMs = opts.backoffStartMs; schedule(800); } },
    stop() { stopped = true; generation++; clearTimeout(timer); timer = null; setReconnecting(false); },
    isReconnecting() { return reconnecting; }
  };
}

module.exports = { createWatchdog, DETECT_JS, CLICK_JS };
