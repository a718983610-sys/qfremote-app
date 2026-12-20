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
    /* Icons inherit their control's ink. Never gold on gold, or gold on alerts. */
    html[data-icon-style="soft"]:is([data-theme="light"][data-qf-palette-mode="light"],[data-theme="dark"][data-qf-palette-mode="dark"])
      :is(.nav:not(.nav-danger),#bnav button) svg.ic{
      stroke-width:2.2;stroke-linecap:round;background:var(--qf-theme-surface);border-radius:var(--radius-1);padding:2px}
    html[data-pro-icon="pro"][data-icon-style="gold"][data-theme="dark"][data-qf-palette-mode="dark"]{
      --chrome-bg:var(--qf-theme-bg);--bnav-bg:var(--qf-theme-surface);
      --qf-selection-edge:var(--qf-theme-accent);--brand-ring:var(--qf-theme-accent);
      --dark-text-1:var(--qf-theme-text);--text-1:var(--qf-theme-text);
    }
    html[data-pro-icon="pro"][data-icon-style="gold"][data-theme="dark"][data-qf-palette-mode="dark"]
      :is(.nav:not(.nav-danger),#bnav button,.iconbtn):not(:disabled) svg.ic{
      color:var(--brand);stroke-width:1.8}
    /* Account colors never override an opposite device/manual brightness. */
    html[data-theme="light"][data-qf-palette-mode="light"],
    html[data-theme="dark"][data-qf-palette-mode="dark"]{
      --bg:var(--qf-theme-bg,var(--bg0));--tx:var(--qf-theme-text,var(--text-1));--navy:var(--tx);
      --card:var(--qf-theme-surface,var(--surface-1));
      --brand:var(--qf-theme-accent);--on-brand:var(--qf-theme-on-accent);
    }
    .qf-theme-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,120px),1fr));gap:var(--sp-3);margin-top:var(--sp-3)}
    .qf-theme-card{border:1px solid var(--border);border-radius:var(--r);padding:var(--sp-3);cursor:pointer;text-align:left;background:var(--card);color:inherit;min-width:0;overflow-wrap:anywhere}
    .qf-theme-card.on,.qf-theme-card:focus-visible{outline:2px solid var(--brand);outline-offset:1px}
    .qf-theme-card[disabled]{opacity:.5;cursor:not-allowed}
    .qf-theme-card[aria-disabled="true"],.qf-theme-file:has(input[aria-disabled="true"]){cursor:wait}
    .qf-theme-sw{display:flex;align-items:center;gap:var(--sp-1);height:32px;padding:var(--sp-1) var(--sp-2);border-radius:var(--radius-1);margin-bottom:var(--sp-2);border:1px solid var(--border-strong)}
    .qf-theme-sw::before,.qf-theme-sw::after{content:"";height:12px;border-radius:var(--r-pill)}
    .qf-theme-sw::before{background:var(--sw-surface);flex:1;box-shadow:inset 0 0 0 1px var(--border-strong)}
    .qf-theme-sw::after{background:var(--sw-accent);width:26%;min-width:10px}
    .qf-theme-card.on:focus-visible{outline-offset:4px}
    .qf-theme-card:not(:disabled,[aria-disabled="true"]):active{background:var(--state-pressed)}
    .qf-theme-upload{display:grid;gap:var(--sp-2);margin-top:var(--sp-4);justify-items:start}
    .qf-theme-file{display:inline-flex;align-items:center;position:relative;min-height:44px;padding:0 var(--sp-3);border:1px solid var(--border-strong);border-radius:var(--radius-1);cursor:pointer}
    .qf-theme-file:focus-within{outline:2px solid var(--brand);outline-offset:2px}
    .qf-theme-file input{position:absolute;opacity:0;inset:0;width:100%;height:100%;cursor:pointer}
    .qf-theme-upload small{color:var(--sub)}`;
  doc.head.appendChild(s);
}
// Accept only complete color palettes, never apply partial data from an
// offline list, nor an affirmative response missing the selected theme.
function validTheme(theme) {
  return theme && typeof theme.name === 'string' && typeof theme.id === 'string' &&
    /^[a-z0-9-]+$/.test(theme.id) && ['light','dark'].includes(theme.mode) &&
    ['normal','pro'].includes(theme.tier) &&
    ['surface','accent','bg'].every(k => /^#[0-9a-f]{6}$/i.test(theme.colors?.[k])) &&
    foreground(theme.colors) !== null;
}
function clearTheme(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute('data-qf-theme')) {
    root.removeAttribute('data-qf-theme');
    root.removeAttribute('data-icon-style');
    root.removeAttribute('data-qf-palette-mode');
    for (const color of ['bg','surface','accent','text','on-accent']) root.style.removeProperty('--qf-theme-' + color);
    doc.defaultView?.applyEffectiveTheme?.();
  }
  // Old releases wrote an unscoped account preference here; it is NOT
  // the device's qf-theme light/dark preference.
  try { doc.defaultView.localStorage.removeItem('qf-theme-id'); } catch (e) {}
}
function luminance(hex) {
  const channels = hex.slice(1).match(/../g).map(pair => parseInt(pair,16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}
function foreground({text, bg, surface}) {
  const levels = [luminance(bg),luminance(surface)];
  const options = [text,'#ffffff','#000000'].filter(x => /^#[0-9a-f]{6}$/i.test(x ?? ''));
  return options.find(x => {
    const ink = luminance(x);
    return levels.every(y => (Math.max(ink,y) + .05) / (Math.min(ink,y) + .05) >= 4.5);
  }) ?? null;
}
function onAccent(hex) {
  return luminance(hex) >= Math.sqrt(1.05 * .05) - .05 ? '#000000' : '#ffffff';
}
function gray(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex ?? '')) return undefined;
  const level = luminance(hex);
  const srgb = level <= .0031308 ? 12.92 * level : 1.055 * level ** (1 / 2.4) - .055;
  const byte = Math.round(srgb * 255).toString(16).padStart(2,'0');
  return '#' + byte.repeat(3);
}
// Treat returned palettes as preferences, not permission to reintroduce colored chrome.
// Preserve their luminance and contrast; only the verified Pro dark theme uses gold.
function presentationColors(theme) {
  const colors = Object.fromEntries(['bg','surface','text','accent'].map(k => [k, gray(theme.colors[k])]));
  if (theme.tier === 'pro' && theme.mode === 'dark') {
    colors.accent = theme.id === 'pro-gold-night' ? '#e3c078' : '#c9a45c';
  }
  return colors;
}
export function applyTheme(doc, theme) {
  if (!validTheme(theme)) return null;
  ensureStyle(doc);
  const root = doc.documentElement;
  // Manual host mode keeps priority over the account palette.
  const win = doc.defaultView;
  root.setAttribute('data-qf-theme', theme.id);
  root.setAttribute('data-icon-style', ['soft','gold'].includes(theme.iconStyle) ? theme.iconStyle : 'line');
  const usesPalette = !['classic','mono-dark'].includes(theme.id);
  if (usesPalette) root.setAttribute('data-qf-palette-mode', theme.mode);
  else root.removeAttribute('data-qf-palette-mode');
  const colors = presentationColors(theme);
  for (const color of ['bg','surface','accent']) root.style.setProperty('--qf-theme-' + color, colors[color]);
  root.style.setProperty('--qf-theme-text', foreground(colors));
  root.style.setProperty('--qf-theme-on-accent', onAccent(colors.accent));
  if (typeof win?.useAccountThemeMode === 'function') win.useAccountThemeMode(theme.mode);
  else root.setAttribute('data-theme', theme.mode);
  // The entitlement entry owns the official full vs core icon selection.
  // Only an explicitly selected custom theme has an account-local override.
  if (theme.id === 'custom' && theme.brandIcon?.startsWith('/theme/api/custom/icon')) {
    doc.querySelectorAll('[data-theme-icon]').forEach(el => el.setAttribute('src', theme.brandIcon));
    doc.querySelector('link[rel="icon"]')?.setAttribute('href', theme.brandIcon);
  }
  return theme;
}
async function api(path, opts) {
  let r;
  try {
    r = await fetch(path, { credentials:'same-origin', cache:'no-store', headers:{ 'Content-Type':'application/json' }, ...opts });
  } catch (_) {
    throw new Error('主题服务暂不可用，请稍后重试。');
  }
  const j = await r.json().catch(() => null);
  if (!r.ok || j?.ok !== true || j.storageUnavailable || !validTheme(j.theme) || j.selected !== j.theme.id) {
    throw new Error(j?.msg || '主题暂不可用，请稍后重试。');
  }
  return j;
}
export async function loadAndApply(doc = document, current = () => true, pro = false) {
  const controller = new AbortController();
  let timer, j;
  try {
    j = await Promise.race([
      api('/theme/api/list', { signal:controller.signal }),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('读取主题超时，请重新加载。'));
          controller.abort();
        }, 12000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (!current()) return null;
  if (!Array.isArray(j.themes) || !j.themes.length || !j.themes.every(validTheme)) throw new Error('主题列表暂不可用。');
  const proActive = pro && j.proActive === true;
  if (j.theme.tier === 'pro' && !proActive) throw new Error('正在核对主题权益，请稍后重试。');
  applyTheme(doc, j.theme);
  return { ...j, proActive };
}
function renderPicker(doc, data, current, retry, operation) {
  const view = doc.getElementById('view');
  if (!view?.querySelector('#pf-theme-toggle') || doc.getElementById('qfThemeCard') || !current()) return;
  const card = doc.createElement('section');
  card.id = 'qfThemeCard';
  card.className = 'card';
  card.innerHTML = '<h3>主题</h3><p>普通主题基于黑白核心；Pro 专属黑金。功能图标随主题换装。</p>' +
    '<div class="qf-theme-grid"></div>' +
    (data.proActive ? '<div class="qf-theme-upload"><span>Pro 自定义图标</span><label class="qf-theme-file">选择主题图片<input type="file" id="qfThemeUpload" accept="image/png,image/jpeg" aria-describedby="qfThemeUploadHint"></label><small id="qfThemeUploadHint">支持 512 KB 以内的 PNG 或 JPEG 图片。</small></div>' : '') +
    '<p id="qfThemeMsg" role="status"></p>';
  view.appendChild(card);
  const msg = card.querySelector('#qfThemeMsg');
  const grid = card.querySelector('.qf-theme-grid');
  if (data.loading) {
    card.dataset.phase = 'loading';
    msg.textContent = '正在读取主题…';
    return card;
  }
  if (data.error) {
    msg.textContent = data.error;
    const btn = doc.createElement('button');
    btn.type = 'button'; btn.className = 'btn'; btn.textContent = '重新加载主题';
    btn.onclick = () => { if (current()) retry(doc.activeElement === btn); };
    grid.appendChild(btn);
    return card;
  }
  const paint = () => {
    if (!card.isConnected || !current()) return;
    msg.textContent = operation.message;
    for (const c of card.querySelectorAll('button, input')) {
      if (operation.saving && !c.disabled) c.setAttribute('aria-disabled','true');
      else c.removeAttribute('aria-disabled');
    }
    for (const c of card.querySelectorAll('[data-theme-id]')) {
      const selected = c.dataset.themeId === data.selected;
      c.classList.toggle('on', selected);
      c.setAttribute('aria-pressed', String(selected));
    }
  };
  operation.paint = paint;
  function feedback(text) {
    operation.message = text;
    operation.paint?.();
  }
  async function save(id, body) {
    if (operation.saving || !current() || !card.isConnected) return;
    operation.saving = true;
    feedback('正在保存…');
    // A slow write is not a failed write. Do not issue another save or
    // claim that the old or new theme was stored while its receipt is pending.
    const slow = setTimeout(() => {
      if (current()) feedback('保存结果尚未确认，请稍候。');
    }, 12000);
    try {
      const j = await api(body ? '/theme/api/custom' : '/theme/api/select', { method:'POST', body:JSON.stringify(body || {themeId:id}) });
      if (!current()) return;
      if (j.selected !== id || (j.theme.tier === 'pro' && !data.proActive)) throw new Error('未确认当前选择，请重新加载主题。');
      if (body) j.theme.brandIcon = '/theme/api/custom/icon?v=' + Date.now();
      data.theme = j.theme; data.selected = id;
      applyTheme(doc, j.theme);
      feedback('已应用：' + j.theme.name);
    } catch (e) {
      if (current()) feedback(e.message || '主题未能保存。');
    } finally {
      clearTimeout(slow);
      operation.saving = false;
      operation.paint?.();
    }
  }
  for (const t of data.themes) {
    const btn = doc.createElement('button');
    btn.className = 'qf-theme-card' + (t.id === data.selected ? ' on' : '');
    btn.type = 'button';
    btn.dataset.themeId = t.id;
    btn.setAttribute('aria-pressed', String(t.id === data.selected));
    btn.disabled = !!t.locked || (t.tier === 'pro' && !data.proActive) || (t.id === 'custom' && !data.hasCustomIcon);
    btn.innerHTML = '<div class="qf-theme-sw"></div><b></b><br><small></small>';
    const preview = btn.firstElementChild;
    preview.setAttribute('aria-hidden','true');
    const colors = presentationColors(t);
    preview.style.background = colors.bg;
    preview.style.setProperty('--sw-surface', colors.surface);
    preview.style.setProperty('--sw-accent', colors.accent);
    btn.querySelector('b').textContent = t.name;
    btn.querySelector('small').textContent = (t.tier === 'pro' ? 'Pro' : '普通') +
      (btn.disabled ? (t.id === 'custom' && data.proActive ? ' · 请先上传图标' : ' · 未开通') : '');
    btn.addEventListener('click', () => save(t.id));
    grid.appendChild(btn);
  }
  const up = card.querySelector('#qfThemeUpload');
  if (up) {
    let fileTurn = 0;
    up.addEventListener('click', event => { if (operation.saving) event.preventDefault(); });
    up.addEventListener('change', () => {
      const turn = ++fileTurn;
      const f = up.files?.[0];
      if (!f || operation.saving || !current()) return;
      if (!['image/png','image/jpeg'].includes(f.type) || f.size > 512 * 1024) { feedback('请选择 512 KB 以内的 PNG 或 JPEG 图片。'); return; }
      const rd = new FileReader();
      rd.onload = () => { if (turn === fileTurn) save('custom', {dataUrl:rd.result}); };
      rd.onerror = () => {
        if (turn === fileTurn && current() && card.isConnected && !operation.saving) feedback('无法读取这张图片。');
      };
      rd.readAsDataURL(f);
    });
  }
  paint();
  return card;
}
export function initThemePicker(win = globalThis) {
  const doc = win.document;
  const snapshot = () => win.__qf?.themeContext?.() || null;
  const proNow = context => context?.entitlement?.proActive === true &&
    (context.entitlement.proUntil == null || Number(context.entitlement.proUntil) > Date.now());
  let data = null, generation, previousPro = false, seq = 0, present;
  function refresh(force = false, focusRetry = false) {
    const ctx = snapshot(), pro = proNow(ctx);
    if (!force && ctx && generation === ctx.generation && previousPro === pro && !data?.error) return;
    const turn = ++seq;
    generation = ctx?.generation;
    previousPro = pro;
    data = null;
    doc.getElementById('qfThemeCard')?.remove();
    clearTheme(doc);
    if (!ctx) return;
    const current = () => turn === seq && snapshot()?.generation === ctx.generation && proNow(snapshot()) === pro;
    const operation = { saving:false, message:'', paint:null };
    const finishRead = next => {
      if (!current()) return;
      const pending = doc.querySelector('#qfThemeCard[data-phase="loading"]');
      const restoreFocus = pending?.contains(doc.activeElement);
      pending?.remove();
      data = next;
      const card = present();
      if (restoreFocus) {
        const selected = card?.querySelector('button[aria-pressed="true"]:enabled');
        (selected || card?.querySelector('button:enabled'))?.focus();
      }
    };
    present = () => data && current() ? renderPicker(doc, data, current,
      focus => refresh(true, focus), operation) : null;
    data = { loading:true };
    const pendingStatus = present()?.querySelector('#qfThemeMsg');
    if (focusRetry && pendingStatus) {
      pendingStatus.tabIndex = -1;
      pendingStatus.focus();
    }
    loadAndApply(doc, current, pro).then(j => {
      if (j) finishRead(j);
    }).catch(e => finishRead({ error:e.message || '主题暂不可用。' }));
  }
  win.addEventListener('qf:theme-context', ev => {
    if (ev.detail) refresh();
    else { ++seq; data = null; generation = undefined; doc.getElementById('qfThemeCard')?.remove(); clearTheme(doc); }
  });
  win.addEventListener('qf:theme-expired', () => refresh());
  if (doc.body && typeof win.MutationObserver === 'function') {
    new win.MutationObserver(() => present?.()).observe(doc.body, { childList: true, subtree: true });
  }
  refresh();
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') initThemePicker(window);
