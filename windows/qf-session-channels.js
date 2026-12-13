'use strict';
/*
 * QFRemote Windows 运行端 — 会话通道客户端（补改线3，2026-12-13）
 * 双向纯文本剪贴板同步 + 原生拖拽请求 + 音频能力声明。
 *
 * 注入式设计（与 qf-protocol.js 同口径）：本地剪贴板读写、远端传输
 * 全部由调用方注入，本模块不直接 require electron、不开定时器
 * （轮询节拍由会话层驱动 tick()），便于离线单测。
 * - 本地复制 → tick() 检出变化 → 经 transport.pushClipboard 推送；
 * - 远端推送 → onRemoteClipboard() 应用到本地（回声抑制：自己推
 *   出的内容被回推时不重复写本地）；
 * - 拖拽 → buildDragRequest() 校验后交 transport.drag（桥 /drag）；
 * - 音频 → audioCapabilities() 声明本端格式供协商；采集/播放
 *   真机 NOT_RUN，本模块不伪造音频流。
 * 剪贴板正文绝不进日志：log 只记 bytes/sha256 前缀。
 */
const crypto = require('crypto');
const MAX_BYTES = 256 * 1024;
function sha256Hex(text) { return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'); }
function validateText(text) {
  if (typeof text !== 'string') return { ok: false, code: 'CLIPBOARD_NOT_TEXT' };
  if (text.includes('\0')) return { ok: false, code: 'CLIPBOARD_NUL' };
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_BYTES) return { ok: false, code: 'CLIPBOARD_TOO_LARGE', bytes };
  return { ok: true, bytes, sha256: sha256Hex(text) };
}

function createSessionChannelsClient(opts) {
  const o = opts || {};
  if (typeof o.readLocalClipboard !== 'function') throw new Error('qf-session-channels: readLocalClipboard 注入缺失');
  if (typeof o.writeLocalClipboard !== 'function') throw new Error('qf-session-channels: writeLocalClipboard 注入缺失');
  if (!o.transport || typeof o.transport.pushClipboard !== 'function') throw new Error('qf-session-channels: transport.pushClipboard 注入缺失');
  const log = typeof o.log === 'function' ? o.log : () => {};
  let lastLocalSha = null;
  let lastPushedSha = null;
  let lastAppliedSha = null;
  let enabled = o.enabled !== false;

  async function tick() {
    if (!enabled) return { ok: true, pushed: false, reason: 'disabled' };
    let text;
    try { text = await o.readLocalClipboard(); } catch (e) { return { ok: false, code: 'CLIPBOARD_READ_FAILED' }; }
    if (typeof text !== 'string' || text === '') return { ok: true, pushed: false, reason: 'empty' };
    const v = validateText(text);
    if (!v.ok) return { ok: false, code: v.code };
    if (v.sha256 === lastLocalSha || v.sha256 === lastAppliedSha) return { ok: true, pushed: false, reason: 'unchanged' };
    lastLocalSha = v.sha256;
    lastPushedSha = v.sha256;
    await o.transport.pushClipboard({ type: 'clipboard', origin: 'local', text, bytes: v.bytes, sha256: v.sha256 });
    log('qfchannels.clipboard-push bytes=' + v.bytes + ' sha=' + v.sha256.slice(0, 12));
    return { ok: true, pushed: true, bytes: v.bytes, sha256: v.sha256 };
  }

  async function onRemoteClipboard(msg) {
    if (!enabled) return { ok: true, applied: false, reason: 'disabled' };
    if (!msg || typeof msg.text !== 'string') return { ok: false, code: 'CLIPBOARD_BAD_MSG' };
    const v = validateText(msg.text);
    if (!v.ok) return { ok: false, code: v.code };
    if (msg.sha256 && msg.sha256 !== v.sha256) return { ok: false, code: 'CLIPBOARD_HASH_MISMATCH' };
    if (v.sha256 === lastPushedSha || v.sha256 === lastAppliedSha) return { ok: true, applied: false, reason: 'echo-suppressed' };
    await o.writeLocalClipboard(msg.text);
    lastAppliedSha = v.sha256;
    lastLocalSha = v.sha256;
    log('qfchannels.clipboard-apply bytes=' + v.bytes + ' sha=' + v.sha256.slice(0, 12));
    return { ok: true, applied: true, bytes: v.bytes, sha256: v.sha256 };
  }

  function buildDragRequest(input) {
    const d = input || {};
    for (const p of [d.from, d.to]) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0) return { ok: false, code: 'DRAG_BAD_POINT' };
    }
    const button = d.button === undefined ? 'left' : String(d.button);
    if (!['left', 'right'].includes(button)) return { ok: false, code: 'DRAG_BAD_BUTTON' };
    const steps = d.steps === undefined ? 12 : Number(d.steps);
    if (!Number.isInteger(steps) || steps < 2 || steps > 64) return { ok: false, code: 'DRAG_BAD_STEPS' };
    return { ok: true, request: { from: { x: Math.round(d.from.x), y: Math.round(d.from.y) },
      to: { x: Math.round(d.to.x), y: Math.round(d.to.y) }, button, steps,
      via: Array.isArray(d.via) ? d.via.slice(0, 16).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) : [] } };
  }

  async function drag(input) {
    const built = buildDragRequest(input);
    if (!built.ok) return built;
    if (typeof o.transport.drag !== 'function') return { ok: false, code: 'DRAG_TRANSPORT_MISSING' };
    const out = await o.transport.drag(built.request);
    log('qfchannels.drag steps=' + built.request.steps);
    return { ok: true, result: out };
  }

  function audioCapabilities() {
    // 仅声明协议能力；真机采集/播放 NOT_RUN（见 SUMMARY），不声称可用。
    return { codecs: ['opus', 'pcm16'], sampleRates: [48000, 24000, 16000], channels: 2, capturePlayback: 'NOT_RUN' };
  }

  return { tick, onRemoteClipboard, buildDragRequest, drag, audioCapabilities,
    setEnabled: (v) => { enabled = !!v; }, isEnabled: () => enabled };
}
module.exports = { createSessionChannelsClient, validateText, MAX_BYTES };
