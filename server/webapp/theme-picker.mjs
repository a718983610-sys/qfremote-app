// 主题选择 UI（2026-12-13 补做）：服务端 /theme/api/* 为正本。
// 应用：data-theme 深浅 + CSS 变量 + 功能图标风格（line/soft/gold 两套以上：
// 线性描边 / 柔和粗描边圆角底 / 黑金金色描边），设置齿轮等 svg.ic 全随换装。
// 入口：个人页（#view 内出现账号区）末尾注入主题卡；登录后拉取并应用已选主题。
const STYLE_ID = 'qf-theme-picker-style';
function ensureStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const s = doc.createElement('style');
  s.id = STYLE_ID;
  s.textContent = `
    html[data-icon-style="soft"] svg.ic{stroke-width:2.2;stroke-linecap:round}
    html[data-icon-style="soft"] .nav svg.ic,html[data-icon-style="soft"] #bnav svg.ic{background:var(--qf-theme-surface,#eee);border-radius:8px;padding:2px}
    html[data-icon-style="gold"] svg.ic{color:var(--qf-theme-accent,#c9a45c);stroke-width:1.8}
    html[data-icon-style="gold"] .nav.on svg.ic{filter:drop-shadow(0 0 3px rgba(201,164,92,.7))}
    .qf-theme-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px;margin-top:10px}
    .qf-theme-card{border:1px solid var(--border,#ddd);border-radius:12px;padding:12px;cursor:pointer;text-align:left;background:var(--qf-theme-surface,#fff);color:inherit}
    .qf-theme-card.on{outline:2px solid var(--qf-theme-accent,#111)}
    .qf-theme-card[disabled]{opacity:.5;cursor:not-allowed}
    .qf-theme-sw{height:28px;border-radius:8px;margin-bottom:8px;border:1px solid rgba(128,128,128,.35)}`;
  doc.head.appendChild(s);
}
export function applyTheme(doc, theme) {
  if (!theme) return null;
  ensureStyle(doc);
  const root = doc.documentElement;
  root.setAttribute('data-theme', theme.mode === 'dark' ? 'dark' : 'light');
  root.setAttribute('data-qf-theme', theme.id);
  root.setAttribute('data-icon-style', theme.iconStyle || 'line');
  if (theme.colors) {
    root.style.setProperty('--qf-theme-bg', theme.colors.bg);
    root.style.setProperty('--qf-theme-surface', theme.colors.surface);
    root.style.setProperty('--qf-theme-accent', theme.colors.accent);
  }
  if (theme.brandIcon) {
    doc.querySelectorAll('[data-theme-icon]').forEach((el) => el.setAttribute('src', theme.brandIcon));
    const link = doc.querySelector('link[rel="icon"]');
    if (link) link.setAttribute('href', theme.brandIcon);
  }
  try { localStorage.setItem('qf-theme-id', theme.id); } catch (e) {}
  return theme;
}
async function api(path, opts) {
  const r = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.msg || ('HTTP ' + r.status));
  return j;
}
export async function loadAndApply(doc = document) {
  const j = await api('/theme/api/list');
  applyTheme(doc, j.theme);
  return j;
}
function renderPicker(doc, data) {
  const view = doc.getElementById('view');
  if (!view || doc.getElementById('qfThemeCard')) return;
  if (!view.textContent.includes('账号')) return; // 只在个人/账号页注入
  const card = doc.createElement('section');
  card.id = 'qfThemeCard';
  card.className = 'card';
  card.innerHTML = '<h3>主题</h3><p>普通主题基于黑白核心；Pro 专属黑金与 AI 生成。功能图标随主题换装。</p>' +
    '<div class="qf-theme-grid">' + data.themes.map((t) =>
      `<button class="qf-theme-card${t.id === data.selected ? ' on' : ''}" data-theme-id="${t.id}" ${t.locked ? 'disabled title="Pro 专属"' : ''}>` +
      `<div class="qf-theme-sw" style="background:${t.colors.bg}"></div><b>${t.name}</b>${t.tier === 'pro-ai' ? ' ⚡' : ''}<br><small>${t.tier === 'pro' ? 'Pro' : t.tier === 'pro-ai' ? 'AI' : '普通'}${t.locked ? ' · 未开通' : ''}</small></button>`).join('') + '</div>' +
    (data.proActive ? '<div style="margin-top:12px"><label>Pro 自定义图标 <input type="file" id="qfThemeUpload" accept="image/png,image/jpeg"></label><br><small>上传后立即应用。</small></div>' +
      '<div style="margin-top:8px;display:flex;gap:6px"><input id="qfThemeAiPrompt" placeholder="描述配色风格，如：深海蓝静谧夜空" style="flex:1"><button id="qfThemeAiBtn">AI 生成</button></div>' : '') +
    '<p id="qfThemeMsg" role="status"></p>';
  view.appendChild(card);
  card.querySelectorAll('[data-theme-id]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      const j = await api('/theme/api/select', { method: 'POST', body: JSON.stringify({ themeId: btn.getAttribute('data-theme-id') }) });
      applyTheme(doc, { ...j.theme, brandIcon: (j.theme && j.theme.brandIcon && j.theme.brandIcon.startsWith('/')) ? j.theme.brandIcon + '?v=' + Date.now() : j.theme.brandIcon });
      card.querySelectorAll('.qf-theme-card').forEach((c) => c.classList.toggle('on', c === btn));
      doc.getElementById('qfThemeMsg').textContent = '已应用：' + j.theme.name;
    } catch (e) { doc.getElementById('qfThemeMsg').textContent = e.message; }
  }));
  const up = card.querySelector('#qfThemeUpload');
  if (up) up.addEventListener('change', () => {
    const f = up.files && up.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = async () => {
      try {
        const j = await api('/theme/api/custom', { method: 'POST', body: JSON.stringify({ dataUrl: rd.result }) });
        applyTheme(doc, { ...j.theme, brandIcon: '/theme/api/custom/icon?v=' + Date.now() });
        doc.getElementById('qfThemeMsg').textContent = '自定义图标已应用';
        loadAndApply(doc).then((nj) => renderPicker(doc, nj)).catch(() => {});
      } catch (e) { doc.getElementById('qfThemeMsg').textContent = e.message; }
    };
    rd.readAsDataURL(f);
  });
  const aiBtn = card.querySelector('#qfThemeAiBtn');
  const aiInput = card.querySelector('#qfThemeAiPrompt');
  if (aiBtn) aiBtn.addEventListener('click', async () => {
    const prompt = (aiInput.value || '').trim();
    const msg = doc.getElementById('qfThemeMsg');
    if (!prompt) { msg.textContent = '请先描述想要的配色风格。'; return; }
    aiBtn.disabled = true; msg.textContent = 'AI 正在生成主题…';
    try {
      const j = await api('/theme/api/generate', { method: 'POST', body: JSON.stringify({ prompt }) });
      applyTheme(doc, { ...j.theme, brandIcon: (j.theme.brandIcon || '') + '?v=' + Date.now() });
      msg.textContent = '已生成并应用：' + j.theme.name;
      loadAndApply(doc).then((nj) => renderPicker(doc, nj)).catch(() => {});
    } catch (e) { msg.textContent = e.message; }
    finally { aiBtn.disabled = false; }
  });
}
export function initThemePicker(win = globalThis) {
  const doc = win.document;
  let data = null;
  const refresh = () => loadAndApply(doc).then((j) => { data = j; renderPicker(doc, j); }).catch(() => {});
  refresh();
  win.addEventListener('qf:entitlement', refresh);
  if (doc.body && typeof win.MutationObserver === 'function') {
    new win.MutationObserver(() => { if (data) renderPicker(doc, data); })
      .observe(doc.body, { childList: true, subtree: true });
  }
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') initThemePicker(window);
