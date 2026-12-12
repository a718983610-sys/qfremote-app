'use strict';
// 主题功能核心（2026-12-13 补做，深查 P0-2）。
// 目录：普通多款基于黑白核心（核心环点不变，只换底板/配色/功能图标风格）；
// Pro 专属黑金两款；Pro 自定义（上传图标真链路，AI 生成未接通如实标注）。
// 保存：DATA_DIR/theme.json 按账号存选择，自定义图标存 theme-custom/。
const fs = require('fs');
const path = require('path');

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
  function viewOf(username, proActive) {
    const rec = load().users[String(username).toLowerCase()] || {};
    let selected = byId(rec.themeId) ? rec.themeId : 'classic';
    // Pro 过期降级：选了 Pro 主题但权益失效 -> 回经典（与图标降级同口径）
    if (byId(selected).tier === 'pro' && !proActive) selected = 'classic';
    return { selected, theme: byId(selected), hasCustomIcon: !!rec.customIcon, aiGenerated: false, aiNote: 'AI 生成主题未接通；自定义为上传图标真链路' };
  }
  function select(username, themeId, proActive) {
    const t = byId(String(themeId || ''));
    if (!t) return { status: 400, json: { ok: false, code: 'THEME_NOT_FOUND', msg: '主题不存在。' } };
    if (t.tier === 'pro' && !proActive) return { status: 403, json: { ok: false, code: 'PRO_REQUIRED', msg: '该主题为 Pro 专属。' } };
    const state = load();
    const u = String(username).toLowerCase();
    state.users[u] = { ...(state.users[u] || {}), themeId: t.id, updatedAt: Date.now() };
    save(state);
    return { status: 200, json: { ok: true, ...viewOf(u, proActive) } };
  }
  // Pro 自定义上传：dataUrl PNG/JPEG <=512KB，存文件并切到 custom。AI 生成未接。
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
  function readCustomIcon(username) {
    const rec = load().users[String(username).toLowerCase()];
    if (!rec || !rec.customIcon) return null;
    try {
      const bytes = fs.readFileSync(path.join(customDir, String(username).toLowerCase() + '.' + rec.customIcon));
      return { bytes, mime: rec.customIcon === 'png' ? 'image/png' : 'image/jpeg' };
    } catch (e) { return null; }
  }
  return { THEMES, list, viewOf, select, uploadCustom, readCustomIcon };
}
module.exports = { createThemeCore, THEMES };
