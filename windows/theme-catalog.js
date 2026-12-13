'use strict';
// Windows 主题入口接线（2026-12-13）：与服务端 /theme/api/list 同目录 id。
// Web 选择器负责写入；本机只在当前登录窗口缓存经 /theme/api/me 确认的展示值。
// 设备页沿用系统或手动深浅，仅在同模式下使用目录强调色。
const accents = require('./theme-accents.generated.json');
const THEME_CATALOG = Object.freeze([
  { id: 'classic', name: '经典黑白', tier: 'normal', mode: 'light', accent: accents['classic'] },
  { id: 'mono-dark', name: '纯黑', tier: 'normal', mode: 'dark', accent: accents['mono-dark'] },
  { id: 'paper', name: '纸白', tier: 'normal', mode: 'light', accent: accents['paper'] },
  { id: 'graphite', name: '石墨灰', tier: 'normal', mode: 'dark', accent: accents['graphite'] },
  { id: 'pro-black-gold', name: 'Pro 黑金', tier: 'pro', mode: 'dark', accent: accents['pro-black-gold'] },
  { id: 'pro-gold-night', name: 'Pro 金夜', tier: 'pro', mode: 'dark', accent: accents['pro-gold-night'] },
  { id: 'custom', name: 'Pro 自定义', tier: 'pro', mode: 'dark', accent: accents['custom'] },
]);
function iconFileForTheme(id) { return resolveTheme(id).tier === 'pro' ? 'icon-pro.png' : 'icon.png'; }
function resolveTheme(id) {
  return THEME_CATALOG.find((t) => t.id === id) || THEME_CATALOG[0];
}
module.exports = { THEME_CATALOG, resolveTheme, iconFileForTheme };
