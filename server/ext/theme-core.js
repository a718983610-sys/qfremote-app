'use strict';
// 主题功能核心（2026-12-13 补做，深查 P0-2）。
// 目录：普通多款基于黑白核心（核心环点不变，只换底板/配色/功能图标风格）；
// Pro 专属黑金两款；Pro 自定义（上传图标真链路）；AI 生成主题（theme-ai-core 落 ai-custom，
// 核心商标环点不变、到期降级经典）。
// 保存：DATA_DIR/theme.json 按账号存选择，自定义图标存 theme-custom/。
const fs = require('fs');
const path = require('path');
const themePalettes = require('./theme-palettes.generated.json');

const THEMES = Object.freeze([
  { id: 'classic', name: '经典黑白', tier: 'normal', mode: 'light', iconStyle: 'line', colors: { ...themePalettes['classic'] }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'mono-dark', name: '纯黑', tier: 'normal', mode: 'dark', iconStyle: 'line', colors: { ...themePalettes['mono-dark'] }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'paper', name: '纸白', tier: 'normal', mode: 'light', iconStyle: 'soft', colors: { ...themePalettes['paper'] }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'graphite', name: '石墨灰', tier: 'normal', mode: 'dark', iconStyle: 'soft', colors: { ...themePalettes['graphite'] }, brandIcon: 'assets/theme/icon-standard-1024.png' },
  { id: 'pro-black-gold', name: 'Pro 黑金', tier: 'pro', mode: 'dark', iconStyle: 'gold', colors: { ...themePalettes['pro-black-gold'] }, brandIcon: 'assets/theme/icon-pro-1024.png' },
  { id: 'pro-gold-night', name: 'Pro 金夜', tier: 'pro', mode: 'dark', iconStyle: 'gold', colors: { ...themePalettes['pro-gold-night'] }, brandIcon: 'assets/theme/icon-pro-1024.png' },
  { id: 'custom', name: 'Pro 自定义', tier: 'pro', mode: 'dark', iconStyle: 'gold', colors: { ...themePalettes['custom'] }, brandIcon: '/theme/api/custom/icon', custom: true },
]);
const byId = (id) => THEMES.find((t) => t.id === id) || null;
// 商标母本 SHA-256（branding/icon-original-1254.png，圆角透明核心环点不得改）
const CORE_MARK_SHA256 = '627441453dc1a71813bd82b0917f3f3d1db2e43c24f8b2af49168c5f49893e85';
const AI_THEME_ID = 'ai-custom';
// 解析（含每账号 AI 生成主题）；ai-custom 不进静态目录 list，权益矩阵口径不变。
function resolveTheme(rec, id) {
  if (id === AI_THEME_ID && rec && rec.aiTheme) {
    return { ...rec.aiTheme, id: AI_THEME_ID, tier: 'pro', custom: true, aiGenerated: true };
  }
  return byId(id);
}

function createThemeCore({ dataDir }) {
  const file = path.join(dataDir, 'theme.json');
  const customDir = path.join(dataDir, 'theme-custom');
  // 批 4 G6 围栏：注销 theme-purge 先落墓碑，写路径核墓碑防复活。
  // 墓碑仓损坏 fail-closed（恒围栏）；无墓碑文件 = 未围栏。
  const tombFile = path.join(dataDir, 'theme-purge-tombstones.json');
  function isFenced(username) {
    let raw;
    try { raw = fs.readFileSync(tombFile, 'utf8'); }
    catch (e) { return e.code !== 'ENOENT'; }
    try {
      const t = JSON.parse(raw);
      if (!t || typeof t.subjects !== 'object' || !t.subjects || Array.isArray(t.subjects)) return true;
      return !!t.subjects[String(username).toLowerCase()];
    } catch (_) { return true; }
  }
  const fenced = () => ({ status: 403, json: { ok: false, code: 'ACCOUNT_FENCED', msg: '账号已进入注销处置，主题不可再写入。' } });
  // Only a genuinely absent first-use store can be initialized. Never turn a
  // damaged or unreadable shared store into a valid empty write snapshot.
  function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) { return e.code === 'ENOENT' ? { users: {} } : null; }
    try {
      const state = JSON.parse(raw);
      return state && typeof state.users === 'object' && state.users !== null &&
        !Array.isArray(state.users) ? state : null;
    } catch (_) { return null; }
  }
  const unavailable = () => ({ status: 503, json: { ok: false, code: 'THEME_STORE_UNAVAILABLE', msg: '主题记录暂不可用，未保存更改。' } });
  function save(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  }
  function list(proActive) {
    return THEMES.map((t) => ({ ...t, locked: t.tier === 'pro' && !proActive }));
  }
  function viewOf(username, proActive) {
    const state = load();
    const rec = state?.users[String(username).toLowerCase()] || {};
    let selected = resolveTheme(rec, rec.themeId) ? rec.themeId : 'classic';
    // Pro 过期降级：选了 Pro 主题（含 AI 生成）但权益失效 -> 回经典，生成主题保留、续费恢复原选择
    if (resolveTheme(rec, selected).tier === 'pro' && !proActive) selected = 'classic';
    return {
      selected, theme: resolveTheme(rec, selected), hasCustomIcon: !!rec.customIcon,
      ...(state === null ? { storageUnavailable: true } : {}),
      hasAiTheme: !!rec.aiTheme, aiGenerated: selected === AI_THEME_ID,
      aiNote: rec.aiTheme ? 'AI 生成主题已生成' : 'AI 生成主题接口就绪，真实通道待接；自定义为上传图标真链路',
    };
  }
  function select(username, themeId, proActive) {
    if (isFenced(username)) return fenced();
    const state = load();
    if (state === null) return unavailable();
    const rec = state.users[String(username).toLowerCase()] || {};
    const t = resolveTheme(rec, String(themeId || ''));
    if (!t) return { status: 400, json: { ok: false, code: 'THEME_NOT_FOUND', msg: '主题不存在。' } };
    if (t.tier === 'pro' && !proActive) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: '该主题为 Pro 专属。' } };
    const u = String(username).toLowerCase();
    state.users[u] = { ...(state.users[u] || {}), themeId: t.id, updatedAt: Date.now() };
    save(state);
    return { status: 200, json: { ok: true, ...viewOf(u, proActive) } };
  }
  // Pro 自定义上传：dataUrl PNG/JPEG <=512KB，存文件并切到 custom。AI 生成未接。
  function uploadCustom(username, dataUrl, proActive) {
    if (isFenced(username)) return fenced();
    if (!proActive) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: '自定义主题为 Pro 专属。' } };
    const m = String(dataUrl || '').match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return { status: 400, json: { ok: false, code: 'VALIDATION', msg: '只接受 PNG/JPEG 图片。' } };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 512 * 1024) return { status: 400, json: { ok: false, code: 'TOO_LARGE', msg: '图片须在 512KB 内。' } };
    const sigOk = m[1] === 'png' ? buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : (buf[0] === 0xff && buf[1] === 0xd8);
    if (!sigOk) return { status: 400, json: { ok: false, code: 'VALIDATION', msg: '图片内容与格式不符。' } };
    const u = String(username).toLowerCase();
    const state = load();
    if (state === null) return unavailable();
    fs.mkdirSync(customDir, { recursive: true });
    const ext = m[1] === 'png' ? 'png' : 'jpg';
    fs.writeFileSync(path.join(customDir, u + '.' + ext), buf);
    state.users[u] = { ...(state.users[u] || {}), themeId: 'custom', customIcon: ext, updatedAt: Date.now() };
    save(state);
    return { status: 200, json: { ok: true, ...viewOf(u, proActive) } };
  }
  function readCustomIcon(username) {
    const rec = load()?.users[String(username).toLowerCase()];
    if (!rec || !rec.customIcon) return null;
    try {
      const bytes = fs.readFileSync(path.join(customDir, String(username).toLowerCase() + '.' + rec.customIcon));
      return { bytes, mime: rec.customIcon === 'png' ? 'image/png' : 'image/jpeg' };
    } catch (e) { return null; }
  }
  // AI 生成结果落目录：只存配色/模式/功能图标风格，brandIcon 强制标准商标图标，
  // 核心环点哈希必须与母本一致，否则拒绝（红线，AI 不得改核心标）。
  function applyAiTheme(username, def, proActive) {
    if (isFenced(username)) return fenced();
    if (!proActive) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: 'AI 生成主题为 Pro 专属。' } };
    if (!def || def.coreMarkHash !== CORE_MARK_SHA256) {
      return { status: 400, json: { ok: false, code: 'CORE_MARK_VIOLATION', msg: '核心商标环点校验未通过。' } };
    }
    const u = String(username).toLowerCase();
    const state = load();
    if (state === null) return unavailable();
    state.users[u] = {
      ...(state.users[u] || {}), themeId: AI_THEME_ID, updatedAt: Date.now(),
      aiTheme: {
        name: String(def.name || 'AI 自定义').slice(0, 24),
        mode: def.mode === 'light' ? 'light' : 'dark',
        iconStyle: String(def.iconStyle || 'line'),
        colors: { ...def.colors },
        brandIcon: 'assets/theme/icon-standard-1024.png',
        coreMarkHash: CORE_MARK_SHA256, generatedAt: Date.now(),
      },
    };
    save(state);
    return { status: 200, json: { ok: true, ...viewOf(u, proActive) } };
  }
  return { THEMES, list, viewOf, select, uploadCustom, readCustomIcon, applyAiTheme, isFenced };
}
module.exports = { createThemeCore, THEMES, CORE_MARK_SHA256, AI_THEME_ID };
