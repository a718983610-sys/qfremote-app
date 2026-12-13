/*
 * 网页端会话通道（补改线3，2026-12-13）：双向纯文本剪贴板 + 原生拖拽
 * 请求构造 + 音频能力声明。注入式：navigator.clipboard 与 transport
 * 由调用方注入（浏览器权限/用户手势约束在调用层处理），本模块纯逻辑
 * 可离线单测。剪贴板正文不进日志。音频采集/播放真机 NOT_RUN。
 */
export const CLIPBOARD_MAX_BYTES = 256 * 1024;

async function sha256Hex(text) {
  const buf = new TextEncoder().encode(text);
  if (globalThis.crypto && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // 无 SubtleCrypto（非安全上下文/单测）时退回 FNV 标记，仅作去重键，
  // 明确标注不可作完整性校验（服务端仍以自身 sha256 为准）。
  let h = 0x811c9dc5;
  for (const b of buf) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return 'fnv:' + h.toString(16).padStart(8, '0');
}

export function validateClipboardText(text) {
  if (typeof text !== 'string') return { ok: false, code: 'CLIPBOARD_NOT_TEXT' };
  if (text.includes('\0')) return { ok: false, code: 'CLIPBOARD_NUL' };
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > CLIPBOARD_MAX_BYTES) return { ok: false, code: 'CLIPBOARD_TOO_LARGE', bytes };
  return { ok: true, bytes };
}

export function createWebSessionChannels(opts = {}) {
  const clipboard = opts.clipboard || (typeof navigator !== 'undefined' ? navigator.clipboard : null);
  const transport = opts.transport;
  if (!transport || typeof transport.pushClipboard !== 'function') {
    throw new Error('session-channels: transport.pushClipboard 注入缺失');
  }
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  let lastPushedKey = null;
  let lastAppliedKey = null;
  let enabled = opts.enabled !== false;

  // 用户手势内调用（浏览器剪贴板读权限要求）：读本地→推送远端。
  async function pushLocal() {
    if (!enabled) return { ok: true, pushed: false, reason: 'disabled' };
    if (!clipboard || typeof clipboard.readText !== 'function') return { ok: false, code: 'CLIPBOARD_API_UNAVAILABLE' };
    let text;
    try { text = await clipboard.readText(); } catch (e) { return { ok: false, code: 'CLIPBOARD_READ_DENIED' }; }
    if (!text) return { ok: true, pushed: false, reason: 'empty' };
    const v = validateClipboardText(text);
    if (!v.ok) return { ok: false, code: v.code };
    const key = await sha256Hex(text);
    if (key === lastPushedKey || key === lastAppliedKey) return { ok: true, pushed: false, reason: 'unchanged' };
    lastPushedKey = key;
    await transport.pushClipboard({ type: 'clipboard', origin: 'local', text, bytes: v.bytes });
    log('webchannels.clipboard-push bytes=' + v.bytes);
    return { ok: true, pushed: true, bytes: v.bytes };
  }

  async function onRemoteClipboard(msg) {
    if (!enabled) return { ok: true, applied: false, reason: 'disabled' };
    if (!msg || typeof msg.text !== 'string') return { ok: false, code: 'CLIPBOARD_BAD_MSG' };
    const v = validateClipboardText(msg.text);
    if (!v.ok) return { ok: false, code: v.code };
    const key = await sha256Hex(msg.text);
    if (key === lastPushedKey || key === lastAppliedKey) return { ok: true, applied: false, reason: 'echo-suppressed' };
    if (!clipboard || typeof clipboard.writeText !== 'function') return { ok: false, code: 'CLIPBOARD_API_UNAVAILABLE' };
    try { await clipboard.writeText(msg.text); } catch (e) { return { ok: false, code: 'CLIPBOARD_WRITE_DENIED' }; }
    lastAppliedKey = key;
    log('webchannels.clipboard-apply bytes=' + v.bytes);
    return { ok: true, applied: true, bytes: v.bytes };
  }

  function buildDragRequest(input = {}) {
    for (const p of [input.from, input.to]) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0) return { ok: false, code: 'DRAG_BAD_POINT' };
    }
    const button = input.button === undefined ? 'left' : String(input.button);
    if (!['left', 'right'].includes(button)) return { ok: false, code: 'DRAG_BAD_BUTTON' };
    const steps = input.steps === undefined ? 12 : Number(input.steps);
    if (!Number.isInteger(steps) || steps < 2 || steps > 64) return { ok: false, code: 'DRAG_BAD_STEPS' };
    return { ok: true, request: { from: { x: Math.round(input.from.x), y: Math.round(input.from.y) },
      to: { x: Math.round(input.to.x), y: Math.round(input.to.y) }, button, steps } };
  }

  function audioCapabilities() {
    return { codecs: ['opus', 'pcm16'], sampleRates: [48000, 24000, 16000], channels: 2, capturePlayback: 'NOT_RUN' };
  }

  return { pushLocal, onRemoteClipboard, buildDragRequest, audioCapabilities,
    setEnabled: (v) => { enabled = !!v; }, isEnabled: () => enabled };
}
