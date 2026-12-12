'use strict';
// 主题功能核心（2026-12-13 补做，深查 P0-2）。
// 目录：普通多款基于黑白核心（核心环点不变，只换底板/配色/功能图标风格）；
// Pro 专属黑金两款；Pro 自定义（上传图标真链路）；
// Pro AI 生成（2026-12-13 接通：GLM 通道生成配色方案，图标随生成风格换装）。
// 保存：DATA_DIR/theme.json 按账号存选择，自定义图标存 theme-custom/。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const THEMES = Object.freeze([
  { id: 'classic', name: '经典黑白', tier: 'normal', mode: 'light', iconStyle: 'line', colors: { bg: '#ffffff', surface: '#f7f7f8', text: '#111113', accent: '#111113' }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'mono-dark', name: '纯黑', tier: 'normal', mode: 'dark', iconStyle: 'line', colors: { bg: '#08090a', surface: '#111113', text: '#f5f5f7', accent: '#f5f5f7' }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'paper', name: '纸白', tier: 'normal', mode: 'light', iconStyle: 'soft', colors: { bg: '#faf9f6', surface: '#ffffff', text: '#1c1c1e', accent: '#3a3a3c' }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'graphite', name: '石墨灰', tier: 'normal', mode: 'dark', iconStyle: 'soft', colors: { bg: '#1c1c1e', surface: '#2c2c2e', text: '#f2f2f7', accent: '#d1d1d6' }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'pro-black-gold', name: 'Pro 黑金', tier: 'pro', mode: 'dark', iconStyle: 'gold', colors: { bg: '#0a0a0a', surface: '#161310', text: '#f5ead2', accent: '#c9a45c' }, brandIcon: 'assets/theme/icon-pro-1024.png' },
  { id: 'pro-gold-night', name: 'Pro 金夜', tier: 'pro', mode: 'dark', iconStyle: 'gold', colors: { bg: '#12100c', surface: '#1e1a13', text: '#fff6e0', accent: '#e3c078' }, brandIcon: 'assets/theme/icon-pro-1024.png' },
  { id: 'custom', name: 'Pro 自定义', tier: 'pro', mode: 'dark', iconStyle: 'gold', colors: { bg: '#0a0a0a', surface: '#161310', text: '#f5ead2', accent: '#c9a45c' }, brandIcon: '/theme/api/custom/icon', custom: true },
]);
const byId = (id) => THEMES.find((t) => t.id === id) || null;
const MAX_AI_THEMES = 8; // 每账号 AI 主题上限，超限 FIFO 淘汰最旧
const AI_STYLES = ['line', 'soft', 'gold', 'neon'];
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

// WCAG 相对亮度（sRGB 线性化），用于 AI 配色对比度兜底校验。
function lum(hex) {
  const c = hex.slice(1).match(/../g).map((h) => parseInt(h, 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const la = lum(a); const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function createThemeCore({ dataDir }) {
  const file = path.join(dataDir, 'theme.json');
  const customDir = path.join(dataDir, 'theme-custom');
  function load() { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { users: {} }; } }
  function save(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  }
  function list(proActive) {
    return THEMES.map((t) => ({ ...t, locked: t.tier === 'pro' && !proActive }));
  }
  // 解析某账号的主题记录：内置 id 走目录，ai-* 走账号私有 aiThemes。
  function themeOf(username, themeId) {
    const u = String(username).toLowerCase();
    if (String(themeId || '').startsWith('ai-')) {
      const rec = load().users[u];
      const t = rec && rec.aiThemes ? rec.aiThemes[themeId] : null;
      if (!t) return null;
      return { id: themeId, tier: 'pro-ai', brandIcon: '/theme/api/icon.svg?theme=' + encodeURIComponent(themeId), ...t };
    }
    return byId(themeId);
  }
  function isProTier(t) { return !!t && (t.tier === 'pro' || t.tier === 'pro-ai'); }
  function aiThemesOf(username, proActive) {
    const rec = load().users[String(username).toLowerCase()] || {};
    return Object.keys(rec.aiThemes || {})
      .map((id) => { const t = rec.aiThemes[id]; return { id, tier: 'pro-ai', locked: !proActive, brandIcon: '/theme/api/icon.svg?theme=' + encodeURIComponent(id), ...t }; })
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }
  function viewOf(username, proActive) {
    const rec = load().users[String(username).toLowerCase()] || {};
    let selected = themeOf(username, rec.themeId) ? rec.themeId : 'classic';
    // Pro 过期降级：选了 Pro 主题但权益失效 -> 回经典（与图标降级同口径）
    if (isProTier(themeOf(username, selected)) && !proActive) selected = 'classic';
    return { selected, theme: themeOf(username, selected), hasCustomIcon: !!rec.customIcon, aiGenerated: !!rec.aiGenerated, aiNote: rec.aiGenerated ? null : 'Pro 会员可用 AI 生成专属主题。' };
  }
  function select(username, themeId, proActive) {
    const t = themeOf(username, String(themeId || ''));
    if (!t) return { status: 400, json: { ok: false, code: 'THEME_NOT_FOUND', msg: '主题不存在。' } };
    if (isProTier(t) && !proActive) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: '该主题为 Pro 专属。' } };
    const state = load();
    const u = String(username).toLowerCase();
    state.users[u] = { ...(state.users[u] || {}), themeId: t.id, updatedAt: Date.now() };
    save(state);
    return { status: 200, json: { ok: true, ...viewOf(u, proActive) } };
  }
  // Pro 自定义上传：dataUrl PNG/JPEG <=512KB，存文件并切到 custom。
  function uploadCustom(username, dataUrl, proActive) {
    if (!proActive) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: '自定义主题为 Pro 专属。' } };
    const m = String(dataUrl || '').match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return { status: 400, json: { ok: false, code: 'VALIDATION', msg: '只接受 PNG/JPEG 图片。' } };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 512 * 1024) return { status: 400, json: { ok: false, code: 'TOO_LARGE', msg: '图片须在 512KB 内。' } };
    const sigOk = m[1] === 'png' ? buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : (buf[0] === 0xff && buf[1] === 0xd8);
    if (!sigOk) return { status: 400, json: { ok: false, code: 'VALIDATION', msg: '图片内容与格式不符。' } };
    const u = String(username).toLowerCase();
    fs.mkdirSync(customDir, { recursive: true });
    const ext = m[1] === 'png' ? 'png' : 'jpg';
    fs.writeFileSync(path.join(customDir, u + '.' + ext), buf);
    const state = load();
    state.users[u] = { ...(state.users[u] || {}), themeId: 'custom', customIcon: ext, updatedAt: Date.now() };
    save(state);
    return { status: 200, json: { ok: true, ...viewOf(u, proActive) } };
  }
  // AI 生成主题（2026-12-13 接通）：deps.ai 为 ai-channel 实例（ask(messages)）。
  // 通道返回 JSON 配色方案；解析失败/通道不可用一律如实报错，绝不编造主题。
  async function generate(username, prompt, proActive, deps) {
    if (!proActive) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: 'AI 生成主题为 Pro 专属。' } };
    const p = String(prompt || '').trim();
    if (p.length < 2 || p.length > 120) return { status: 400, json: { ok: false, code: 'VALIDATION', msg: '请用 2-120 字描述你想要的配色风格。' } };
    const ai = deps && deps.ai && typeof deps.ai.ask === 'function' ? deps.ai : null;
    if (!ai) return { status: 502, json: { ok: false, code: 'AI_UNAVAILABLE', msg: 'AI 生成通道未配置，请稍后再试。' } };
    const r = await ai.ask([
      { role: 'system', content: '你是远程控制软件的界面主题设计师。只输出一个 JSON 对象，不要任何其他文字、不要 markdown 代码块。字段：name（主题名，2-10 个汉字/字母/数字）、mode（"light" 或 "dark"）、iconStyle（"line"、"soft"、"gold"、"neon" 之一）、colors（对象含 bg/surface/text/accent，均为 #RRGGBB 十六进制色值）。深色模式用深底浅字，浅色模式用浅底深字，accent 是与底色协调的强调色。' },
      { role: 'user', content: '请生成主题配色：' + p }
    ]);
    if (!r || r.ok !== true || !r.text) return { status: 502, json: { ok: false, code: 'AI_UNAVAILABLE', msg: 'AI 生成通道暂不可用，请稍后再试。' } };
    let parsed = null;
    const m = String(r.text).match(/\{[\s\S]*\}/);
    if (m) { try { parsed = JSON.parse(m[0]); } catch (e) { parsed = null; } }
    if (!parsed || typeof parsed !== 'object') return { status: 502, json: { ok: false, code: 'AI_BAD_RESULT', msg: 'AI 返回内容无法解析为主题，请换一种描述再试。' } };
    const colors = parsed.colors && typeof parsed.colors === 'object' ? parsed.colors : null;
    if (!colors || !['bg', 'surface', 'text', 'accent'].every((k) => HEX_RE.test(String(colors[k] || '')))) {
      return { status: 502, json: { ok: false, code: 'AI_BAD_RESULT', msg: 'AI 返回的配色不完整，请换一种描述再试。' } };
    }
    const mode = parsed.mode === 'light' ? 'light' : (parsed.mode === 'dark' ? 'dark' : null);
    const iconStyle = AI_STYLES.includes(parsed.iconStyle) ? parsed.iconStyle : null;
    if (!mode || !iconStyle) return { status: 502, json: { ok: false, code: 'AI_BAD_RESULT', msg: 'AI 返回的风格字段不合规，请换一种描述再试。' } };
    const clean = { bg: colors.bg, surface: colors.surface, text: colors.text, accent: colors.accent };
    // 对比度兜底：文字与底色对比不足时，按模式回落到安全文字色（不整案推翻）。
    if (contrast(clean.bg, clean.text) < 2.5) clean.text = mode === 'dark' ? '#f5f5f7' : '#111113';
    let name = String(parsed.name || '').replace(/[<>"'\\]/g, '').trim().slice(0, 12);
    if (!name) name = mode === 'dark' ? 'AI 暗色' : 'AI 亮色';
    const u = String(username).toLowerCase();
    const id = 'ai-' + crypto.randomBytes(4).toString('hex');
    const state = load();
    const rec = { ...(state.users[u] || {}), themeId: id, aiGenerated: true, updatedAt: Date.now() };
    rec.aiThemes = { ...(rec.aiThemes || {}) };
    rec.aiThemes[id] = { name, mode, iconStyle, colors: clean, createdAt: Date.now() };
    const ids = Object.keys(rec.aiThemes);
    if (ids.length > MAX_AI_THEMES) {
      const drop = ids.filter((k) => k !== id).sort((a, b) => rec.aiThemes[a].createdAt - rec.aiThemes[b].createdAt).slice(0, ids.length - MAX_AI_THEMES);
      drop.forEach((k) => { delete rec.aiThemes[k]; });
      if (drop.includes(rec.themeId)) rec.themeId = id;
    }
    state.users[u] = rec;
    save(state);
    return { status: 200, json: { ok: true, ...viewOf(u, proActive) } };
  }
  // AI 主题品牌图标：按配色+图标风格生成的矢量 SVG（128x128），
  // 功能图标随生成风格换装（line 细描边 / soft 圆角块 / gold 金描边 / neon 发光）。
  function aiIconSvg(t) {
    const c = t.colors;
    const gid = 'g' + crypto.randomBytes(4).toString('hex');
    let glyph;
    if (t.iconStyle === 'soft') {
      glyph = `<rect x="40" y="40" width="48" height="48" rx="14" fill="${c.accent}"/><circle cx="64" cy="64" r="9" fill="${c.surface}"/>`;
    } else if (t.iconStyle === 'gold') {
      glyph = `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c.accent}"/><stop offset="1" stop-color="${c.text}"/></linearGradient></defs><circle cx="64" cy="64" r="30" fill="none" stroke="url(#${gid})" stroke-width="7"/><circle cx="64" cy="64" r="9" fill="url(#${gid})"/>`;
    } else if (t.iconStyle === 'neon') {
      glyph = `<defs><filter id="${gid}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs><circle cx="64" cy="64" r="28" fill="none" stroke="${c.accent}" stroke-width="6" filter="url(#${gid})"/><circle cx="64" cy="64" r="10" fill="${c.accent}"/>`;
    } else {
      glyph = `<circle cx="64" cy="64" r="30" fill="none" stroke="${c.accent}" stroke-width="6"/><circle cx="64" cy="64" r="9" fill="${c.accent}"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect x="4" y="4" width="120" height="120" rx="28" fill="${c.bg}" stroke="${c.surface}" stroke-width="4"/>${glyph}</svg>`;
  }
  function aiIconSvgFor(username, themeId) {
    const t = themeOf(username, String(themeId || ''));
    if (!t || t.tier !== 'pro-ai') return null;
    return aiIconSvg(t);
  }
  function readCustomIcon(username) {
    const rec = load().users[String(username).toLowerCase()];
    if (!rec || !rec.customIcon) return null;
    try {
      const bytes = fs.readFileSync(path.join(customDir, String(username).toLowerCase() + '.' + rec.customIcon));
      return { bytes, mime: rec.customIcon === 'png' ? 'image/png' : 'image/jpeg' };
    } catch (e) { return null; }
  }
  return { THEMES, list, viewOf, select, uploadCustom, generate, aiThemesOf, aiIconSvg, aiIconSvgFor, readCustomIcon };
}
module.exports = { createThemeCore, THEMES, MAX_AI_THEMES };
