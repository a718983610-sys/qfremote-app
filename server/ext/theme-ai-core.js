'use strict';
// 主题 AI 生成接口层（2026-12-13 隔离实现，⑤主题 AI 生成）。
// 链路：Pro 资格门 -> 上传校验 -> 生成任务状态机 -> AI 通道适配接口
//      -> 核心商标环点不变校验 -> 生成结果落主题目录（theme-core ai-custom）
//      -> 功能图标风格映射 -> Pro 到期由 theme-core.viewOf 降级经典、续费恢复。
// 真实 AI 通道：无密钥时适配器 configured=false，任务如实失败 AI_NOT_CONFIGURED，
// 不冒充已接通；接真实服务只需注入同接口适配器（见 createHttpAdapter 契约）或
// 配置环境变量 QF_THEME_AI_ENDPOINT + QF_THEME_AI_API_KEY（server.js 装配）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CORE_MARK_SHA256 } = require('./theme-core');

const MAX_BYTES = 2 * 1024 * 1024; // 生成参考图上限 2MB
const MAX_PROMPT = 500;
const ICON_STYLES = Object.freeze(['line', 'soft', 'gold', 'neon', 'pastel', 'mono']);
// 功能图标清单（与 home-page.js IC 键对齐；隐喻不变、只换风格令牌）
const FUNCTION_ICONS = Object.freeze(['home', 'file', 'dev', 'friends', 'chat', 'forum', 'shield', 'gear', 'support', 'medal', 'lock']);
const STYLE_TOKENS = Object.freeze({
  line:   { strokeWidth: 1.9, fill: 'none',        cornerRadius: 10, colorRole: 'text' },
  soft:   { strokeWidth: 1.6, fill: 'surface',     cornerRadius: 14, colorRole: 'text' },
  gold:   { strokeWidth: 1.9, fill: 'none',        cornerRadius: 10, colorRole: 'accent' },
  neon:   { strokeWidth: 2.2, fill: 'none',        cornerRadius: 8,  colorRole: 'accent', glow: true },
  pastel: { strokeWidth: 1.6, fill: 'accent-soft', cornerRadius: 16, colorRole: 'text' },
  mono:   { strokeWidth: 2.4, fill: 'text',        cornerRadius: 6,  colorRole: 'bg' },
});
function functionIconMap(iconStyle) {
  const style = ICON_STYLES.includes(iconStyle) ? iconStyle : 'line';
  const tok = STYLE_TOKENS[style];
  const out = {};
  for (const name of FUNCTION_ICONS) out[name] = { icon: name, style, ...tok };
  return out;
}

// 上传校验：dataUrl 类型（PNG/JPEG/WebP）+ 大小 + 魔数 + PNG 尺寸上限。
function validateUpload(dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return { ok: false, code: 'VALIDATION', msg: '只接受 PNG/JPEG/WebP 图片。' };
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) return { ok: false, code: 'VALIDATION', msg: '图片为空。' };
  if (buf.length > MAX_BYTES) return { ok: false, code: 'TOO_LARGE', msg: '图片须在 2MB 内。' };
  const kind = m[1];
  const sigOk = kind === 'png'
    ? buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : kind === 'jpeg'
      ? (buf[0] === 0xff && buf[1] === 0xd8)
      : (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP');
  if (!sigOk) return { ok: false, code: 'VALIDATION', msg: '图片内容与格式不符。' };
  if (kind === 'png' && buf.length >= 24) {
    const w = buf.readUInt32BE(16); const h = buf.readUInt32BE(20);
    if (!w || !h || w > 4096 || h > 4096) return { ok: false, code: 'VALIDATION', msg: '图片尺寸须在 4096px 内。' };
  }
  return { ok: true, kind, mime: 'image/' + kind, bytes: buf };
}

const HEX = /^#[0-9a-fA-F]{6}$/;
// 生成结果校验：配色/图标风格合法，且核心商标环点未被改动（红线）。
function validateResult(r) {
  if (!r || typeof r !== 'object') return { ok: false, code: 'AI_BAD_RESULT', msg: 'AI 返回为空。' };
  if (r.coreMarkModified === true || (r.coreMarkHash && r.coreMarkHash !== CORE_MARK_SHA256)) {
    return { ok: false, code: 'CORE_MARK_VIOLATION', msg: '生成结果试图改动核心商标环点，已拒绝。' };
  }
  const c = r.colors || {};
  for (const k of ['bg', 'surface', 'text', 'accent']) {
    if (!HEX.test(String(c[k] || ''))) return { ok: false, code: 'AI_BAD_RESULT', msg: 'AI 配色不合法：' + k };
  }
  if (!ICON_STYLES.includes(r.iconStyle)) return { ok: false, code: 'AI_BAD_RESULT', msg: 'AI 图标风格不合法。' };
  return {
    ok: true,
    theme: {
      name: String(r.name || 'AI 自定义').replace(/[\u0000-\u001f<>]/g, '').slice(0, 24) || 'AI 自定义',
      mode: r.mode === 'light' ? 'light' : 'dark',
      iconStyle: r.iconStyle,
      colors: { bg: c.bg, surface: c.surface, text: c.text, accent: c.accent },
      coreMarkHash: CORE_MARK_SHA256,
    },
  };
}

// 无密钥默认适配器：接口就绪、未接通，如实标注。
function createUnavailableAdapter() {
  return {
    name: 'unconfigured', configured: false,
    async generate() { const e = new Error('AI 生成通道未配置（缺真实服务/密钥）。'); e.code = 'AI_NOT_CONFIGURED'; throw e; },
  };
}
// 夹具适配器：由图片+提示词哈希确定性派生配色，跑通全链（非真实 AI）。
function createMockAdapter() {
  return {
    name: 'mock-fixture', configured: true, fixture: true,
    async generate({ image, prompt }) {
      const h = crypto.createHash('sha256').update(image.bytes).update(String(prompt || '')).digest();
      const hex = (i) => '#' + [h[i], h[i + 1], h[i + 2]].map((b) => b.toString(16).padStart(2, '0')).join('');
      const styles = ['gold', 'neon', 'pastel', 'soft', 'line', 'mono'];
      return {
        name: 'AI 自定义', mode: h[9] % 2 ? 'dark' : 'light',
        iconStyle: styles[h[10] % styles.length],
        colors: { bg: hex(0), surface: hex(3), text: hex(12), accent: hex(6) },
        coreMarkHash: CORE_MARK_SHA256, coreMarkModified: false,
      };
    },
  };
}
// 真实通道适配接口契约：POST endpoint，Bearer 密钥，JSON 入参
// {prompt, image:{mime,base64}, coreMark:{sha256, rule:'unchanged'}}，
// 期望返回 {name,mode,iconStyle,colors:{bg,surface,text,accent},coreMarkHash}。
function createHttpAdapter({ endpoint, apiKey, fetchImpl, timeoutMs = 60000 }) {
  const doFetch = fetchImpl || globalThis.fetch;
  return {
    name: 'http', configured: !!(endpoint && apiKey),
    async generate({ image, prompt }) {
      if (!endpoint || !apiKey) { const e = new Error('AI 生成通道未配置。'); e.code = 'AI_NOT_CONFIGURED'; throw e; }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await doFetch(endpoint, {
          method: 'POST', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
          body: JSON.stringify({
            prompt: String(prompt || ''),
            image: { mime: image.mime, base64: image.bytes.toString('base64') },
            coreMark: { sha256: CORE_MARK_SHA256, rule: 'unchanged' },
          }),
        });
        if (!res.ok) { const e = new Error('AI 通道返回 ' + res.status); e.code = 'AI_UPSTREAM'; throw e; }
        return await res.json();
      } finally { clearTimeout(timer); }
    },
  };
}

function createThemeAiCore({ dataDir, themeCore, adapter, moderator, now, proFor }) {
  const file = path.join(dataDir, 'theme-ai-jobs.json');
  const ai = adapter || createUnavailableAdapter();
  const clock = now || Date.now;
  const waiters = new Map();
  function load() {
    // 批 4 G6：坏仓严格读回 null（旧版回空仓会覆盖他人任务与 _image 残留）；
    // 仅真缺失才初始化空仓，与 theme-core fail-closed 一致。
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) { return e.code === 'ENOENT' ? { jobs: {} } : null; }
    try {
      const state = JSON.parse(raw);
      return state && typeof state.jobs === 'object' && state.jobs !== null &&
        !Array.isArray(state.jobs) ? state : null;
    } catch (_) { return null; }
  }
  const fencedUser = (user) => !!(themeCore && typeof themeCore.isFenced === 'function' && themeCore.isFenced(user));
  function save(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  }
  function prune(state, user) {
    const mine = Object.values(state.jobs).filter((j) => j.user === user && (j.state === 'succeeded' || j.state === 'failed'))
      .sort((a, b) => a.createdAt - b.createdAt);
    while (mine.length > 20) { delete state.jobs[mine.shift().id]; }
  }
  function pub(j) {
    if (!j) return null;
    // The uploaded source image is private worker input, never a public job field.
    const { user, _image, ...rest } = j;
    return { ...rest, functionIcons: j.theme ? functionIconMap(j.theme.iconStyle) : undefined };
  }
  function requireCurrentPro(user) {
    // Synchronous so nothing can yield between this read and the local write.
    let allowed;
    try { allowed = proFor(user); } catch (_) { allowed = null; }
    if (allowed !== true) {
      const expired = allowed === false;
      const e = new Error(expired ? 'Pro 权益已失效，未应用新主题。' : '暂时无法核对 Pro 权益，未应用新主题。');
      e.code = expired ? 'PRO_REQUIRED' : 'ENTITLEMENT_UNAVAILABLE';
      throw e;
    }
    return true;
  }
  async function run(jobId) {
    const state = load(); if (!state) return;
    const job = state.jobs[jobId];
    if (!job || job.state !== 'queued') return;
    if (fencedUser(job.user)) return; // 注销围栏：放弃写回，不复活已删任务/记录
    job.state = 'running'; job.startedAt = clock(); save(state);
    try {
      requireCurrentPro(job.user);
      if (moderator) {
        const verdict = await moderator({ user: job.user, image: job._image, prompt: job.prompt });
        if (verdict && verdict.ok === false) { const e = new Error(verdict.msg || '图片审核未通过。'); e.code = 'MODERATION_REJECTED'; throw e; }
        requireCurrentPro(job.user);
      }
      const raw = await ai.generate({
        username: job.user, prompt: job.prompt,
        image: { mime: job._image.mime, bytes: Buffer.from(job._image.base64, 'base64') },
        coreMark: { sha256: CORE_MARK_SHA256, rule: 'unchanged' },
      });
      const v = validateResult(raw);
      if (!v.ok) { const e = new Error(v.msg); e.code = v.code; throw e; }
      if (fencedUser(job.user)) return; // await 后复核围栏
      const applied = themeCore.applyAiTheme(job.user, v.theme, requireCurrentPro(job.user));
      if (applied.status !== 200) { const e = new Error(applied.json.msg); e.code = applied.json.code; throw e; }
      const s2 = load(); const j2 = s2 && s2.jobs[jobId];
      if (!j2 || fencedUser(job.user)) return;
      j2.state = 'succeeded'; j2.theme = applied.json.theme; j2.finishedAt = clock(); delete j2._image;
      prune(s2, job.user); save(s2);
    } catch (e) {
      const s2 = load(); const j2 = s2 && s2.jobs[jobId];
      if (j2) {
        j2.state = 'failed'; j2.error = { code: e.code || 'AI_FAILED', msg: String(e.message || e) };
        j2.finishedAt = clock(); delete j2._image; prune(s2, job.user); save(s2);
      }
    } finally {
      const w = waiters.get(jobId);
      if (w) { waiters.delete(jobId); const cur = load(); w(pub(cur && cur.jobs[jobId])); }
    }
  }
  function submit(username, { dataUrl, prompt } = {}, proActive) {
    if (fencedUser(username)) return { status: 403, json: { ok: false, code: 'ACCOUNT_FENCED', msg: '账号已进入注销处置，不可再提交生成任务。' } };
    if (proActive !== true) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: 'AI 生成主题为 Pro 专属。' } };
    const v = validateUpload(dataUrl);
    if (!v.ok) return { status: 400, json: { ok: false, code: v.code, msg: v.msg } };
    const cleanPrompt = String(prompt || '').replace(/[\u0000-\u001f]/g, ' ').trim();
    if (cleanPrompt.length > MAX_PROMPT) return { status: 400, json: { ok: false, code: 'VALIDATION', msg: '提示词须在 500 字内。' } };
    const user = String(username).toLowerCase();
    const state = load();
    if (!state) return { status: 503, json: { ok: false, code: 'THEME_JOBS_UNAVAILABLE', msg: '生成任务记录暂不可用，未提交。' } };
    const active = Object.values(state.jobs).find((j) => j.user === user && (j.state === 'queued' || j.state === 'running'));
    if (active) return { status: 409, json: { ok: false, code: 'JOB_ACTIVE', msg: '已有生成任务进行中。', job: pub(active) } };
    const job = {
      id: 'aijob_' + crypto.randomBytes(8).toString('hex'), user,
      state: 'queued', prompt: cleanPrompt, adapter: ai.name, createdAt: clock(),
      _image: { mime: v.mime, base64: v.bytes.toString('base64') },
    };
    state.jobs[job.id] = job; save(state);
    setImmediate(() => { run(job.id); });
    return { status: 202, json: { ok: true, job: pub(job) } };
  }
  function getJob(username, jobId) {
    const loaded = load(); const job = loaded && loaded.jobs[String(jobId || '')];
    if (!job || job.user !== String(username).toLowerCase()) {
      return { status: 404, json: { ok: false, code: 'NOT_FOUND', msg: '任务不存在。' } };
    }
    return { status: 200, json: { ok: true, job: pub(job) } };
  }
  function whenDone(jobId) {
    const loaded = load(); const job = loaded && loaded.jobs[jobId];
    if (!job || job.state === 'succeeded' || job.state === 'failed') return Promise.resolve(pub(job));
    return new Promise((resolve) => waiters.set(jobId, resolve));
  }
  function status(username, proActive) {
    const user = String(username).toLowerCase();
    const loaded = load(); const mine = Object.values(loaded ? loaded.jobs : {}).filter((j) => j.user === user).sort((a, b) => b.createdAt - a.createdAt);
    const view = themeCore.viewOf(user, proActive);
    return {
      adapter: { name: ai.name, configured: !!ai.configured, fixture: !!ai.fixture },
      aiReady: ai.configured === true && !ai.fixture,
      aiNote: ai.configured
        ? (ai.fixture ? '夹具通道（非真实 AI）' : 'AI 生成通道已配置')
        : 'AI 生成接口就绪，真实通道/密钥待接',
      proActive: !!proActive, selected: view.selected, theme: view.theme,
      hasAiTheme: view.hasAiTheme, latestJob: pub(mine[0] || null),
      functionIcons: functionIconMap(view.theme.iconStyle),
    };
  }
  return { submit, getJob, whenDone, status };
}
module.exports = {
  createThemeAiCore, createMockAdapter, createHttpAdapter, createUnavailableAdapter,
  validateUpload, validateResult, functionIconMap, ICON_STYLES, FUNCTION_ICONS, MAX_BYTES,
};
