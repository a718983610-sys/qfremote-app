'use strict';
/*
 * session-channels.js — 双向剪贴板 / 远端原生拖拽 / 音频回归 协议层
 * （补改线3，2026-12-13；基准 integration10 @1c444aa）
 *
 * 现有通道实查结论（写代码前已核）：
 * - 桥 KVM（kvm.js）只有键鼠/画面帧编码（mouse cmd2、key cmd1、
 *   KEYUNICODE cmd85、refresh cmd6 等），无剪贴板、无音频帧型；
 *   被控端 agent 是否支持剪贴板/音频通道无任何在仓证据。
 * - 鼠标 down/up/move 已齐（bridge /mouse + 输入队列），原生拖拽
 *   可在现有通道上以 move→down→插值 move→up 序列实现，不需新帧型。
 * - 录制侧 clipboard 事件只记字节数（recording-core/qf-recording），
 *   本模块沿用：审计/日志只记 bytes+sha256，绝不记剪贴板正文。
 *
 * 本模块只做纯协议与状态机（可离线单测）：
 * 1) ClipboardChannel：双向纯文本同步状态机。本地变更→待推送；
 *    远端推送→待应用；回声抑制（自己推出的内容被对方回推时不
 *    重复应用）；大小上限；内容哈希去重；版本号单调。
 * 2) buildDragPlan：原生拖拽计划（起点 move、down、插值 move、
 *    终点 up），步数/时长有界，坐标校验 fail-closed。
 * 3) AudioChannel：能力协商 + 帧编解码（PCM16/Opus 透传标记）+
 *    抖动缓冲（乱序重排、丢帧计数、静音填充标记）。真机音频
 *    采集/播放不在本层，登记 NOT_RUN，见 SUMMARY。
 */
const crypto = require('crypto');

const CLIPBOARD_MAX_BYTES = 256 * 1024; // 纯文本上限 256 KiB
const DRAG_MAX_STEPS = 64;
const DRAG_MIN_STEPS = 2;
const AUDIO_CODECS = Object.freeze(['pcm16', 'opus']);
const AUDIO_SAMPLE_RATES = Object.freeze([8000, 16000, 24000, 48000]);
const AUDIO_MAX_FRAME_BYTES = 64 * 1024;

function sha256Hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

// ---------- 双向剪贴板 ----------
function validateClipboardText(text) {
  if (typeof text !== 'string') return { ok: false, code: 'CLIPBOARD_NOT_TEXT' };
  // 拒绝 NUL 与孤立代理（与 kvm.js unicode 纪律一致：零帧 fail-closed）
  if (text.includes('\0')) return { ok: false, code: 'CLIPBOARD_NUL' };
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xD800 && c <= 0xDBFF) {
      const n = text.charCodeAt(i + 1);
      if (!(n >= 0xDC00 && n <= 0xDFFF)) return { ok: false, code: 'CLIPBOARD_LONE_SURROGATE' };
      i++;
    } else if (c >= 0xDC00 && c <= 0xDFFF) return { ok: false, code: 'CLIPBOARD_LONE_SURROGATE' };
  }
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > CLIPBOARD_MAX_BYTES) return { ok: false, code: 'CLIPBOARD_TOO_LARGE', bytes, maxBytes: CLIPBOARD_MAX_BYTES };
  return { ok: true, bytes, sha256: sha256Hex(Buffer.from(text, 'utf8')) };
}

class ClipboardChannel {
  constructor() {
    this.version = 0;          // 本地单调版本（每次接受变更 +1）
    this.current = null;       // { text, bytes, sha256, origin, version, at }
    this.lastPushedSha = null; // 自己推出去的内容哈希（回声抑制）
  }
  // 本地剪贴板变更（用户在本端复制）。返回应推送给对端的消息，或 null（无变化/回声）。
  localChanged(text, now = Date.now()) {
    const v = validateClipboardText(text);
    if (!v.ok) return { ok: false, code: v.code };
    if (this.current && this.current.sha256 === v.sha256) return { ok: true, push: null, reason: 'unchanged' };
    this.version += 1;
    this.current = { text, bytes: v.bytes, sha256: v.sha256, origin: 'local', version: this.version, at: now };
    this.lastPushedSha = v.sha256;
    return { ok: true, push: { type: 'clipboard', version: this.version, bytes: v.bytes, sha256: v.sha256, text } };
  }
  // 收到对端推送。返回应应用到本地剪贴板的内容，或 null（回声/旧版/无变化）。
  remotePushed(msg, now = Date.now()) {
    if (!msg || msg.type !== 'clipboard') return { ok: false, code: 'CLIPBOARD_BAD_MSG' };
    const v = validateClipboardText(msg.text);
    if (!v.ok) return { ok: false, code: v.code };
    if (msg.sha256 && msg.sha256 !== v.sha256) return { ok: false, code: 'CLIPBOARD_HASH_MISMATCH' };
    if (v.sha256 === this.lastPushedSha && this.current && this.current.origin === 'local') {
      return { ok: true, apply: null, reason: 'echo-suppressed' };
    }
    if (this.current && this.current.sha256 === v.sha256) return { ok: true, apply: null, reason: 'unchanged' };
    this.version += 1;
    this.current = { text: msg.text, bytes: v.bytes, sha256: v.sha256, origin: 'remote', version: this.version, at: now };
    return { ok: true, apply: { text: msg.text, bytes: v.bytes, sha256: v.sha256, version: this.version } };
  }
  // 审计安全的元数据（无正文）。
  meta() {
    if (!this.current) return { present: false, version: this.version };
    const c = this.current;
    return { present: true, version: c.version, bytes: c.bytes, sha256: c.sha256, origin: c.origin, at: c.at };
  }
}

// GET 调用方视图。正文留在通道内存里，响应当中没有 text。
// 旧调用方如果还读 json.text，会得到 undefined。改读
// clipboard.bytes、clipboard.sha256、clipboard.version。
// 写入仍走 POST {text}；POST 响应同样不回正文，调用方用自己算出的
// sha256 和响应里的 sha256 核对。
function publicClipboardView(channel) {
  const meta = channel && typeof channel.meta === 'function' ? channel.meta() : { present: false, version: 0 };
  const present = meta.present === true;
  return {
    ok: true,
    bodyIncluded: false,
    compat: 'text-field-removed',
    clipboard: {
      present,
      version: Number.isInteger(meta.version) ? meta.version : 0,
      bytes: present ? meta.bytes : 0,
      sha256: present ? meta.sha256 : null,
      origin: present ? meta.origin : null,
    },
  };
}

// ---------- 远端原生拖拽 ----------
function buildDragPlan(input) {
  const o = input || {};
  const pts = [o.from, o.to];
  for (const p of pts) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0) {
      return { ok: false, code: 'DRAG_BAD_POINT' };
    }
  }
  const button = o.button === undefined ? 'left' : String(o.button);
  if (!['left', 'right'].includes(button)) return { ok: false, code: 'DRAG_BAD_BUTTON' };
  let steps = o.steps === undefined ? 12 : Number(o.steps);
  if (!Number.isInteger(steps) || steps < DRAG_MIN_STEPS || steps > DRAG_MAX_STEPS) {
    return { ok: false, code: 'DRAG_BAD_STEPS' };
  }
  const from = { x: Math.round(o.from.x), y: Math.round(o.from.y) };
  const to = { x: Math.round(o.to.x), y: Math.round(o.to.y) };
  // 可选途经点（原生拖拽常需绕行/悬停轨迹），有界校验
  const via = Array.isArray(o.via) ? o.via : [];
  if (via.length > 16) return { ok: false, code: 'DRAG_TOO_MANY_VIA' };
  for (const p of via) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0) return { ok: false, code: 'DRAG_BAD_POINT' };
  }
  const anchors = [from, ...via.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })), to];
  const plan = [{ kind: 'move', x: from.x, y: from.y, button, counter: 'mouse' },
                { kind: 'down', x: from.x, y: from.y, button, counter: 'mouse' }];
  // 沿锚点折线等距插值 steps 个 move（不含起点、含终点）
  const segs = [];
  let total = 0;
  for (let i = 1; i < anchors.length; i++) {
    const d = Math.hypot(anchors[i].x - anchors[i - 1].x, anchors[i].y - anchors[i - 1].y);
    segs.push(d); total += d;
  }
  for (let s = 1; s <= steps; s++) {
    let dist = total === 0 ? 0 : (total * s) / steps;
    let x = to.x, y = to.y;
    for (let i = 1; i < anchors.length; i++) {
      if (dist <= segs[i - 1] || i === anchors.length - 1) {
        const t = segs[i - 1] === 0 ? 1 : Math.min(1, dist / segs[i - 1]);
        x = Math.round(anchors[i - 1].x + (anchors[i].x - anchors[i - 1].x) * t);
        y = Math.round(anchors[i - 1].y + (anchors[i].y - anchors[i - 1].y) * t);
        break;
      }
      dist -= segs[i - 1];
    }
    plan.push({ kind: 'move', x, y, button, counter: 'mouse' });
  }
  plan.push({ kind: 'up', x: to.x, y: to.y, button, counter: 'mouse' });
  return { ok: true, plan, from, to, button, steps };
}

// ---------- 音频（协议与回归层；真机采集/播放 NOT_RUN） ----------
function negotiateAudio(local, remote) {
  const l = local || {}, r = remote || {};
  const codecs = AUDIO_CODECS.filter((c) => (l.codecs || []).includes(c) && (r.codecs || []).includes(c));
  const rates = AUDIO_SAMPLE_RATES.filter((s) => (l.sampleRates || []).includes(s) && (r.sampleRates || []).includes(s));
  if (!codecs.length || !rates.length) {
    return { ok: false, code: 'AUDIO_NO_COMMON_FORMAT', state: 'NOT_RUN', reason: '双方无共同音频格式或对端未声明音频能力' };
  }
  // 优先 opus（带宽），采样率取共同最高
  const codec = codecs.includes('opus') ? 'opus' : codecs[0];
  const sampleRate = Math.max(...rates);
  const channels = (l.channels === 2 && r.channels === 2) ? 2 : 1;
  return { ok: true, format: { codec, sampleRate, channels, frameMs: 20 } };
}

// 帧线格式：[magic 'QFA1'][seq u32BE][tsMs u32BE][codec u8][len u32BE][payload]
const AUDIO_MAGIC = Buffer.from('QFA1', 'ascii');
function encodeAudioFrame({ seq, tsMs, codec, payload }) {
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xFFFFFFFF) throw new TypeError('audio-bad-seq');
  if (!AUDIO_CODECS.includes(codec)) throw new TypeError('audio-bad-codec');
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  if (body.length > AUDIO_MAX_FRAME_BYTES) throw new TypeError('audio-frame-too-large');
  const head = Buffer.alloc(4 + 4 + 4 + 1 + 4);
  AUDIO_MAGIC.copy(head, 0);
  head.writeUInt32BE(seq >>> 0, 4);
  head.writeUInt32BE((tsMs >>> 0), 8);
  head.writeUInt8(codec === 'opus' ? 1 : 0, 12);
  head.writeUInt32BE(body.length, 13);
  return Buffer.concat([head, body]);
}
function decodeAudioFrame(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 17) return { ok: false, code: 'AUDIO_FRAME_SHORT' };
  if (!buf.subarray(0, 4).equals(AUDIO_MAGIC)) return { ok: false, code: 'AUDIO_FRAME_MAGIC' };
  const len = buf.readUInt32BE(13);
  if (len > AUDIO_MAX_FRAME_BYTES || buf.length !== 17 + len) return { ok: false, code: 'AUDIO_FRAME_LENGTH' };
  const codecByte = buf.readUInt8(12);
  if (codecByte !== 0 && codecByte !== 1) return { ok: false, code: 'AUDIO_FRAME_CODEC' };
  return { ok: true, seq: buf.readUInt32BE(4), tsMs: buf.readUInt32BE(8), codec: codecByte === 1 ? 'opus' : 'pcm16', payload: buf.subarray(17) };
}

// 抖动缓冲：按 seq 重排输出；缺口超过窗口计丢帧并以静音标记填充（回归判定用）。
class AudioJitterBuffer {
  constructor({ windowFrames = 5 } = {}) {
    this.window = Math.max(1, Math.min(50, windowFrames | 0));
    this.nextSeq = null;
    this.buf = new Map();
    this.stats = { received: 0, emitted: 0, lost: 0, late: 0, duplicate: 0 };
  }
  push(frame) {
    this.stats.received++;
    if (this.nextSeq === null) this.nextSeq = frame.seq;
    if (frame.seq < this.nextSeq) { this.stats.late++; return []; }
    if (this.buf.has(frame.seq)) { this.stats.duplicate++; return []; }
    this.buf.set(frame.seq, frame);
    return this._drain(false);
  }
  flush() { return this._drain(true); }
  _drain(force) {
    const out = [];
    for (;;) {
      const f = this.buf.get(this.nextSeq);
      if (f) { this.buf.delete(this.nextSeq); this.nextSeq++; this.stats.emitted++; out.push(f); continue; }
      const maxSeq = this.buf.size ? Math.max(...this.buf.keys()) : null;
      const gapTooBig = maxSeq !== null && (maxSeq - this.nextSeq) >= this.window;
      if ((force && maxSeq !== null) || gapTooBig) {
        this.stats.lost++;
        out.push({ seq: this.nextSeq, silence: true, payload: Buffer.alloc(0) });
        this.nextSeq++;
        continue;
      }
      break;
    }
    return out;
  }
}

module.exports = {
  CLIPBOARD_MAX_BYTES, DRAG_MAX_STEPS, AUDIO_CODECS, AUDIO_SAMPLE_RATES, AUDIO_MAX_FRAME_BYTES,
  validateClipboardText, ClipboardChannel, publicClipboardView, buildDragPlan,
  negotiateAudio, encodeAudioFrame, decodeAudioFrame, AudioJitterBuffer,
};
