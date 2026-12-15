'use strict';
/*
 * Windows 设备页「连接」的会话地址决策（纯函数，不碰 Electron）。
 *
 * 设备列表走已登录控制台视图里的控制通道。点连接先 GET /license/api/relays
 * （Node 请求，带控制台会话 cookie）。取表失败按 QF-RELAY-1 §2.3 不新开
 * 桌面会话，也不用请求源拼 /console-engine/ 兜底。成功时只采用宣告条目
 * 自身的 URL：换主机后的地址通不过 isAllowedRelay，不能当作已授权的中继。
 * 401 保留服务端原文，设备页给出可重试说明。已连接仍要等真实画面帧。
 */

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

// opts 保留是为了调用点稳定。请求源不能变成未宣告的拨号地址。
function decideSessionRoute(result, opts) {
  void opts;
  const r = result || {};

  if (r.ok && r.relay && r.relay.url) {
    const announced = normalizeRelayUrl(r.relay.url);
    if (!announced) {
      return fail(r, '中继列表不可用，无法建立连接', 'relay-url-invalid');
    }
    return okRoute({
      baseUrl: announced.href,
      relayId: r.relay.id || '',
      tier: r.tier || 0,
      reason: r.reason || 'primary'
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
  decideSessionRoute,
  planDeviceConnect,
  settleConnect,
  finishConnectOpen,
  noteRemoteFrame
};
