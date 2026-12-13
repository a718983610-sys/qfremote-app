'use strict';
// Windows 主题入口接线（2026-12-13）：与服务端 /theme/api/list 同目录 id。
// 控制台网页版主题选择器为选择入口；本机 settings theme 存目录 id，
// devices 页按 mode/accent 应用。Pro 门控以服务端为准，本机不冒充权益。
const THEME_CATALOG = Object.freeze([
  { id: 'classic', name: '经典黑白', tier: 'normal', mode: 'light', accent: '#111113' },
  { id: 'mono-dark', name: '纯黑', tier: 'normal', mode: 'dark', accent: '#f5f5f7' },
  { id: 'paper', name: '纸白', tier: 'normal', mode: 'light', accent: '#3a3a3c' },
  { id: 'graphite', name: '石墨灰', tier: 'normal', mode: 'dark', accent: '#d1d1d6' },
  { id: 'pro-black-gold', name: 'Pro 黑金', tier: 'pro', mode: 'dark', accent: '#c9a45c' },
  { id: 'pro-gold-night', name: 'Pro 金夜', tier: 'pro', mode: 'dark', accent: '#e3c078' },
  { id: 'custom', name: 'Pro 自定义', tier: 'pro', mode: 'dark', accent: '#c9a45c' },
]);
function iconFileForTheme(id) { return resolveTheme(id).tier === 'pro' ? 'icon-pro.png' : 'icon.png'; }
function resolveTheme(id) {
  return THEME_CATALOG.find((t) => t.id === id) || THEME_CATALOG[0];
}
module.exports = { THEME_CATALOG, resolveTheme, iconFileForTheme };
