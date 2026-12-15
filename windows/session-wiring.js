'use strict';
/*
 * QFRemote Windows 运行端 — 会话层接线（3.0.0，2026-12-13 父线补做⑧）
 * =====================================================================
 * 豆包排查结论：assistbridge 无「就绪未接线」项，真实未接线在
 * windows 会话层 3 处（qf-protocol.js 文件头自证）。本模块是会话层
 * 接线件，main.js 在 openSession/closeSession 调用：
 *
 *   1. 中继选路：resolveSessionBase() 走 qf-relay 选路（宣告列表 →
 *      白名单校验 → 三级回退），选中的 relay.url 作会话深链基址，
 *      不再硬编码 SESSION_BASE_URL。列表为空、401、503、网络失败或三级耗尽
 *      → 降级态不新开会话（QF-RELAY-1 §2.3）。HTTP 404 以及回环地址上的
 *      /console-engine/ 只改回本次请求的控制台源，不采用响应体里的地址。
 *      dialFn 只做拨号前校验（URL 合法＋https/http），真实建连是
 *      会话视图 loadURL 本身；页面加载失败走既有断线友好页与
 *      watchdog 重连，不在本模块假装拨号成功/失败的回退循环。
 *   2. 画质探针：真实测量采样器——周期对自家源 release.json 发
 *      GET 计时（extRequest，retries=0），rttMs=最近一次往返耗时，
 *      jitterMs=相邻成功样本 RTT 差的均值，lossPct=窗口内失败
 *      占比，lossSamples=窗口样本数。每个新结果只上报一次；成功数不足两次
 *      或最新一次失败时不上报——不伪造 RTT/丢包/抖动
 *      （qf-quality.js 文件头口径）。注：这是壳到自家源的 HTTP
 *      往返测量，不是观看端下行丢包的媒体层统计；媒体层统计
 *      （WebRTC getStats）未实现，HTTP 样本只作本地源站诊断，不上报画质策略。
 *   3. 录像埋点：start() 调 recording.start（策略 off 时服务端
 *      返回 POLICY_OFF，记日志、不发事件，UI 口径见
 *      qf-recording.js）；reportKey() 上报按键事件——仅白名单功能键
 *      记按键名，其他输入只记 'Char'（不记密码等输入内容，规范
 *      §1.1）；reportFrameMarker() 在会话页
 *      加载完成时上报 frame-marker。鼠标/剪贴板捕获未实现
 *      （主进程无会话页鼠标事件源；剪贴板轮询侵入性高不做），
 *      不伪造事件。end 由 qf-protocol.unbindSession 既有路径做。
 */

const { HTTP_ORIGIN_OBSERVATION } = require('./qf-quality');
const connectRoute = require('./connect-route');
const PROBE_SAMPLE_INTERVAL_MS = 2000;
const PROBE_WINDOW = 60;

// UTF-16 length is not a privacy boundary: emoji, composed characters
// and IME text can span several code units. Never store the unknown payload.
const FUNCTION_KEYS = new Set([
  'Enter', 'Tab', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock',
  'Escape', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'NumLock', 'ScrollLock',
  'Pause', 'PrintScreen', 'ContextMenu',
  ...Array.from({ length: 24 }, (_, i) => 'F' + (i + 1))
]);
function sanitizeKeyName(key) {
  if (typeof key !== 'string' || !key) return '';
  return FUNCTION_KEYS.has(key) ? key : 'Char';
}

function createSessionWiring(opts) {
  const o = opts || {};
  if (!o.qfProtocol || !o.qfProtocol.relay || !o.qfProtocol.quality || !o.qfProtocol.recording) {
    throw new Error('session-wiring: qfProtocol 注入缺失');
  }
  if (typeof o.request !== 'function') throw new Error('session-wiring: request 注入缺失');
  if (typeof o.probeUrl !== 'string' || !o.probeUrl) throw new Error('session-wiring: probeUrl 缺失');
  const qfProtocol = o.qfProtocol;
  const request = o.request;
  const probeUrl = o.probeUrl;
  const requestBase = typeof o.requestBase === 'string' ? o.requestBase : '';
  const nowMs = typeof o.nowMs === 'function' ? o.nowMs : Date.now;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const timer = o.timer || { setTimeout: setTimeout, clearTimeout: clearTimeout };

  // ---- 1. 中继选路 ----
  async function resolveSessionBase() {
    const r = await qfProtocol.relay.selectRelay(async (relay, dialUrl) => {
      try {
        const u = new URL(dialUrl);
        return u.protocol === 'https:' || u.protocol === 'http:';
      } catch (e) { return false; }
    });
    const decided = connectRoute.decideSessionRoute(r, { requestBase });
    if (decided.ok && decided.baseUrl) {
      if (decided.endpointAbsent) log('session-wiring.relay-endpoint-absent');
      else if (decided.rewritten) log('session-wiring.relay-host-rewritten id=' + (decided.relayId || '') + ' tier=' + decided.tier);
      else log('session-wiring.relay id=' + (decided.relayId || '') + ' tier=' + decided.tier + ' reason=' + (decided.reason || ''));
      return decided;
    }
    log('session-wiring.relay-degraded kind=' + (decided.kind || '') + ' reason=' + (decided.reason || ''));
    return decided;
  }

  // ---- 2. 画质探针真实测量采样 ----
  const samples = []; // { ok:boolean, rttMs:number|null }
  let samplerTimer = null;
  let generation = 0;

  async function sampleOnce(run = generation) {
    const t0 = nowMs();
    let ok = false;
    try {
      const res = await request('GET', probeUrl, null);
      ok = !!(res && Number.isInteger(res.status) && res.status >= 200 && res.status < 300);
    } catch (e) { ok = false; }
    // A response from a stopped sampler cannot repopulate the next device's window.
    if (run !== generation) return null;
    const elapsed = nowMs() - t0;
    if (!Number.isFinite(elapsed) || elapsed < 0) return null;
    const rttMs = ok ? elapsed : null;
    samples.push({ ok, rttMs });
    while (samples.length > PROBE_WINDOW) samples.shift();
    return { ok, rttMs };
  }

  function measure() {
    const oks = samples.filter((s) => s.ok);
    if (oks.length < 2 || samples.length < 2) return null; // 样本不足不上报，不伪造
    let jitterSum = 0;
    for (let i = 1; i < oks.length; i++) jitterSum += Math.abs(oks[i].rttMs - oks[i - 1].rttMs);
    return {
      observationSource: HTTP_ORIGIN_OBSERVATION,
      rttMs: oks[oks.length - 1].rttMs,
      jitterMs: Math.round(jitterSum / (oks.length - 1)),
      lossPct: Math.round(((samples.length - oks.length) / samples.length) * 1000) / 10,
      lossSamples: samples.length
    };
  }

  function startSampler() {
    stopSampler();
    const run = generation;
    const tick = async () => {
      if (run !== generation) return;
      samplerTimer = null;
      try { await sampleOnce(run); } catch (e) { /* ignore */ }
      if (run !== generation) return;
      samplerTimer = timer.setTimeout(tick, PROBE_SAMPLE_INTERVAL_MS);
      if (samplerTimer && typeof samplerTimer.unref === 'function') {
        try { samplerTimer.unref(); } catch (e) { /* ignore */ }
      }
    };
    samplerTimer = timer.setTimeout(tick, 0);
    if (samplerTimer && typeof samplerTimer.unref === 'function') {
      try { samplerTimer.unref(); } catch (e) { /* ignore */ }
    }
    // Quality probes can tick several times per HTTP observation. A repeated
    // reading would fabricate a sustained health or degradation streak.
    let consumed = null;
    return () => {
      if (run !== generation) return null;
      const latest = samples[samples.length - 1];
      if (!latest || !latest.ok || latest === consumed) return null;
      consumed = latest;
      return measure();
    };
  }

  function stopSampler() {
    generation++;
    samples.length = 0;
    if (samplerTimer !== null && samplerTimer !== undefined) {
      try { timer.clearTimeout(samplerTimer); } catch (e) { /* ignore */ }
      samplerTimer = null;
    }
  }

  // ---- 3. 会话启停：探针 + 录像 ----
  // ids: { sessionId, deviceId }。录制 start 是异步 best-effort，
  // 不阻塞开会话；POLICY_OFF 只记日志（当前会话不录制）。
  function start(ids) {
    const a = ids || {};
    const readFresh = startSampler();
    try { qfProtocol.quality.startProbing(readFresh); } catch (e) {
      log('session-wiring.probing-throw ' + (e && e.message || String(e)));
    }
    const recP = qfProtocol.recording.start({
      sessionId: a.sessionId || undefined,
      deviceId: a.deviceId || '',
      tier: qfProtocol.quality.getTier ? qfProtocol.quality.getTier() : undefined
    }).then((r) => {
      log('session-wiring.recording-start ' + (r.ok ? 'ok session=' + r.sessionId
        : 'skip kind=' + r.kind + (r.code ? ' code=' + r.code : '')));
      return r;
    }).catch((e) => {
      log('session-wiring.recording-start-throw ' + (e && e.message || String(e)));
      return { ok: false, kind: 'throw' };
    });
    return recP;
  }

  // 停采样器；探针停与录制 end 由 qf-protocol.unbindSession 做。
  function stop() { stopSampler(); }

  function reportKey(key) {
    const name = sanitizeKeyName(key);
    if (!name) return Promise.resolve({ ok: false, kind: 'empty-key' });
    if (qfProtocol.recording.getState() !== 'recording') {
      return Promise.resolve({ ok: false, kind: 'not-recording' });
    }
    return qfProtocol.recording.reportEvent({
      type: 'input', kind: 'key', key: name, x: 0, y: 0, at: nowMs()
    }).catch(() => ({ ok: false, kind: 'throw' }));
  }

  function reportFrameMarker() {
    if (qfProtocol.recording.getState() !== 'recording') {
      return Promise.resolve({ ok: false, kind: 'not-recording' });
    }
    return qfProtocol.recording.reportEvent({
      type: 'frame-marker', at: nowMs()
    }).catch(() => ({ ok: false, kind: 'throw' }));
  }

  return {
    resolveSessionBase,
    start,
    stop,
    reportKey,
    reportFrameMarker,
    // 测试出口
    _sampleOnce: sampleOnce,
    _measure: measure,
    _samples: () => samples.slice()
  };
}

module.exports = { createSessionWiring, sanitizeKeyName, PROBE_SAMPLE_INTERVAL_MS, PROBE_WINDOW };
