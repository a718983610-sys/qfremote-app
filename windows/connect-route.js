'use strict';
/*
 * Windows 设备页「连接」的会话地址决策（纯函数，不碰 Electron）。
 *
 * 设备列表走控制台视图里的控制通道，点连接却先要 GET /license/api/relays。
 * 旧实现把任何取表失败都收成同一种降级，丢掉 HTTP 状态，并且不打开会话视图；
 * 设备页本身没有结果。本模块只在下面两种可核验的情况下给出本机已经在用的
 * 控制台源上的 /console-engine/，其余失败仍然不建连：
 *
 *   1. 宣告接口返回 HTTP 404（路由不存在）。地址只从这次请求的
 *      requestBase 派生，不读响应体里的 URL，也不接受调用方另给的主机。
 *   2. 宣告成功，但唯一可用条目是回环／未指定／链路本地主机上的
 *      /console-engine/。这是反代把 Host 写成上游回环时的默认宣告，
 *      不是让这台电脑去连自己的 127.0.0.1。只把主机改回 requestBase
 *      的主机，路径必须仍是 /console-engine/。
 *
 * 401、503、空列表、网络失败、公网中继耗尽，都不改写成控制台源。
 * 打开窗口之后也不在这里标已连接；要等调用方拿到真实画面帧。
 */

function hostOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase(); } catch (e) { return ''; }
}

function isNonRoutableRelayHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0.0.0.0' || h === '::') return true;
  if (/^127\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^fe80:/i.test(h)) return true;
  return false;
}

function normalizeRelayUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    let pathname = parsed.pathname || '/';
    if (!pathname.endsWith('/')) pathname += '/';
    return { origin: parsed.origin, hostname: parsed.hostname.toLowerCase(), pathname, href: parsed.origin + pathname };
  } catch (e) {
    return null;
  }
}

// 只接受这次请求自己的 https 源。响应体不能改这个主机。
function consoleEngineBaseOf(requestBase) {
  const n = normalizeRelayUrl(requestBase);
  if (!n || n.href.indexOf('https://') !== 0) return '';
  if (isNonRoutableRelayHost(n.hostname)) return '';
  return n.origin + '/console-engine/';
}

function fail(result, message, reason) {
  return {
    ok: false,
    degraded: true,
    baseUrl: '',
    kind: (result && result.kind) || 'degraded',
    reason: reason || (result && result.reason) || '',
    status: (result && typeof result.status === 'number') ? result.status : 0,
    code: (result && result.code) || '',
    message: message,
    retryable: true,
    endpointAbsent: false,
    rewritten: false
  };
}

function okRoute(fields) {
  return Object.assign({
    ok: true,
    degraded: false,
    kind: '',
    status: 0,
    code: '',
    message: '',
    retryable: false,
    endpointAbsent: false,
    rewritten: false
  }, fields);
}

function decideSessionRoute(result, opts) {
  const requestBase = (opts && opts.requestBase) || '';
  const engineBase = consoleEngineBaseOf(requestBase);
  const r = result || {};

  if (r.ok && r.relay && r.relay.url) {
    const announced = normalizeRelayUrl(r.relay.url);
    if (!announced) {
      return fail(r, '这条中继地址无法从本机连接，请稍后重试。', 'relay-host-unusable');
    }
    if (!isNonRoutableRelayHost(announced.hostname)) {
      return okRoute({
        baseUrl: announced.href,
        relayId: r.relay.id || '',
        tier: r.tier || 0,
        reason: r.reason || 'primary'
      });
    }
    if (announced.pathname === '/console-engine/' && engineBase) {
      return okRoute({
        baseUrl: engineBase,
        relayId: r.relay.id || '',
        tier: r.tier || 1,
        reason: r.reason || 'primary',
        rewritten: true
      });
    }
    return fail(r, '这条中继地址无法从本机连接，请稍后重试。', 'relay-host-unusable');
  }

  if (r.status === 404 && engineBase) {
    return okRoute({
      baseUrl: engineBase,
      relayId: 'qfremote-primary',
      tier: 1,
      reason: 'relay-endpoint-absent',
      endpointAbsent: true
    });
  }

  if (r.status === 401 || r.code === 'UNAUTHORIZED') {
    return fail(r, '登录已过期，请重新登录后再试。', 'unauthorized');
  }
  return fail(r, (r && r.message) || '中继列表不可用，无法建立连接', r.reason || '');
}

function routeToPlan(route, opts) {
  const o = opts || {};
  if (!route || route.timedOut) {
    return { action: 'fail', message: '建立连接超时，请重试。', retryable: true, reason: 'timeout', url: '', nodeId: o.nodeId || '' };
  }
  if (!route.ok || !route.baseUrl) {
    return {
      action: 'fail',
      message: route && route.message ? route.message : '中继列表不可用，无法建立连接',
      retryable: true,
      reason: (route && route.reason) || '',
      kind: (route && route.kind) || '',
      url: '',
      nodeId: o.nodeId || ''
    };
  }
  if (typeof o.sessionUrl !== 'function') {
    return { action: 'fail', message: '无法生成这台设备的会话地址，请重试。', retryable: true, reason: 'no-session-url', url: '', nodeId: o.nodeId || '' };
  }
  const url = o.sessionUrl(route.baseUrl, o.nodeId, o.mode);
  if (!url) {
    return { action: 'fail', message: '无法生成这台设备的会话地址，请重试。', retryable: true, reason: 'no-session-url', url: '', nodeId: o.nodeId || '' };
  }
  return {
    action: 'open',
    url,
    baseUrl: route.baseUrl,
    nodeId: o.nodeId || '',
    name: o.name || '',
    mode: o.mode || '',
    reason: route.reason || '',
    endpointAbsent: !!route.endpointAbsent,
    rewritten: !!route.rewritten,
    connected: false
  };
}

function planDeviceConnect(opts) {
  const o = opts || {};
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : 12000;
  const wait = typeof o.wait === 'function'
    ? o.wait
    : (ms) => new Promise((resolve) => {
      const t = setTimeout(() => resolve({ timedOut: true }), ms);
      if (t && typeof t.unref === 'function') t.unref();
    });
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    if (typeof o.wait === 'function') {
      wait(timeoutMs).then((marker) => {
        if (marker && marker.timedOut) finish(routeToPlan({ timedOut: true }, o));
      });
    } else {
      timer = setTimeout(() => finish(routeToPlan({ timedOut: true }, o)), timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
    Promise.resolve()
      .then(() => o.resolveRoute())
      .then((route) => finish(routeToPlan(route, o)))
      .catch(() => finish({
        action: 'fail',
        message: '建立连接时出现错误，请重试。',
        retryable: true,
        reason: 'throw',
        url: '',
        nodeId: o.nodeId || ''
      }));
  });
}

// 后到的点击作废先发出的结果。过期结果不得再开窗，也不得覆盖新的失败说明。
function settleConnect(seqAtStart, seqNow, plan) {
  if (seqAtStart !== seqNow) return { action: 'superseded', retryable: true, url: '', connected: false };
  return plan;
}

// 窗口打开成功仍不是已连接。只有目标设备的真实画面帧才把 connected 设为真。
function finishConnectOpen(plan, opened) {
  if (!plan || plan.action !== 'open') return plan || { action: 'fail', message: '远程窗口没有打开，请重试。', retryable: true, connected: false };
  if (!opened || opened.ok !== true || opened.nodeId !== plan.nodeId) {
    return { action: 'fail', message: '远程窗口没有打开，请重试。', retryable: true, reason: 'window-failed', url: '', nodeId: plan.nodeId, connected: false };
  }
  return { action: 'opened', url: plan.url, nodeId: plan.nodeId, connected: false };
}

function noteRemoteFrame(opened, frame) {
  if (!opened || opened.action !== 'opened') return opened;
  if (!frame || frame.frame !== true || frame.nodeId !== opened.nodeId) return opened;
  return Object.assign({}, opened, { connected: true });
}

module.exports = {
  isNonRoutableRelayHost,
  consoleEngineBaseOf,
  decideSessionRoute,
  planDeviceConnect,
  settleConnect,
  finishConnectOpen,
  noteRemoteFrame
};
