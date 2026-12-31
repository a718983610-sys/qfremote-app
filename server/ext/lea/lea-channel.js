'use strict';
/*
 * LEA 下发通道 · MeshCentral runcommands（DESIGN §3/§1.1）
 * ============================================================
 * 复用已验证的隐私锁通道形态（server/friends/lock-bridge.js）：
 *   svcCall({ action:'runcommands', nodeids:[nodeId], type:0,
 *             cmds:<单条命令字符串>, reply:true, runAsUser:0 })
 *   runAsUser:0 即 SYSTEM 身份；reply:true 服务器才回传 stdout。
 * 服务账号凭据只读既有部署配置（/opt/qfremote-lock/bridge-config.json
 * 的 svcUser/svcPass/mcUrl，与 presence 观测同款只读复用），不新增
 * 任何凭据；环境变量 QFR_LEA_SVC_USER / QFR_LEA_SVC_PASS /
 * QFR_LEA_MC_URL 可覆盖（部署时注入）。凭据永不进日志。
 * WebSocket 构造函数可注入（单测用假 WS，不真连 MeshCentral）。
 */
const fs = require('fs');
const crypto = require('crypto');

const SVC_WAIT_MS = 1800; // allow one quick reconnect after a lost socket
const SVC_HANDSHAKE_MS = 5000;
const SVC_BACKOFF_MIN_MS = 1000;
const SVC_BACKOFF_MAX_MS = 30000;
const SVC_BACKOFF_AUTH_MAX_MS = 60000;
const DEFAULT_RUN_TIMEOUT_MS = 5000; // 未传 timeout 时的回退默认值；B1 下发实际传 8000（见 lea-core DISPATCH_TIMEOUT_MS），此处不封顶。
const BRIDGE_CFG_PATH = '/opt/qfremote-lock/bridge-config.json';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 节点 id 归一：MeshCentral 节点 _id 为 node// 前缀全形，客户端
// （windows/devices.js bareNodeId）与绑定台账只认裸 id；凡是拿客户
// 端送来的 id 去比 _id／nodeid 的地方，比对前必须统一去前缀，否则
// 裸 id 永远匹配不上全形 _id（r5 rebind 404 的潜伏问题：即使节点可
// 见，去前缀 id 仍会 404）。
function bareNodeId(id) {
  const s = String(id || '');
  return s.startsWith('node//') ? s.slice(6) : s;
}
// 节点是否匹配目标 id（归一后比对；目标为空时永不匹配，防空 _id 误命中）。
function nodeMatchesId(node, id) {
  const want = bareNodeId(id);
  if (!want || !node) return false;
  return bareNodeId(node._id) === want || (node.nodeid != null && bareNodeId(node.nodeid) === want);
}

function createLeaChannel(opts) {
  opts = opts || {};
  const log = typeof opts.log === 'function' ? opts.log : function () {};
  let WebSocketCtor = opts.WebSocketCtor || null;
  if (!WebSocketCtor) {
    try { WebSocketCtor = require('ws'); }
    catch (e) { try { WebSocketCtor = require('/opt/meshcentral/node_modules/ws'); } catch (e2) { WebSocketCtor = null; } }
  }
  const cfgPath = opts.configPath || process.env.QFR_LEA_BRIDGE_CFG || BRIDGE_CFG_PATH;
  let cfg = null; // { svcUser, svcPass, mcUrl }
  let cfgTried = false;
  function loadCfg() {
    if (cfgTried) return cfg;
    cfgTried = true;
    const envUser = process.env.QFR_LEA_SVC_USER;
    const envPass = process.env.QFR_LEA_SVC_PASS;
    const envUrl = process.env.QFR_LEA_MC_URL;
    if (envUser && envPass) {
      cfg = { svcUser: envUser, svcPass: envPass, mcUrl: envUrl || 'wss://127.0.0.1:8443' };
      return cfg;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (raw && raw.svcUser && raw.svcPass && raw.mcUrl) cfg = raw;
    } catch (e) { cfg = null; }
    if (!cfg) log({ ev: 'lea-channel-no-config', msg: 'no service-account config; LEA dispatch unavailable until deployed' });
    return cfg;
  }

  const svc = {
    ws: null, ready: false, connecting: false, seq: 0,
    pending: new Map(), waiters: [], failStreak: 0, downSince: 0,
    nextAttemptAt: 0, reconnectTimer: null, pendingReason: '',
    heartbeat: null, stopped: false, inventory: null, inFlight: null,
  };

  function scheduleReconnect(reason) {
    if (svc.stopped) return;
    if (!svc.downSince) svc.downSince = Date.now();
    const auth = /noauth|auth-failed|bad-credential/.test(String(reason || ''));
    const cap = auth ? SVC_BACKOFF_AUTH_MAX_MS : SVC_BACKOFF_MAX_MS;
    svc.failStreak += 1;
    const delay = Math.round(Math.min(SVC_BACKOFF_MIN_MS * Math.pow(2, Math.min(svc.failStreak - 1, 6)), cap) * (0.8 + Math.random() * 0.4));
    svc.nextAttemptAt = Date.now() + delay;
    if (svc.failStreak === 1) log({ ev: 'lea-channel-down', reason: String(reason || 'svc-down'), retryInMs: delay });
    if (!svc.reconnectTimer) {
      svc.reconnectTimer = setTimeout(() => { svc.reconnectTimer = null; svcConnect(); }, delay);
      if (svc.reconnectTimer && svc.reconnectTimer.unref) svc.reconnectTimer.unref();
    }
  }
  function notifyReady(error) {
    const w = svc.waiters.splice(0);
    for (const cb of w) { try { cb(error); } catch (e) {} }
  }
  // T28：TLS 证书校验只在回环放宽。部署默认 mcUrl 为 wss://127.0.0.1:8443
  // （MeshCentral 与 ext 同机，自签证书），此时 rejectUnauthorized:false
  // 与既有行为一致；mcUrl 一旦被指到非回环地址，即强制校验服务端证书，
  // 防中间人。URL 解析失败时 fail-closed（校验开启）。
  function mcUrlIsLoopback(mcUrl) {
    try {
      const h = new URL(String(mcUrl)).hostname.toLowerCase();
      return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
    } catch (e) { return false; }
  }

  function svcConnect() {
    if (svc.stopped) return;
    const c = loadCfg();
    if (!c) return;
    if (svc.ws || svc.connecting) return;
    if (!WebSocketCtor) { log({ ev: 'lea-channel-no-ws', msg: 'ws module unavailable' }); return; }
    if (Date.now() < svc.nextAttemptAt) {
      if (!svc.reconnectTimer) {
        svc.reconnectTimer = setTimeout(() => { svc.reconnectTimer = null; svcConnect(); }, Math.max(50, svc.nextAttemptAt - Date.now()));
        if (svc.reconnectTimer && svc.reconnectTimer.unref) svc.reconnectTimer.unref();
      }
      return;
    }
    svc.connecting = true;
    const xauth = Buffer.from(c.svcUser).toString('base64') + ',' + Buffer.from(c.svcPass).toString('base64');
    // T28：仅回环 mcUrl 放宽证书校验；非回环强制校验（见 mcUrlIsLoopback）。
    const loopback = mcUrlIsLoopback(c.mcUrl);
    if (!loopback) log({ ev: 'lea-channel-tls-verify', msg: 'non-loopback mcUrl: TLS verification enabled' });
    let ws;
    try {
      ws = new WebSocketCtor(String(c.mcUrl).replace(/\/$/, '') + '/control.ashx',
        { rejectUnauthorized: !loopback, headers: { 'x-meshauth': xauth, Origin: 'https://127.0.0.1:8443' } });
    } catch (e) {
      svc.connecting = false;
      scheduleReconnect('svc-construct-failed');
      return;
    }
    svc.ws = ws;
    function disconnected(reason) {
      if (svc.ws !== ws) return;
      clearTimeout(handshakeTimer);
      clearInterval(svc.heartbeat);
      svc.heartbeat = null;
      svc.inventory = null;
      svc.inFlight = null;
      svc.ws = null;
      svc.connecting = svc.ready = false;
      // A completed socket write may have reached the host. Never replay it.
      for (const [,p] of svc.pending) {
        clearTimeout(p.timer);
        p.reject(Object.assign(new Error('svc-response-lost'), {uncertain:true}));
      }
      svc.pending.clear();
      notifyReady(new Error('svc-down'));
      scheduleReconnect(reason);
    }
    function terminate(reason) {
      if (svc.ws !== ws) return;
      disconnected(reason);
      try { if (typeof ws.terminate === 'function') ws.terminate(); else ws.close(); } catch {}
    }
    svc.terminate = terminate;
    const handshakeTimer = setTimeout(() => terminate('svc-handshake-timeout'), SVC_HANDSHAKE_MS);
    handshakeTimer.unref?.();
    let missed = 0;
    ws.on('pong', () => { missed = 0; });
    ws.on('open', () => ws._socket?.setNoDelay?.(true));
    ws.on('message', (raw) => {
      if (svc.ws !== ws) return;
      missed = 0;
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (m && m.action === 'close') {
        const cause = String(m.cause || '') + (m.msg ? '/' + String(m.msg) : '');
        log({ ev: 'lea-channel-rejected', cause });
        terminate(/noauth/.test(cause) ? 'noauth' : 'auth-failed');
        return;
      }
      if (m && m.action === 'userinfo') {
        if (svc.ready) return;
        const wasDown = svc.downSince;
        if (typeof ws.ping === 'function') {
          svc.heartbeat = setInterval(() => {
            if (svc.ws !== ws) return;
            // A missed diagnostic pong does not revoke authorization or
            // prove this writable service channel has closed. Actual close,
            // send errors and explicit stop still retire the transport.
            if (missed === 2) log({ev:'lea-channel-pong-unobserved',misses:missed,diagnosticOnly:true});
            missed++;
            try { ws.ping(); } catch { terminate('svc-ping-failed'); }
          }, opts.heartbeatMs || 10000);
          svc.heartbeat.unref?.();
        }
        svc.ready = true; svc.connecting = false;
        svc.failStreak = 0; svc.downSince = 0; svc.nextAttemptAt = 0; svc.pendingReason = '';
        clearTimeout(handshakeTimer);
        log({ ev: 'lea-channel-ready', resumedAfterMs: wasDown ? Date.now() - wasDown : 0 });
        notifyReady();
        return;
      }
      if (m && m.responseid && svc.pending.has(m.responseid)) {
        const p = svc.pending.get(m.responseid);
        if (m.action === p.action || typeof m.result === 'string' || m.action === 'nodes') {
          svc.pending.delete(m.responseid);
          clearTimeout(p.timer);
          p.resolve(m);
        }
      }
    });
    ws.on('close', () => disconnected(svc.ready ? 'svc-closed' : 'svc-closed-unready'));
    ws.on('error', () => terminate('svc-error'));
  }
  function stop() {
    svc.stopped = true;
    clearTimeout(svc.reconnectTimer);
    clearInterval(svc.heartbeat);
    svc.terminate?.('svc-stopped');
    notifyReady(new Error('svc-stopped'));
  }
  function svcEnsure(timeoutMs) {
    if (svc.stopped || !loadCfg() || !WebSocketCtor) return Promise.reject(new Error('svc-down'));
    if (svc.ready && svc.ws) return Promise.resolve();
    const waitMs = Math.max(0, Math.min(timeoutMs == null ? SVC_WAIT_MS : timeoutMs, SVC_WAIT_MS));
    svcConnect();
    if (!waitMs || svc.nextAttemptAt > Date.now() + waitMs) return Promise.reject(new Error('svc-down'));
    return new Promise((resolve, reject) => {
      const cb = error => { clearTimeout(t); if (error) reject(error); else resolve(); };
      const t = setTimeout(() => {
        const i = svc.waiters.indexOf(cb);
        if (i >= 0) svc.waiters.splice(i, 1);
        reject(new Error('svc-down'));
      }, waitMs);
      svc.waiters.push(cb);
    });
  }
  async function svcCall(obj, timeoutMs, beforeWrite) {
    if (!svc.ready || !svc.ws) await svcEnsure(SVC_WAIT_MS);
    if (beforeWrite && beforeWrite() !== true) throw new Error('dispatch-cancelled');
    if (!svc.ws || !svc.ready) throw new Error('svc-down');
    const rid = 'lea-' + (++svc.seq) + '-' + crypto.randomBytes(3).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { svc.pending.delete(rid); reject(new Error('svc-timeout')); }, timeoutMs || 15000);
      svc.pending.set(rid, { resolve, reject, timer, action: obj.action });
      try { svc.ws.send(JSON.stringify(Object.assign({}, obj, { responseid: rid }))); }
      catch (e) {
        svc.pending.delete(rid);
        clearTimeout(timer);
        svc.terminate?.('svc-write-failed');
        reject(Object.assign(new Error('svc-write-uncertain'), {uncertain:true}));
      }
    });
  }

  // 下发单条命令（与 lock-bridge.runCommand 同款形态）。
  async function runCommand(nodeId, cmd, timeoutMs, beforeWrite) {
    const r = await svcCall({ action: 'runcommands', nodeids: [nodeId], type: 0, cmds: cmd, reply: true, runAsUser: 0 },
      timeoutMs || DEFAULT_RUN_TIMEOUT_MS, beforeWrite);
    return (r && typeof r.result === 'string') ? r.result : '';
  }
  // 节点清单：供设备在线判定（conn 位）与 status 接口使用。
  async function listNodes(timeoutMs) {
    const r = await svcCall({ action: 'nodes' }, timeoutMs || 5000);
    if (!r || !r.nodes) return [];
    let arr = Array.isArray(r.nodes) ? r.nodes : Object.values(r.nodes);
    if (arr.some((v) => Array.isArray(v))) {
      const flat = [];
      for (const v of arr) { if (Array.isArray(v)) flat.push(...v); else if (v) flat.push(v); }
      arr = flat;
    }
    return arr;
  }
  function onlineIn(nodes, nodeId) {
    const n = nodes.find(x => nodeMatchesId(x, nodeId));
    if (!n) return false;
    return typeof n.conn === 'number' ? (n.conn & 1) === 1 : null;
  }
  async function nodeOnline(nodeId, timeoutMs, allowRecent = false) {
    try {
      if (!svc.ready || !svc.ws) await svcEnsure(SVC_WAIT_MS);
      const ws = svc.ws;
      if (!ws || !svc.ready) return null;
      const last = svc.inventory;
      if (allowRecent && last && performance.now() - last.at < 750 && onlineIn(last.nodes, nodeId) === true) return true;
      // One inventory read per connection, shared across devices. Keep
      // explicit status calls fresh. No ownership or key data is cached.
      if (!svc.inFlight) {
        const pending = listNodes(timeoutMs).then(nodes => {
          if (svc.ws !== ws) throw Error('svc-replaced');
          svc.inventory = {nodes, at:performance.now()};
          return nodes;
        }).finally(() => { if (svc.inFlight === pending) svc.inFlight = null; });
        svc.inFlight = pending;
      }
      const nodes = await svc.inFlight;
      return svc.ws === ws ? onlineIn(nodes, nodeId) : null;
    } catch { return null; }
  }
  // Slow node-list telemetry need not delay an already authorized command
  // on a live socket. Do not claim that the remote host is online.
  async function checkDispatch(nodeId) {
    try {
      if (!svc.ready || !svc.ws) await svcEnsure(SVC_WAIT_MS);
      const ws = svc.ws;
      let timer;
      try {
        const result = await Promise.race([nodeOnline(nodeId, 3000, true),
          new Promise(resolve => { timer = setTimeout(() => resolve(null), opts.inventoryWaitMs || 250); })]);
        if (!ws || ws !== svc.ws || !svc.ready) return null;
        return result == null ? 'unknown' : result;
      } finally { clearTimeout(timer); }
    } catch { return null; }
  }
  // 删 MeshCentral 节点记录（卸载注销用）。
  // 上游依据：MeshCentral master meshuser.js `case 'removedevices'`——
  // control.ashx 消息 { action:'removedevices', nodeids:[...] }，回包
  // { action:'removedevices', responseid, result:'ok'|错误串 }；服务端
  // 删节点本体＋ if/nt/lc/si/al 附属记录、全部事件与用户链接，并断开
  // agent 连接；调用账号须对该节点有 MESHRIGHT_UNINSTALL（0x8000）权限。
  // nodeids 传裸 id：服务端按 `node/<domain>/<bare>` 补全（默认域 id 为
  // 空串，即 node//<bare>，与本产品全形一致）。节点已不在／通道不可达
  // 时 svcCall 抛错或回错误串，由调用方按 best-effort 处理（注销不因此
  // 失败，见 lea-routes handleDeregister）。
  async function deleteNode(nodeId, timeoutMs) {
    const r = await svcCall({ action: 'removedevices', nodeids: [bareNodeId(nodeId)] }, timeoutMs || 5000);
    const result = (r && typeof r.result === 'string') ? r.result : '';
    return { ok: result === 'ok', result };
  }
  function status() {
    return { configured: !!loadCfg(), ready: !!(svc.ready && svc.ws), failStreak: svc.failStreak };
  }

  return { runCommand, listNodes, nodeOnline, checkDispatch, connect:svcConnect, stop, deleteNode, status, svcCall, bareNodeId, nodeMatchesId, _test: { svc, loadCfg, mcUrlIsLoopback } };
}

module.exports = { createLeaChannel, bareNodeId, nodeMatchesId };
