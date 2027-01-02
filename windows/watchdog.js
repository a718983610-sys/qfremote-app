'use strict';
const reconnectPolicy = require('./reconnect-policy');

// Runs in the console page. Use the same checks for observation and dispatch.
// A scoped request carries only a device ID and an origin, never login cookies,
// a reconnect ticket or a URL that may include credentials.
function pageProbe(click, target, expected) {
  const visible = el => {
    if (!el || el.hidden) return false;
    const r = el.getBoundingClientRect();
    if (!r || !r.width || !r.height) return false;
    const s = window.getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  };
  const text = el => String(el?.textContent || el?.value || '').trim();
  const bare = id => String(id || '').replace(/^node\/\//, '');
  const isConnect = el => /^(?:连接|重新连接|重连|Connect|Reconnect)$/i.test(text(el));
  const controls = 'button, a, input[type="button"], input[type="submit"]';
  const d = window.desktop, cn = window.currentNode, status = document.querySelector('#deskstatus');
  let intent = null;
  const documentId = window.performance?.timeOrigin;
  const result = state => {
    if (click) return false;
    if (!target) return state;
    return {state, documentId, revision:intent?.revision};
  };
  for (const pw of document.querySelectorAll('input[type="password"]')) {
    if (pw.type === 'password' && visible(pw)) return result('login');
  }
  if (target) {
    const id = target.nodeId;
    const here = new URL(window.location.href);
    const nodes = here.searchParams.getAll('node');
    const modes = here.searchParams.getAll('viewmode');
    if (!id || here.origin !== target.origin || !visible(status) ||
        (nodes.length && (nodes.length !== 1 || bare(nodes[0]) !== id)) ||
        (modes.length && (modes.length !== 1 || modes[0] !== '11')) ||
        (cn?._id && bare(cn._id) !== id) || (d?.nodeid && bare(d.nodeid) !== id) ||
        (!cn?._id && !(nodes.length === 1 && modes.length === 1))) return result('unknown');
    intent = window.__qfDesktopReconnectIntent;
    if (!intent) {
      if (click) return false;
      intent = window.__qfDesktopReconnectIntent = {revision:0, paused:false, restarted:false};
      document.addEventListener('click', event => {
        if (!event.isTrusted) return;
        const el = event.target?.closest?.(controls);
        if (!el || !visible(el)) return;
        const disconnect = /^(?:断开|断开连接|停止重连|Disconnect|Stop reconnecting)$/i.test(text(el));
        if (!disconnect && !isConnect(el)) return;
        intent.paused = disconnect;
        intent.restarted = !disconnect;
        intent.revision++;
      }, true);
    }
    if (click && (!expected || expected.documentId !== documentId ||
        expected.revision !== intent.revision)) return false;
    if (intent.paused) return result('manual-stop');
    if (intent.restarted) {
      if (!click) intent.restarted = false;
      return result('manual-start');
    }
  }
  if (visible(status) && /^(?:Connected\b|已连接)/i.test(text(status)) &&
      cn?._id && bare(d?.nodeid) === bare(cn._id) && d.State === 3 && d.m?.State === 3) return result('ok');
  const disconnected = el => /^(?:已断线|已断开|未连接|Disconnected|Not connected)$/i.test(text(el)) && visible(el);
  // Only a positive desktop status authorizes a scoped reconnect. Unscoped
  // diagnostics can still classify pre-3.0 fixture pages lacking #deskstatus.
  let statusHit = status && disconnected(status);
  if (!status && !target) {
    statusHit = Array.from(document.querySelectorAll('div, span, td, li, label, p'))
      .some(el => !el.children.length && disconnected(el));
  }
  if (target && !statusHit) return result('unknown');
  let candidate = null;
  for (const el of document.querySelectorAll(controls)) {
    if (!isConnect(el) || !visible(el)) continue;
    if (candidate || el.disabled || el.getAttribute?.('aria-disabled') === 'true') return result('partial');
    candidate = el;
  }
  if (!candidate || !statusHit) return result(candidate || statusHit ? 'partial' : 'unknown');
  if (!click) return result('disconnected');
  candidate.click();
  return true;
}

function probeScript(click, scope, expected) {
  const target = scope ? {nodeId:scope.nodeId, origin:new URL(scope.url).origin} : null;
  const sample = expected && {documentId:expected.documentId, revision:expected.revision};
  return '(' + pageProbe.toString() + ')(' + click + ',' + JSON.stringify(target) + ',' + JSON.stringify(sample || null) + ')';
}
const DETECT_JS = probeScript(false);
const CLICK_JS = probeScript(true);

function createWatchdog(getWebContents, options) {
  const opts = Object.assign({
    pollMs:4000, confirmScans:2, backoffStartMs:5000, backoffMaxMs:30000,
    maxAttempts:reconnectPolicy.DEFAULT_MAX_ATTEMPTS, persistentNetwork:false,
    enabled:()=>true, onAttempt:()=>{}, onStatus:()=>{}, log:()=>{}
  }, options || {});
  let stopped = false, timer = null, generation = 0, lastView = null;
  let confirmCount = 0, attemptCount = 0, nextAttemptAt = 0;
  let reconnecting = false, episodeStopped = false, userCancelled = false, receiptEligible = false;
  const persistent = opts.persistentNetwork && typeof opts.target === 'function';
  const limit = persistent ? 0 : opts.maxAttempts;
  function identity(wc) {
    return {id:wc.id, url:wc.getURL?.(), scope:opts.target?.()};
  }
  function sameView(a,b) {
    return a && b && a.id === b.id && a.url === b.url && a.scope === b.scope;
  }
  function ready(wc) {
    return wc && !wc.isDestroyed() && !wc.isLoadingMainFrame?.() && opts.enabled();
  }
  function current(wc, owner, gen) {
    if (stopped || gen !== generation) return false;
    const active = getWebContents();
    return ready(wc) && ready(active) && sameView(owner,identity(active)) && sameView(owner,identity(wc));
  }
  function schedule(ms) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(tick,ms);
  }
  function status(state, info) {
    try { opts.onStatus(state,info); } catch (_) {}
  }
  function clearEpisode() {
    confirmCount = attemptCount = nextAttemptAt = 0;
    reconnecting = episodeStopped = userCancelled = receiptEligible = false;
  }
  function reset() {
    generation++;
    lastView = null;
    clearEpisode();
    if (timer !== null) schedule(0);
  }
  function cancel() {
    generation++;
    userCancelled = episodeStopped = true;
    confirmCount = 0;
    reconnecting = receiptEligible = false;
    status('reconnect-cancelled');
    if (timer !== null) schedule(opts.pollMs);
  }
  function stopEpisode(reason) {
    episodeStopped = true;
    confirmCount = 0;
    reconnecting = receiptEligible = false;
    try { opts.onStatus('reconnect-stopped', reason ? {reason} : undefined); } catch (_) {}
  }
  async function scan(gen) {
    const wc = getWebContents();
    if (!ready(wc)) { confirmCount = 0; return; }
    const owner = identity(wc);
    if (opts.target && !owner.scope?.nodeId) { confirmCount = 0; return; }
    if (!sameView(lastView,owner)) {
      // A navigation in the same tab must not reset the retry budget.
      if (!lastView || lastView.id !== owner.id || lastView.scope !== owner.scope) {
        if (!userCancelled) clearEpisode();
      }
      confirmCount = 0;
      receiptEligible = false;
      lastView = owner;
    }
    const sample = await wc.executeJavaScript(owner.scope ? probeScript(false,owner.scope) : DETECT_JS, true);
    if (gen !== generation) return;
    if (!current(wc,owner,gen)) { confirmCount = 0; return; }
    const state = owner.scope ? sample?.state : sample;
    opts.log('detect=' + state);
    if (state === 'manual-stop') {
      if (!userCancelled) cancel();
      return;
    }
    if (state === 'manual-start') { clearEpisode(); status('connecting'); return; }
    if (userCancelled) return;
    if (state === 'ok') {
      const recovered = receiptEligible && !episodeStopped && reconnecting;
      clearEpisode();
      if (recovered) { status('ok'); opts.onRecovered?.(); }
      return opts.healthyPollMs;
    }
    if (state !== 'disconnected' || episodeStopped) {
      confirmCount = 0;
      if (state === 'login' && !episodeStopped && (reconnecting || attemptCount > 0)) stopEpisode();
      return;
    }
    confirmCount++;
    if (confirmCount < opts.confirmScans || Date.now() < nextAttemptAt) return;
    const decision = reconnectPolicy.decide(attemptCount,'network',{
      maxAttempts:persistent ? Infinity : opts.maxAttempts,
      minIntervalMs:opts.backoffStartMs,backoffMaxMs:opts.backoffMaxMs
    });
    if (!decision.retry) {
      episodeStopped = true;
      reconnecting = receiptEligible = false;
      status('reconnect-failed');
      return;
    }
    if (!reconnecting) { reconnecting = true; status('reconnecting'); }
    if (opts.onBeforeReconnect) {
      let verdict;
      try { verdict = await opts.onBeforeReconnect({attempt:attemptCount+1,maxAttempts:limit}); }
      catch (_) {
        // Scoped callbacks handle network recovery explicitly. An unexpected
        // exception must not turn into an action on a different account.
        if (owner.scope) return;
      }
      if (gen !== generation) return;
      if (!current(wc,owner,gen) || episodeStopped) { confirmCount = 0; return; }
      if (verdict?.stop) { stopEpisode(verdict.code || verdict.reason || 'credential'); return; }
    }
    if (!current(wc,owner,gen) || episodeStopped) { confirmCount = 0; return; }
    // Count at dispatch. Navigation can invalidate its receipt but cannot
    // reset the budget. A stale click never generates a recovery message.
    attemptCount++;
    nextAttemptAt = Date.now() + decision.delayMs;
    confirmCount = 0;
    receiptEligible = false;
    const clicked = await wc.executeJavaScript(owner.scope ? probeScript(true,owner.scope,sample) : CLICK_JS,true);
    if (!current(wc,owner,gen) || episodeStopped) return;
    opts.log('reconnect click -> ' + clicked);
    receiptEligible = clicked === true;
    if (receiptEligible) opts.onReconnect?.();
    opts.onAttempt({attempt:attemptCount,maxAttempts:limit,reconnecting});
    nextAttemptAt = Date.now() + decision.delayMs;
  }
  async function tick() {
    if (stopped) return;
    const gen = generation;
    let delay;
    try { delay = await scan(gen); }
    catch (_) { if (generation === gen) confirmCount = 0; }
    finally { if (generation === gen) schedule(delay || opts.pollMs); }
  }
  return {
    start() { if (!stopped && timer === null) schedule(opts.target ? Math.min(800,opts.pollMs) : 800); },
    stop() { stopped = true; generation++; clearTimeout(timer); timer = null; },
    isReconnecting() { return reconnecting; },
    cancel, reset,
    getAttemptInfo() { return {attempt:attemptCount,maxAttempts:limit,stopped:episodeStopped,cancelled:userCancelled}; }
  };
}

const SESSION_DETECT_JS = `(function () {
  var state = ${DETECT_JS};
  var cn = window.currentNode, d = window.desktop;
  return { state: state, nodeId: (cn && cn._id) || (d && d.nodeid) || '' };
})()`;

module.exports = { createWatchdog, DETECT_JS, CLICK_JS, SESSION_DETECT_JS };
