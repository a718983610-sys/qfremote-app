/* qf-ui.js — W-05 机械拆分（2026-11-15，全进 3.0）
 * 层：共享 UI 原语。Toast/Modal、状态盒/空态、好友角标、导航/抽屉、行组件。
 * 可依赖 qf-schema / qf-runtime；禁止依赖 app.js 的视图与启动代码（见 tests/lint-no-cycles.mjs）。
 * 加载顺序第 3 位。W-06 组件库在此文件基础上抽 components/。 */
'use strict';

/* G8-end */

/* ---------------- 提示层（恒在最上层，z=100000） ---------------- */
/* UX-61：减动效偏好判定——JS 平滑滚动与 CSS prefers-reduced-motion 同口径 */
function uxReducedMotion() { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } }
function uxScrollBehavior() { return uxReducedMotion() ? 'auto' : 'smooth'; }
function clearToastTimers(el) {
  clearTimeout(el._toastTimer);
  clearTimeout(el._toastRemoveTimer);
}
function dismissToast(el) {
  clearToastTimers(el);
  if (uxReducedMotion()) { el.remove(); return; }
  el.classList.add('leaving');
  el._toastRemoveTimer = setTimeout(() => el.remove(), 120);
}
function scheduleToast(el, kind) {
  clearToastTimers(el);
  el.classList.remove('leaving');
  el._toastTimer = setTimeout(() => dismissToast(el), kind === 'err' ? 8000 : 4000);
}
function toast(msg, type) {
  const box = $('#toasts'); if (!box) return;
  const kind = type || 'info';
  let dup = null;
  box.querySelectorAll('.toast').forEach(el => { if (el.dataset.msg === String(msg) && el.dataset.kind === kind) dup = el; });
  if (dup) {
    const n = (Number(dup.dataset.count) || 1) + 1;
    dup.dataset.count = String(n);
    dup.textContent = String(msg) + '（×' + n + '）';
    box.appendChild(dup);
    scheduleToast(dup, kind);
    return;
  }
  while (box.children.length >= 3) { const old = box.firstElementChild; clearToastTimers(old); old.remove(); }
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.dataset.kind = kind; t.dataset.msg = String(msg); t.dataset.count = '1'; t.textContent = msg;
  t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  t.onclick = () => dismissToast(t);
  box.appendChild(t);
  scheduleToast(t, kind);
}
/* 只让同源 /health 的真回执更新顶栏。业务请求失败/成功不代表整体健康。 */
function initServiceProbe() {
  const el = $('#svcState');
  if (!el || typeof fetch !== 'function') return;
  let active = null, failures = 0, lastAt = null, expiry = null, kind = 'unknown';
  const map = { ok: ['service.ok', ''], unknown: ['service.unknown', ' unknown'],
    bad: ['service.bad', ' bad'], offline: ['service.offline', ' bad'] };
  const paint = next => {
    kind = next;
    const [key, css] = map[kind];
    const label = t(key);
    el.className = 'online' + css;
    if (el.getAttribute('aria-label') !== label) {
      el.setAttribute('aria-label', label);
      el.replaceChildren(document.createElement('i'), document.createTextNode(label));
    }
    el.title = t('service.scope');
  };
  const cancel = () => {
    if (!active) return;
    const old = active;
    active = null;
    clearTimeout(old.timer);
    old.controller?.abort();
  };
  const offline = () => {
    cancel(); clearTimeout(expiry);
    failures = 0; lastAt = null;
    paint('offline');
  };
  const probe = () => {
    if (!navigator.onLine) { offline(); return; }
    if (active) return;
    const attempt = { controller: typeof AbortController === 'function' ? new AbortController() : null, timer: null };
    active = attempt;
    const finish = (ok, timedOut = false) => {
      if (active !== attempt) return;
      active = null;
      clearTimeout(attempt.timer); clearTimeout(expiry);
      if (timedOut) attempt.controller?.abort();
      if (!navigator.onLine) { offline(); return; }
      lastAt = Date.now();
      failures = ok ? 0 : failures + 1;
      paint(ok ? 'ok' : (failures >= 2 ? 'bad' : 'unknown'));
      expiry = setTimeout(() => { if (navigator.onLine) paint('unknown'); }, 120000);
    };
    // Keep the deadline until the body has been verified, not just the headers.
    attempt.timer = setTimeout(() => finish(false, true), 5000);
    fetch('/health', { cache:'no-store', credentials:'omit', signal:attempt.controller?.signal })
      .then(r => r.status === 200 ? r.json() : null)
      .then(j => finish(j?.ok === true), () => finish(false));
  };
  window.addEventListener('offline', offline);
  window.addEventListener('online', () => {
    cancel(); clearTimeout(expiry);
    failures = 0; lastAt = null;
    paint('unknown'); probe();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!navigator.onLine) { offline(); return; }
    if (lastAt === null || Date.now() - lastAt >= 120000) { paint('unknown'); probe(); }
  });
  paint(navigator.onLine ? 'unknown' : 'offline');
  probe(); setInterval(probe, 60000);
}
/* ---------------- 弹窗层（z=90000，低于提示层） ---------------- */
/* WEB244 e5d8f54 M01/M02 统一对话框控制器：实例栈、dialog 语义、焦点进入/陷阱/恢复；
   回调返回 Promise 时等待其完成，返回 false 或抛错则保留本层供重试，
   同步打开的下一层不会被本层关闭误清（按实例关闭）。 */
const _modalStack = [];
let _modalSeq = 0;
function _modalFocusables(box) {
  return Array.from(box.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])'))
    .filter(el => el.offsetParent !== null || el === document.activeElement);
}
// Keep the background inert while a dialog is shown. Do this synchronously so
// focus can return to a trigger in the shell before the next observer callback.
function syncModalBackground() {
  const root = $('#modalRoot');
  if (!root) return;
  for (const id of ['shellRoot', 'authRoot']) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (root.children.length && !el.hasAttribute('inert')) {
      el.dataset.modalInert = '1';
      el.setAttribute('inert', '');
    } else if (!root.children.length && el.dataset.modalInert) {
      delete el.dataset.modalInert;
      el.removeAttribute('inert');
    }
  }
}
function showModal(title, bodyHtml, buttons, { onClose } = {}) {
  const root = $('#modalRoot');
  const id = ++_modalSeq;
  const trigger = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  const mask = document.createElement('div');
  mask.className = 'mask'; mask.dataset.modalId = String(id);
  mask.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle-${id}" tabindex="-1"><h3 id="modalTitle-${id}">${esc(title)}</h3><div class="mbody">${bodyHtml}</div><div class="mops"></div></div>`;
  root.appendChild(mask);
  root.dataset.modalId = String(id);
  const inst = { id, mask, trigger, busy: false, onClose };
  const previous = _modalStack[_modalStack.length - 1];
  if (previous) previous.mask.setAttribute('inert', '');
  _modalStack.push(inst);
  syncModalBackground();
  const ops = $('.mops', mask);
  (buttons || [{ label: t('modal.dismiss') }]).forEach(b => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn' + (b.danger ? ' danger solid' : (b.primary ? '' : ' grey')); btn.textContent = b.label;
    btn.onclick = async () => {
      if (inst.busy) return;
      if (!b.onClick) { closeModal(id); return; }
      inst.busy = true;
      const all = Array.from(mask.querySelectorAll('.mops button'));
      all.forEach(x => { x.disabled = true; });
      mask.querySelector('.modal').setAttribute('aria-busy', 'true');
      let keep = !!b.keepOpen;
      try {
        const r = await b.onClick();
        if (r === false) keep = true;
      } catch (e) {
        keep = true;
        toast(t('modal.failure'), 'err');
      } finally {
        inst.busy = false;
        if (mask.isConnected) {
          all.forEach(x => { x.disabled = false; });
          mask.querySelector('.modal').removeAttribute('aria-busy');
        }
      }
      if (!keep) closeModal(id);
      else if (mask.isConnected && _modalStack[_modalStack.length - 1] === inst) btn.focus();
    };
    ops.appendChild(btn);
  });
  const box = mask.querySelector('.modal');
  const primary = ops.querySelector('.btn:not(.grey)') || ops.querySelector('.btn');
  const first = _modalFocusables(box).find(el => !el.closest('.mops')) || primary || box; /* 有输入先落输入，无输入沿 3.0 C §1.2 主按钮焦点 */
  try { first.focus(); } catch (e) {}
  // WR02 本次实例引用：只按本层 id 关闭，不误关交接后的新弹窗。
  return { id, mask, root, close: () => closeModal(id) };
}
function closeModal(id) {
  const idx = id == null ? _modalStack.length - 1 : _modalStack.findIndex(m => m.id === Number(id));
  if (idx < 0) { if (id == null) { const r = $('#modalRoot'); if (r) r.innerHTML = ''; } return; }
  const wasTop = idx === _modalStack.length - 1;
  const inst = _modalStack.splice(idx, 1)[0];
  // An asynchronous parent may finish after handing off to a child dialog.
  for (const layer of _modalStack) {
    if (layer.trigger && inst.mask.contains(layer.trigger)) layer.trigger = inst.trigger;
  }
  inst.mask.remove();
  // Resolve pending caller decisions even when Esc or account exit closes the dialog.
  if (typeof inst.onClose === 'function') inst.onClose();
  if (!wasTop) return;
  const root = $('#modalRoot'), next = _modalStack[_modalStack.length - 1];
  if (next) {
    next.mask.removeAttribute('inert');
    root.dataset.modalId = String(next.id);
  } else delete root.dataset.modalId;
  syncModalBackground();
  let target = inst.trigger;
  if (next && (!target || !next.mask.contains(target) || target.disabled))
    target = _modalFocusables(next.mask)[0] || next.mask.querySelector('.modal');
  if (target && target.isConnected) { try { target.focus(); } catch (e) {} }
}
/* 第二批防重（e8bd844）：同一业务键在飞期间重复触发直接忽略（连点/重复确认） */
const _inflight = new Set();
async function onceFlight(key, fn) {
  if (_inflight.has(key)) return;
  _inflight.add(key);
  try { return await fn(); } finally { _inflight.delete(key); }
}
/* 弹窗焦点陷阱（C §1.1/§6：Tab 不逃逸，Esc 取消——Esc 见全局 keydown） */
function closeAllModals() { while (_modalStack.length) closeModal(_modalStack[_modalStack.length - 1].id); const r = $('#modalRoot'); if (r) r.innerHTML = ''; }
/* 弹窗焦点陷阱（C §1.1/§6 + M01：只困最上层，Tab 不逃逸；Esc 见 app 全局 keydown M03） */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !_modalStack.length) return;
  const top = _modalStack[_modalStack.length - 1];
  const items = _modalFocusables(top.mask);
  if (!items.length) { e.preventDefault(); top.mask.querySelector('.modal').focus(); return; }
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || !top.mask.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (document.activeElement === last || !top.mask.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
});
function confirmModal(title, text, okLabel, onOk, onCancel) {
  /* D-02（2026-11-15 深审阻断）：弹窗最终确认按钮取消通用 primary，改危险确认样式（实心红底浅色字）；页面入口仍保持非实心 danger，只有最终确认态加重。 */
  const gen = (typeof S !== 'undefined' && S) ? S.sessGen : null;
  const live = () => gen == null || (typeof S !== 'undefined' && S && gen === S.sessGen);
  showModal(title, `<p>${esc(text)}</p>`, [{ label: t('modal.cancel'), onClick: () => { if (live() && onCancel) return onCancel(); } }, { label: okLabel || t('modal.confirm'), danger: true, onClick: () => { if (live() && onOk) return onOk(); } }]);
}
function bindRetry(container, fn) { const b = $('[data-retry]', container); if (b) b.onclick = fn; }
/* C §2.1 空状态证据模块：只用真实已有数据——最近会话设备（localStorage qfLastSessionDevice）、
   许可（S.license）、设备列表（S.stats.devices）；无配对码接口、无 telemetry，故本机 ID 与 RTT 等一律显示 —，不编数字。 */
function deviceEmptyHtml(title, sub) {
  let last = '—'; try { last = localStorage.getItem('qfLastSessionDevice') || '—'; } catch (e) {}
  const lic = S.license || {};
  const licTxt = lic.hasKey ? (lic.planName || t('empty.active')) + (lic.maskedKey ? ' · ' + lic.maskedKey : '') : t('empty.inactive');
  return QFComponents.render('empty-state', {
    title, sub,
    evidence: [
      {icon:'monitor', label:t('empty.last'), value:last},
      {icon:'key', label:t('empty.local'), value:t('empty.noLocal')},
      {icon:'shield', label:t('empty.license'), value:licTxt}
    ],
    note:t('empty.deviceNote'),
    actions:[{label:t('empty.buy'), go:'purchase'}, {label:t('empty.reload'), go:'devices', kind:'ghost'}]
  });
}
function netFail(container, retryFn, r) {
  const kind = r ? errKind(r) : ((typeof navigator !== 'undefined' && navigator && navigator.onLine === false) ? 'offline' : 'network');
  const title = kind === 'offline' ? t('service.offline') : (kind === 'timeout' ? t('net.timeout') : t('net.unavailable'));
  container.innerHTML = stateBox(title, ERR_RECOVERY[kind] || ERR_RECOVERY.network, true);
  bindRetry(container, retryFn);
}
/* ===== P7-016 好友申请角标：模块级状态 ===== */
let friendReqCount = -1;   // -1 未知/隐藏；>=0 最近一次确认的待处理申请数
let badgeEpoch = 0;        // 角标数据代次，用于丢弃过期回包
let badgeFlight = null;    // 正在飞行中的请求（并发去重）
let badgeLastFetch = 0;    // 上次请求结束时间戳（节流）
const FR_BADGE_TTL = 20000;

/* 按当前 friendReqCount 生成角标 span，供 nav 模板复用 */
function frBdgHtml() {
  const n = friendReqCount;
  return n > 0 ? `<span class="fr-bdg">${n}</span>` : `<span class="fr-bdg" hidden></span>`;
}

/* 写入角标：先镜像确保，再同步全部 .fr-bdg */
function setFriendBadge(n) {
  friendReqCount = n;
  const burger = $('#burgerBtn');
  if (burger && !burger.querySelector('.fr-bdg')) {
    const sp = document.createElement('span');
    sp.className = 'fr-bdg onbtn';
    burger.appendChild(sp);
  }
  document.querySelectorAll('.fr-bdg').forEach(el => {
    if (friendReqCount > 0) { el.hidden = false; el.textContent = String(friendReqCount); }
    else { el.hidden = true; el.textContent = ''; }
  });
}

/* 拉取 /api/friends/me 并刷新角标；失败永不改角标 */
async function refreshFriendBadge(force) {
  if (badgeFlight) return;                                              // 并发去重（force 同样让位）
  if (!force && Date.now() - badgeLastFetch < FR_BADGE_TTL) return;     // 20s 节流
  if (S.auth !== 'in' || (QFHooks.isRestrictedEntry && QFHooks.isRestrictedEntry())) { setFriendBadge(-1); return; }
  const flight = { epoch: badgeEpoch, gen: S.sessGen };
  badgeFlight = flight;
  try {
    const r = await api('/api/friends/me');
    if (r.status === 200 && r.json?.ok === true && Array.isArray(r.json.requestsIn) &&
        r.json.requestsIn.every(row => row && typeof row.from === 'string' && row.from.trim())) {
      if (flight.epoch === badgeEpoch && flight.gen === S.sessGen) setFriendBadge(r.json.requestsIn.length);  // epoch 不符丢弃
    }
  } catch (e) {
    /* 失败永不改角标：保留最近已知真值 */
  } finally {
    if (badgeFlight === flight) { badgeFlight = null; badgeLastFetch = Date.now(); }
  }
}

window.addEventListener('focus', () => { refreshFriendBadge(false).catch(() => {}); });

function navBtn(item, activeRoute, cls) {
  const base = cls === undefined ? 'nav' : cls;
  return `<button class="${base}${item.route === activeRoute ? ' on' : ''}" data-nav="${item.route}" title="${item.label}" aria-label="${item.label}">${ic(item.icon)}<span>${item.label}</span>${item.route === 'friends' ? frBdgHtml() : ''}</button>`;
}
function menu34Html(activeRoute, cls) {
  return MENU34.map(i => navBtn(i, activeRoute, cls)).join('') +
    `<div class="gtitle">功能</div>` + FUNC.map(i => navBtn(i, activeRoute, cls)).join('') + // r13：抽屉此前只渲染 MENU34，缺「功能」组 5 项（我的设备/聊天/智能客服/购买密钥/积分与福利），与桌面侧边栏不一致；补齐与侧边栏同序
    (S.isAdmin ? `<div class="gtitle">站长</div>` + navBtn({ icon: 'gear', label: '站长管理', route: 'admin' }, activeRoute, cls) : '') + websiteNavHtml(cls) +
    `<button class="${cls || 'nav'} nav-danger" data-nav="logout"><span class="logout-icon">${ic('logout')}</span><span>登出</span></button>`;
}
/* WEB244 7246e0d P3-4 + e5d8f54 D06：导航重绘的滚动/开合/焦点保存恢复（滚动取 .sidenav 内滚区） */
function _saveNavState() {
  const dr = $('#drawer'), sb = $('#sidebar'), am = $('#acctMenu');
  const keep = {
    drawerScroll: dr ? (dr.querySelector('.sidenav') || dr).scrollTop : 0,
    sideScroll: sb ? (sb.querySelector('.sidenav') || sb).scrollTop : 0,
    acctOpen: !!(am && am.classList.contains('open')),
    focusNav: null, focusBox: null, focusKind: null, focusDrawerClose: !!(dr && dr.querySelector('[data-close-drawer]') === document.activeElement)
  };
  const ae = document.activeElement;
  const box = ae && ae.closest && ae.closest('#drawer, #acctMenu, #sidebar, #bnav');
  if (box) {
    keep.focusBox = '#' + box.id;
    keep.focusNav = ae.getAttribute('data-nav');
    // The profile card and profile navigation row share the same route.
    if (ae.matches('[data-close-drawer]')) keep.focusKind = '[data-close-drawer]';
    else if (ae.matches('.sideid')) keep.focusKind = '.sideid';
    else if (ae.matches('a[href]')) keep.focusKind = 'a[href]';
  }
  return keep;
}
function _restoreNavState(keep) {
  const dr = $('#drawer'), sb = $('#sidebar'), am = $('#acctMenu');
  const drNav = dr && dr.querySelector('.sidenav'); if (drNav) drNav.scrollTop = keep.drawerScroll; else if (dr) dr.scrollTop = keep.drawerScroll;
  const sbNav = sb && sb.querySelector('.sidenav'); if (sbNav) sbNav.scrollTop = keep.sideScroll; else if (sb) sb.scrollTop = keep.sideScroll;
  if (keep.acctOpen && am) { am.classList.add('open'); const chip = $('#acctChip'); if (chip) chip.setAttribute('aria-expanded', 'true'); }
  if (keep.focusDrawerClose && drawerOpen && !_modalStack.length) { const btn = dr && dr.querySelector('[data-close-drawer]'); if (btn) btn.focus({ preventScroll: true }); }
  if (!_modalStack.length && keep.focusBox && (keep.focusKind || keep.focusNav)) {
    const box = $(keep.focusBox);
    const tgt = box && (keep.focusKind ? box.querySelector(keep.focusKind) :
      Array.from(box.querySelectorAll('[data-nav]:not(.sideid)')).find(n => n.dataset.nav === keep.focusNav));
    if (tgt && (keep.focusBox !== '#drawer' || drawerOpen) && (keep.focusBox !== '#acctMenu' || keep.acctOpen)) tgt.focus({ preventScroll: true });
  }
}
function renderNavs() {
  const a = routeNavName(S.route.name);   // UX-KA 父级高亮走注册表（post→forum、orders→purchase 等）
  const _keepNav = _saveNavState();   // WEB244 7246e0d P3-4
  $('#sidebar').innerHTML =
    `<div class="brand"><span class="mark"><img data-theme-icon="full" src="assets/theme/icon-standard-1024.png" alt="" width="34" height="34" style="width:34px;height:34px;display:block;border-radius:8px"></span><span><b>QFRemote</b><small>REMOTE CONTROL</small></span></div>` +
    `<button class="sideid" data-nav="profile"><span data-my-avatar="38">${myAvatarHtml(38)}</span><span class="sideidtx"><b data-my-nick>${esc(myEffectiveNickname())}</b><small>${esc(S.user || '')}</small></span></button>` +
    `<div class="sidenav"><div class="gtitle">主菜单</div>` +
    MENU34.map(i => navBtn(i, a)).join('') +
    `<div class="gtitle">功能</div>` +
    FUNC.map(i => navBtn(i, a)).join('') +
    (S.isAdmin ? `<div class="gtitle">站长</div>` + navBtn({ icon: 'gear', label: '站长管理', route: 'admin' }, a) : '') +
    `<div class="sp"></div>` + websiteNavHtml('nav') +
    `<button class="nav nav-danger" data-nav="logout"><span class="logout-icon">${ic('logout')}</span><span>登出</span></button></div>` +
    `<div class="sidefoot">安全 · 便捷 · 远程连接</div>`;
  $('#drawer').innerHTML =
    `<button type="button" class="btn grey drawer-close" data-close-drawer aria-label="${esc(t('menu.close'))}" title="${esc(t('menu.close'))}">${ic('x')}</button>` +
    `<div class="brand"><span class="mark"><img data-theme-icon="full" src="assets/theme/icon-standard-1024.png" alt="" width="34" height="34" style="width:34px;height:34px;display:block;border-radius:8px"></span><span><b>QFRemote</b><small>REMOTE CONTROL</small></span></div>` +
    `<button class="sideid" data-nav="profile"><span data-my-avatar="38">${myAvatarHtml(38)}</span><span class="sideidtx"><b data-my-nick>${esc(myEffectiveNickname())}</b><small>${esc(S.user || '')}</small></span></button>` +
    `<div class="sidenav"><div class="gtitle">主菜单</div>` + menu34Html(a, 'nav') + `</div>`;
  $('#acctMenu').innerHTML = MENU34.map(i =>
    `<button type="button" role="menuitem" tabindex="-1" data-nav="${i.route}" class="${i.route === a ? 'on' : ''}">${ic(i.icon)}<span>${i.label}</span>${i.route === 'friends' ? frBdgHtml() : ''}</button>`).join('') +
    (S.isAdmin ? `<button type="button" role="menuitem" tabindex="-1" data-nav="admin" class="${a === 'admin' ? 'on' : ''}">${ic('gear')}<span>站长管理</span></button>` : '') +
    `<a role="menuitem" tabindex="-1" href="${QF_WEBSITE_URL}" target="_blank" rel="noopener">${ic('globe')}<span>官方网站</span></a>` +
    `<button type="button" role="menuitem" tabindex="-1" data-nav="logout" class="red">${ic('logout')}<span>登出</span></button>`;
  $('#bnav').innerHTML = BTABS.map(i => `<button type="button" class="bnav-item${i.route === a ? ' on' : ''}" data-nav="${i.route}" aria-label="${i.label}"><span class="bnav-glyph">${ic(i.icon)}</span><span class="bnav-label">${i.label}</span></button>`).join('');
  $('#acctChip').innerHTML = `<span data-my-avatar="28">${myAvatarHtml(28)}</span><b id="acctNickname" data-my-nick title="${esc(myEffectiveNickname())}">${esc(myEffectiveNickname())}</b>${frBdgHtml()}`;
  $('#sidebar .sideid').title = routeMeta('profile').title;
  $('#acctChip').setAttribute('aria-labelledby', 'acctNickname acctChip');
  document.querySelectorAll('#sidebar .nav:not([title])').forEach(el => { el.title = el.textContent.trim(); });
  document.querySelectorAll('#shellRoot .on[data-nav]').forEach(el => el.setAttribute('aria-current', 'page'));
  refreshMyProfileLazy();
  document.querySelectorAll('[data-nav]').forEach(el => {
    el.addEventListener('click', () => {
      const r = el.getAttribute('data-nav');
      closeAcctMenu();
      if (r === 'logout') { if (el.closest('#drawer')) setDrawer(false); QFHooks.doLogout(); return; }
      QFHooks.navigate(r);   // 2026-11-13 站长改令（取代 2026-10-26「点项不收起」）：抽屉内点跳转项后自动收起
      if (el.closest('#drawer')) setDrawer(false);
    });
  });
  // 抽屉内「官方网站」外链（无 data-nav）：点后同样收起抽屉（2026-11-13 站长改令）
  document.querySelectorAll('#drawer a[href]').forEach(a => {
    a.addEventListener('click', () => setDrawer(false));
  });
  const _closeDrawerBtn = document.querySelector('#drawer [data-close-drawer]');
  if (_closeDrawerBtn) _closeDrawerBtn.onclick = () => setDrawer(false);
  _restoreNavState(_keepNav);   // WEB244 7246e0d P3-4
}

/* ---------------- 抽屉（#35：只占一部分；点项自动收起 2026-11-13 站长改令，取代 2026-10-26「点项不收起」：
   遮罩 #drawerScrim 承接抽屉外点击、只关抽屉，这一击不落到正文任何控件） ---------------- */
let drawerOpen = false;
let drawerLastFocus = null;
let _drawerScrollY = 0, _drawerRoute = '';
function setDrawer(open, opts) {
  opts = opts || {};
  // WEB244 e5d8f54 D03：桌面宽屏不许开抽屉（固定边栏/导航轨已在）
  if (open && window.matchMedia && window.matchMedia('(min-width:761px)').matches) open = false;
  const was = drawerOpen;
  const _focusInDrawer = !open && drawerOpen && document.activeElement && $('#drawer') && $('#drawer').contains(document.activeElement); // WR03 关闭前保存焦点归属
  if (open && !drawerOpen) drawerLastFocus = document.activeElement;
  drawerOpen = open;
  document.body.classList.toggle('drawer-open', open); // D04 背景滚动隔离（CSS overflow:hidden）
  const d = $('#drawer');
  if (d) {
    d.classList.toggle('open', open);
    d.setAttribute('aria-hidden', open ? 'false' : 'true');
    if ('inert' in d) d.inert = !open;   // D05 关闭态不参与焦点遍历
    else {   // WEB244 7246e0d P3-3 旧浏览器无 inert：关闭态可聚焦元素 tabindex=-1，打开恢复原值
      d.querySelectorAll('a[href],button,input,select,textarea,[tabindex]').forEach(el => {
        if (!open) { if (el.dataset.qfTab == null) el.dataset.qfTab = el.getAttribute('tabindex') || ''; el.setAttribute('tabindex', '-1'); }
        else if (el.dataset.qfTab != null) { if (el.dataset.qfTab === '') el.removeAttribute('tabindex'); else el.setAttribute('tabindex', el.dataset.qfTab); delete el.dataset.qfTab; }
      });
    }
  }
  const sc = $('#drawerScrim');
  if (sc) { sc.classList.toggle('on', open); sc.setAttribute('aria-hidden', open ? 'false' : 'true'); }
  const burger = $('#burgerBtn');
  if (burger) { burger.setAttribute('aria-expanded', open ? 'true' : 'false'); burger.setAttribute('aria-label', open ? t('menu.close') : t('menu.open')); }
  if (was !== open) {
    document.querySelectorAll('#shellRoot > .app, #bnav').forEach(el => {
      if (open && !el.hasAttribute('inert')) { el.dataset.drawerInert = '1'; el.setAttribute('inert', ''); }
      else if (!open && el.dataset.drawerInert) { delete el.dataset.drawerInert; el.removeAttribute('inert'); }
    });
  }
  if (open && !was) {
    closeAcctMenu(); // PORT244-FILL2: drawer and account menu never co-open (2.4.4 1bdd96f)
    _drawerScrollY = window.scrollY || 0;
    _drawerRoute = S.route ? S.route.name : '';
    const first = d && (d.querySelector('[data-close-drawer]') || d.querySelector('[data-nav]'));
    if (first && opts.focus !== false) first.focus({ preventScroll: true });   // D05 焦点交接：先落关闭钮（release smoke 判据）
  }
  if (!open && was) {
    if (opts.restoreScroll !== false && S.route && S.route.name === _drawerRoute) window.scrollTo(0, _drawerScrollY);
    if (_focusInDrawer) { // WR03 焦点回可见汉堡/侧栏当前项/页标题
    const burger = $('#burgerBtn');
    const visible = (el) => el && el.isConnected && el.offsetParent !== null;
    const target = visible(burger) ? burger : (document.querySelector('#sidebar [data-nav].on') || document.querySelector('#sidebar [data-nav]') || document.querySelector('#view h1, #view .pt') || drawerLastFocus);
    if (target && document.contains(target)) { if (!target.hasAttribute('tabindex') && !target.matches('button,a,input')) target.setAttribute('tabindex', '-1'); try { target.focus({ preventScroll: true }); } catch (e) {} }
    drawerLastFocus = null;
  } else if (drawerLastFocus && document.contains(drawerLastFocus)) { try { drawerLastFocus.focus(); } catch (e) {} drawerLastFocus = null; } /* C §1.1：关闭后焦点回触发按钮 */
  }
}
/* 抽屉焦点陷阱（C §1.1：Tab 只在抽屉内循环） */
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.key !== 'Tab' || !drawerOpen || _modalStack.length) return;
  const d = document.querySelector('#drawer'); if (!d) return;
  const f = Array.from(d.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')).filter(el => !el.disabled && el.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  const outside = !d.contains(document.activeElement);
  if (e.shiftKey && (outside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (outside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
});
function closeAcctMenu(restoreFocus) {
  const m = $('#acctMenu'); if (m) m.classList.remove('open');
  const chip = $('#acctChip'); if (chip) chip.setAttribute('aria-expanded', 'false');
  if (restoreFocus && chip) chip.focus({ preventScroll: true });
}
function resetNavOverlays() {   // WEB244 e5d8f54 D02 壳隐藏/退出/身份变更/锁定统一复位
  setDrawer(false, { focus: false, restoreScroll: false });
  closeAcctMenu();
}
// D04：关闭走完整 click 手势（滑动/长按不误关）；遮罩盖正文这一击不落正文，顶栏控件照常生效后顺带关抽屉
document.addEventListener('click', (e) => {
  if (drawerOpen && !e.target.closest('#drawer') && !e.target.closest('#burgerBtn')) setDrawer(false);
  const m = $('#acctMenu');
  if (m && m.classList.contains('open') && !e.target.closest('.acctwrap')) closeAcctMenu();
});
// 浏览器返回/路由变更时收起抽屉（release smoke back 判据；点项导航本已自动收起）
window.addEventListener('hashchange', () => { if (drawerOpen) setDrawer(false, { focus: false, restoreScroll: false }); });
window.addEventListener('popstate', () => { if (drawerOpen) setDrawer(false, { focus: false, restoreScroll: false }); });
// Skip shell navigation without using the route's URL hash.
$('#workbench-skip')?.addEventListener('click', () => {
  const view = $('#view'), top = document.querySelector('#shellRoot .top');
  if (!view || !top || view.closest('[hidden],[inert]')) return;
  view.focus({preventScroll:true});
  const title = view.querySelector('h1,.pt') || view;
  const y = window.scrollY + title.getBoundingClientRect().top - top.getBoundingClientRect().height - 8;
  window.scrollTo({top:Math.max(0,y),behavior:'instant'});
});
const drawerScrimEl = $('#drawerScrim');
if (drawerScrimEl) drawerScrimEl.addEventListener('click', () => setDrawer(false));
// D03：与 CSS 一致的 760px 断点，进桌面关抽屉
if (window.matchMedia) {
  const _mqDesktop = window.matchMedia('(min-width:761px)');
  const _onMq = (e) => { if (e.matches) setDrawer(false); };
  if (_mqDesktop.addEventListener) _mqDesktop.addEventListener('change', _onMq);
  else if (_mqDesktop.addListener) _mqDesktop.addListener(_onMq);
}
/* MOBILE-FIX 2026-11-14（F-01）：行操作改为显式 data-action 绑定，
   不再按 querySelectorAll 下标绑定（深色模式开关行曾占第 0 位致全错位）。
   action 为可选第 6 参；不传则与原来逐字一致。 */
function rowHtml(icon, t, s, go, anchor, action) {
  return `<button class="row" ${go ? `data-go="${go}"` : ''}${anchor ? ` data-anchor="${anchor}"` : ''}${action ? ` data-action="${action}"` : ''}><span class="tile">${ic(icon)}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span><span class="chev">${ic('chevR')}</span></button>`;
}
/* 说明行专用（无落点、无行级操作）：渲染为普通 div、无箭头，避免「带箭头的
   button 却无点击处理」的死钮外观（P2-036/037/038/039 同族清零口径）。行下方
   另有真实操作按钮的标签行也用本式，操作仍走各自按钮。 */
function rowInfoHtml(icon, t, s) {
  return `<div class="row"><span class="tile">${ic(icon)}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span></div>`;
}
/* 行内操作版（排版深查批2）：操作按钮并入行内 .ops，不再用行下 margin 缩进 div；窄屏下 .ops 按 .row .ops 规则整行下移、对齐文字列。btnHtml 为结构安全的按钮/标签片段（不含用户数据）。 */
function rowActHtml(icon, t, s, btnHtml) {
  return `<div class="row"><span class="tile">${ic(icon)}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span><span class="ops">${btnHtml}</span></div>`;
}
/* ---- W-05 收敛：身份簇（头像/昵称/档案，纯 UI 渲染＋档案服务） ---- */

let MyProfile = null;
function profileAvatarHtml(p, size) {
  size = size || 40;
  if (p && p.hasAvatar && p.avatarUrl) return `<img class="qf-avatar av-dyn" style="--av-size:${size}px" src="${esc(p.avatarUrl)}" alt="头像">`;
  return `<span class="qfr-avatar-mark" style="--av-size:${size}px" aria-label="默认头像" role="img"><img data-theme-icon="core" src="assets/theme/icon-standard-core-1024.png" alt="" width="${size}" height="${size}"></span>`;
}
function myAvatarHtml(size) { return profileAvatarHtml(MyProfile, size); }
function myEffectiveNickname() { return (MyProfile && MyProfile.effectiveNickname) || S.displayName || S.user || ''; }
function paintIdentity() {
  document.querySelectorAll('[data-my-avatar]').forEach(el => { el.innerHTML = profileAvatarHtml(MyProfile, Number(el.getAttribute('data-my-avatar')) || 34); });
  document.querySelectorAll('[data-my-nick]').forEach(el => { el.textContent = myEffectiveNickname(); });
}
async function refreshMyProfile() {
  const gen = S.sessGen, user = S.user; // WEB244 8222058：迟到档案不得写进新账号
  const r = await api('/profile/api/me');
  if (gen !== S.sessGen || S.auth !== 'in' || S.user !== user) return null;
  if (r.status === 200 && r.json && r.json.ok) {
    MyProfile = r.json; S.profile = r.json;
    if (r.json.effectiveNickname) S.displayName = r.json.effectiveNickname;
    if (r.json.username) S.user = r.json.username;
    paintIdentity();
    return MyProfile;
  }
  return null;
}
function refreshMyProfileLazy() {
  if (S.auth !== 'in' || MyProfile || refreshMyProfileLazy._p) return;
  const flight = refreshMyProfile();
  refreshMyProfileLazy._p = flight;
  const done = () => { if (refreshMyProfileLazy._p === flight) refreshMyProfileLazy._p = null; };
  flight.then(done, done);
}
// 统一档案失效（核对 S1）：登出/被踢/会话失效/重新登录四处统一清，
// 防同页切号后身份区串上一账号的昵称与头像（lazy 守卫见 MyProfile 非空即拦）。
function clearMyProfile() { MyProfile = null; S.profile = null; refreshMyProfileLazy._p = null; }
QFHooks.clearIdentityUi = () => { if (QFHooks.clearAccountTheme) QFHooks.clearAccountTheme(); badgeEpoch++; clearMyProfile(); setFriendBadge(-1); };
/* 头像预处理（照 QFClash 网页版 prepareAvatar 定版移植）：≤200KB 且格式
   合规直传；超限 canvas 缩最长边 512px、先填白底再绘图（防透明 PNG 转
   黑底）、JPEG 质量 0.85 起每次 −0.15 递减至 ≤200KB（下限 0.4）；
   仍超限报「头像太大了，请先压缩到 200KB 以内再上传」。 */
async function prepareAvatar(file) {
  const MAX = AVATAR_MAX_BYTES;
  // 核对 D5：先看 file.size 再决定读法——合规小图才全量读入直传；超硬顶直接
  // 报定版文案不读；其余走 canvas 路径（object URL＋Image 本不需要先整文件读入）。
  if (typeof file.size === 'number') {
    if (avatarDirectOk(file.size, file.type)) { const buf = new Uint8Array(await file.arrayBuffer()); return { mime: file.type, dataBase64: b64OfBytes(buf) }; }
    if (file.size > AVATAR_HARD_MAX_BYTES) { const tooBig = new Error(AVATAR_TOO_LARGE_TEXT); tooBig.code = 'AVATAR_TOO_LARGE'; throw tooBig; }
  } else {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (avatarDirectOk(buf.length, file.type)) return { mime: file.type, dataBase64: b64OfBytes(buf) };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 512 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale)); canvas.height = Math.max(1, Math.round(img.height * scale));
    const actx = canvas.getContext('2d');
    actx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(); actx.fillRect(0, 0, canvas.width, canvas.height);
    actx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let q = 0.85, blob = null;
    while (q >= 0.4) {
      blob = await new Promise(res => { canvas.toBlob(res, 'image/jpeg', q); });
      if (blob && blob.size <= MAX) break;
      q = Math.round((q - 0.15) * 100) / 100;
    }
    if (!blob || blob.size > MAX) { const tooBig = new Error(AVATAR_TOO_LARGE_TEXT); tooBig.code = 'AVATAR_TOO_LARGE'; throw tooBig; }
    return { mime: 'image/jpeg', dataBase64: b64OfBytes(new Uint8Array(await blob.arrayBuffer())) };
  } finally { URL.revokeObjectURL(url); }
}
function fmtProfileTime(v) {
  if (v == null || v === '') return '';
  const n = Number(v);
  if (isFinite(n) && n > 0) return fmtDate(n < 1e12 ? n * 1000 : n);
  const d = new Date(v);
  return isNaN(d.getTime()) ? String(v) : fmtDate(d.getTime());
}
/* 「个人资料」卡（纯渲染函数：Views.profile 与本地 harness 共用同一份）。
   昵称与登录账号名分行分称（C1）：昵称行可编辑，登录名行恒带
   「登录账号名（不可修改，如需变更请联系官方客服）」。 */
function profileCardHtml(p) {
  p = p || {};
  const eff = p.effectiveNickname || p.nickname || p.username || '';
  const def = p.defaultNickname || p.username || '';
  return `<div class="card" id="pfProfileCard"><h3>个人资料</h3>
    <div class="profile-head">
      <span class="pf-names"><b id="pfEffNick">${esc(eff)}</b>
      <small id="pfDefaultNick">默认昵称：${esc(def)}</small>
      <small>未设置昵称时显示默认昵称（即登录账号名）。</small></span></div>
    <div class="profile-login"><span>登录账号名（不可修改，如需变更请联系官方客服）</span><b id="pfLoginName">${esc(p.username || '')}</b></div>
    <div class="field"><label for="pfNick">昵称 <span class="pf-count"><span id="pfNickCount">${[...(p.nickname || '')].length}</span> / 20</span></label>
      <input id="pfNick" maxlength="20" value="${esc(p.nickname || '')}" placeholder="请输入昵称" autocomplete="off">
      <p class="hint">昵称最多 20 字；提交后经审核，通过即生效。</p></div>
    <div id="pfNickOut" aria-live="polite"></div>
    <div class="pf-ops"><button class="btn sm" id="pf-nick-save">保存昵称</button><button class="btn sm grey" id="pf-nick-clear">清除昵称</button></div>
    <div class="field mt-18"><label for="pfAvatarFile">头像</label>
      <input id="pfAvatarFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="filepick">
      <label for="pfAvatarFile" class="btn sm ghost">选择图片</label><span id="pfAvatarName" class="filepick-name">尚未选择图片</span>
      <p class="hint">头像只支持 PNG、JPG、WebP 或 GIF 图片，大小不超过 200KB；超出时将先在本地压缩再上传。</p></div>
    <div id="pfAvatarOut" aria-live="polite"></div>
    <div class="pf-ops"><button class="btn sm" id="pf-avatar-upload">上传头像</button><button class="btn sm grey" id="pf-avatar-del">删除头像</button></div>
    <div class="pf-ops mt-18"><button type="button" class="btn sm ghost task-action--outline" id="pf-edit-close">收起编辑（保留未保存内容）</button></div>
  </div>`;
}
function profileRecordsHtml(records) {
  // 审核记录已从个人资料页下线（站长令 2026-12-12）：不再生成列表/空态/申诉按钮，
  // 后台留痕与审核流程保留。此函数保留为兼容桩，恒返回空串。
  return '';
}
/* ============================================================
 * W-06：内部组件库＋布局骨架统一（2026-11-15，全进 3.0）
 * 对标 Nextcloud @nextcloud/vue（NcAppNavigation＋NcAppContent）/
 * Supabase 三层组件（layouts/interfaces/ui）/ Cal.com packages/ui。
 * 规矩（成文版见 server/webapp/components/COMPONENTS.md）：
 *  · 新 UI 一律从 QFComponents 取，禁止各页各写一套导航/弹窗/按钮；
 *  · 组件只收 props、不读全局 S、不直接调 api（数据由调用方传入）；
 *  · 文案由调用方传（或走 t()），组件内不写硬编码中文；
 *  · 颜色只用 token（CSS 变量），组件内不写色值。
 * ============================================================ */
const QFComponents = {
  _reg: new Map(),
  register(name, def) {
    if (!name || !def || typeof def.render !== 'function') return false;
    QFComponents._reg.set(name, def);
    return true;
  },
  render(name, props) {
    const def = QFComponents._reg.get(name);
    if (!def) return '';
    try { return def.render(props || {}); } catch (e) { return ''; }
  },
  list() { return Array.from(QFComponents._reg.keys()).sort(); },
  meta(name) { const d = QFComponents._reg.get(name); return d ? (d.meta || {}) : null; }
};

/* 按钮：.btn 体系唯一入口（primary/grey/ghost/danger，sm 尺寸）。
 * S-057：attrs 不再原样拼进 HTML——只放行白名单属性名（data-* / aria-* /
 * type / title / disabled），其余一律丢弃（含 on* 事件处理器、style、
 * href、formaction 等）；属性值一律 esc() 转义。现行无生产调用点传
 * 用户数据，属潜在风险收口；调用方仍可传字符串或 {名: 值} 对象。 */
function qfSanitizeButtonAttrs(attrs) {
  const pairs = [];
  const push = (name, value) => {
    if (typeof name !== 'string') return;
    const n = name.trim().toLowerCase();
    const ok = n === 'type' || n === 'title' || n === 'disabled' ||
      n.indexOf('data-') === 0 || n.indexOf('aria-') === 0;
    if (!ok) return; // 白名单外（含 on* / style / href / formaction）直接丢弃
    if (n === 'disabled') { pairs.push('disabled'); return; }
    pairs.push(n + '="' + esc(value == null ? '' : String(value)) + '"');
  };
  if (attrs && typeof attrs === 'object') {
    Object.keys(attrs).forEach((k) => push(k, attrs[k]));
  } else if (typeof attrs === 'string' && attrs.trim()) {
    // 形如：data-go="x" aria-label='y' disabled / type=button（引号可单/双/无）
    const re = /([A-Za-z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>/=]+)))?/g;
    let m;
    while ((m = re.exec(attrs)) !== null) push(m[1], m[2] != null ? m[2] : (m[3] != null ? m[3] : (m[4] != null ? m[4] : '')));
  }
  return pairs.join(' ');
}
QFComponents.register('button', {
  meta: { layer: 'ui', a11y: 'label is the accessible name; icon-only buttons need ariaLabel' },
  render(p) {
    const kind = (p.kind === 'grey' || p.kind === 'ghost' || p.kind === 'danger') ? ' ' + p.kind : '';
    const size = p.size === 'sm' ? ' sm' : '';
    const label = esc(p.label || '');
    const icon = p.icon ? ic(p.icon) : '';
    const aria = p.ariaLabel ? ` aria-label="${esc(p.ariaLabel)}"` : '';
    const attrs = qfSanitizeButtonAttrs(p.attrs);
    return `<button class="btn${kind}${size}"${aria}${attrs ? ' ' + attrs : ''}>${icon}${label}</button>`;
  }
});

/* 空态：.statebox 唯一入口（标题＋说明＋可选操作）。 */
QFComponents.register('empty-state', {
  meta: { layer: 'ui', a11y: 'title in <b>, actions keyboard-reachable' },
  render(p) {
    const actions = (p.actions || []).map(a => QFComponents.render('button', {
      size:'sm', kind:a.kind, label:a.label,
      attrs:{...(a.go ? {'data-go':a.go} : a.attrs), type:'button'}
    })).join('');
    const rows = (p.evidence || []).map(item =>
      `<div class="row"><span class="tile">${ic(item.icon || 'monitor')}</span><span><b>${esc(item.label)}</b><small>${esc(item.value ?? '—')}</small></span></div>`).join('');
    return `<div class="statebox${rows ? ' ev-empty' : ''}"><b>${esc(p.title)}</b>${p.sub ? `<p>${esc(p.sub)}</p>` : ''}
      ${rows ? `<div class="ev-list">${rows}</div>` : ''}
      ${p.note ? `<p class="ev-meta">${esc(p.note)}</p>` : ''}
      ${actions ? `<div class="ev-actions">${actions}</div>` : ''}</div>`;
  }
});

/* Single tile or a group. Zero is a result; an unreported metric is not zero. */
QFComponents.register('stat-card', {
  meta: { layer: 'ui', a11y: 'heading and adjacent value/label pairs in reading order' },
  render(p) {
    const body = Array.isArray(p.metrics)
      ? p.metrics.map(m => {
          const id = typeof m.valueId === 'string' && /^[a-z][\w-]*$/i.test(m.valueId) ? ` id="${esc(m.valueId)}"` : '';
          return `<div><b${id}>${esc(m.value ?? '—')}</b><span>${esc(m.label)}</span></div>`;
        }).join('')
      : `<span class="tile">${ic(p.icon || 'monitor')}</span><div><b>${esc(p.value ?? '—')}</b><span>${esc(p.label)}${p.sub ? ' · ' + esc(p.sub) : ''}</span></div>`;
    return `<div class="card">${p.heading ? `<h3>${esc(p.heading)}</h3>` : ''}<div class="stat">${body}</div>${p.note ? `<p class="text-sub fs-13 mt-10">${esc(p.note)}</p>` : ''}</div>`;
  }
});

/* 重连条（RC-04）：次数文案＋取消按钮，文案走 t()（W-09）。 */
QFComponents.register('reconnect-strip', {
  meta: { layer: 'ui', a11y: 'role=status announces reconnect progress' },
  render(p) {
    const n = Number(p.attempt) || 0, max = Number(p.max) || 5;
    const txt = (p.state === 'cancelled')
      ? t('reconnect.cancelled')
      : t('reconnect.attempt', { n, max });
    const cancel = (p.state === 'cancelled') ? '' : `<button class="sv-btn sm" data-act="reconnect-cancel">${esc(t('reconnect.cancel'))}</button>`;
    return `<div class="sv-strip" role="status"><span class="sv-strip__spin"></span><span class="sv-strip__txt">${esc(txt)}</span>${cancel}</div>`;
  }
});

/* 布局骨架：AppShell（NcAppNavigation＋NcAppContent 同款）。
 * index.html 里的静态壳就是本骨架的实例化；本函数返回同一结构，
 * 供 Storybook/画廊在隔离环境渲染骨架，不复制第二套壳。 */
function appShellHtml() {
  // 骨架即 index.html 里的静态壳：有 live DOM 时直接取它的结构（文案随壳走，
  // 本函数不复制第二份文案）；无 DOM 时返回无文案的结构占位。
  try {
    const shell = document.getElementById('shellRoot');
    if (shell) return shell.innerHTML;
  } catch (e) {}
  return '<div class="app"><aside class="side"></aside><div class="main"><div class="top"></div><main id="view"></main></div></div><aside class="drawer"></aside><nav class="bnav"></nav>';
}
QFComponents.register('app-shell', {
  meta: { layer: 'layouts', a11y: 'drawer role=dialog, view aria-live=polite' },
  render() { return appShellHtml(); }
});

/* ===== WEB244-IX 移植（2.4.4 优化进 3.0，2026-12-12）=====
 * IX-01/02 历史条目快照：每条目独立 id，只存 hash/滚动/焦点标识，
 * 不存密码、密钥、付款选择、文件内容与正文；上限 60 条。
 * IX-04 抽屉点选收起＋aria-current；IX-05 脏表单离开确认；
 * IX-06 Ctrl/Cmd+K 快捷跳转；IX-07 弹窗背景 inert＋忙态禁关。
 * IX-03 导航真实链接新标签；IX-11 复制链接净化（只 origin/path/hash）。
 * 会话路由不介入（远控返回链沿用既有约定）。 */
(function () {
  var CAP = 60;
  var entries = [], idx = -1, seq = 0, historyInput = 0;
  function noteHistoryInput() { historyInput++; }
  function sanitize(hash) {
    var h = String(hash || '#home');
    if (h.indexOf('#session') === 0) return null;
    return h.split('?')[0].slice(0, 200);
  }
  function snapshot() {
    var h = sanitize(location.hash); if (!h) return null;
    var ae = document.activeElement;
    return { id: ++seq, hash: h, y: window.scrollY || 0,
      focus: ae && ae.id ? ae.id : (ae && ae.getAttribute && ae.getAttribute('data-go')) || '' };
  }
  function record() {
    var s = snapshot(); if (!s) return;
    if (idx >= 0 && entries[idx] && entries[idx].hash === s.hash) { entries[idx].y = s.y; return; }
    entries = entries.slice(0, idx + 1); entries.push(s);
    if (entries.length > CAP) entries.splice(0, entries.length - CAP);
    idx = entries.length - 1;
  }
  function restore() {
    var h = sanitize(location.hash); if (!h) return;
    for (var i = entries.length - 1; i >= 0; i--) {
      if (entries[i].hash === h) { idx = i;
        var e = entries[i], hash = location.hash, input = historyInput;
        var y = e.y || 0, scrollAtDispatch = window.scrollY;
        var focusAtDispatch = document.activeElement, focusID = e.focus;
        requestAnimationFrame(function () {
          var active = document.activeElement;
          if (location.hash !== hash || historyInput !== input || window.scrollY !== scrollAtDispatch ||
              (active !== focusAtDispatch && (active !== document.body || focusAtDispatch?.isConnected))) return;
          if (window.scrollY !== y) window.scrollTo(0, y);
          var f = focusID && document.getElementById(focusID);
          if (f && f.focus) try { f.focus({ preventScroll: true }); } catch (err) {}
        }); return; }
    }
    record();
  }
  function syncAriaCurrent() {
    var h = sanitize(location.hash) || '#home';
    document.querySelectorAll('a[href^="#"],[data-go]').forEach(function (el) {
      var target = el.getAttribute('href') || ('#' + el.getAttribute('data-go'));
      if (target === h) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
  }
  function dirty() {
    return !!document.querySelector('input[data-dirty="1"],textarea[data-dirty="1"]');
  }
  function init() {
    record(); syncAriaCurrent();
    for (var type of ['keydown', 'pointerdown', 'wheel', 'touchstart']) {
      document.addEventListener(type, noteHistoryInput, { capture: true, passive: true });
    }
    window.addEventListener('hashchange', function () { restore(); syncAriaCurrent(); });
    document.addEventListener('input', function (e) {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'password')
        e.target.setAttribute('data-dirty', '1');
    }, true);
    window.addEventListener('beforeunload', function (e) {
      if (dirty()) { e.preventDefault(); e.returnValue = ''; }
    });
    document.addEventListener('click', function (e) {
      var nav = e.target.closest && e.target.closest('#drawer a[href^="#"],#drawer [data-go]');
      if (nav && window.innerWidth <= 760 && window.__qf && window.__qf.setDrawer)
        window.__qf.setDrawer(false);
    }, true);
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        const shell = document.getElementById('shellRoot');
        if (!shell || shell.hidden || (QFHooks.isRestrictedEntry && QFHooks.isRestrictedEntry())) return;
        if (sanitize(location.hash) === null) return;
        e.preventDefault(); quickJump();
      }
    });
    var mr = document.getElementById('modalRoot');
    if (mr && window.MutationObserver) new MutationObserver(syncModalBackground).observe(mr, { childList: true });
  }
  var ROUTES = [['home','首页'],['devices','我的设备'],['purchase','购买密钥'],
    ['orders','我的订单'],['forum','论坛'],['profile','我的账户'],['support','客服']];
  function quickJump() {
    var old = document.getElementById('qfQuickJump');
    if (old) { closeModal(old.closest('.mask').dataset.modalId); return; }
    if (document.querySelector('#modalRoot .mask') || drawerOpen) return;
    var links = ROUTES.map(function (r) {
      return '<a class="qf-quick__item" href="#' + r[0] + '">' + r[1] + '</a>';
    }).join('');
    var layer = showModal('快捷跳转', '<div id="qfQuickJump">' + links + '</div>');
    layer.mask.querySelector('#qfQuickJump').addEventListener('click', function (e) {
      if (e.target.closest('a')) layer.close();
    });
  }
  function cleanUrl() { return location.origin + location.pathname + (sanitize(location.hash || '#home') || '#home'); }
  function routeOf(el) {
    var r = el.getAttribute('data-go') || el.getAttribute('data-nav') || '';
    if (!r || r === 'logout' || r.indexOf('__') === 0) return null;
    return r.replace(/^#/, '');
  }
  function wireLinks() {
    document.querySelectorAll('[data-go],[data-nav]').forEach(function (el) {
      var r = routeOf(el); if (!r) return;
      el.setAttribute('data-qf-href', '#' + r);
      if (el.tagName === 'A' && !el.getAttribute('href')) el.setAttribute('href', '#' + r);
    });
  }
  var copyAttempt = null, copyManualLayer = null;
  function copyContextCurrent(attempt) {
    var shell = document.getElementById('shellRoot');
    return shell && !shell.hidden && attempt.button.isConnected && S.auth === 'in'
      && attempt.generation === S.sessGen && attempt.hash === location.hash;
  }
  function releaseCopy(attempt) {
    if (copyAttempt !== attempt) return false;
    clearTimeout(attempt.timer);
    attempt.button.removeAttribute('aria-busy');
    copyAttempt = null;
    return true;
  }
  function resetCopyLink() {
    if (copyAttempt) releaseCopy(copyAttempt);
    if (copyManualLayer) {
      copyManualLayer.close(); // 仅关闭本次复制的手动层，不影响别的弹窗。
      copyManualLayer = null;
    }
  }
  window.addEventListener('hashchange', resetCopyLink);
  window.addEventListener('popstate', resetCopyLink);
  function copyLink(event) {
    var button = event?.currentTarget || document.getElementById('copyRouteLink');
    if (!button) return;
    var attempt = { button: button, url: cleanUrl(), generation: S.sessGen, hash: location.hash, timer: null };
    if (!copyContextCurrent(attempt) || drawerOpen || _modalStack.length) return;
    if (copyAttempt) {
      if (copyContextCurrent(copyAttempt)) return;
      releaseCopy(copyAttempt);
    }
    copyAttempt = attempt;
    attempt.button.setAttribute('aria-busy', 'true');
    function finish(ok) {
      if (!releaseCopy(attempt) || !copyContextCurrent(attempt) || drawerOpen || _modalStack.length) return;
      if (ok) { toast('页面链接已复制。', 'ok'); return; }
      copyManualLayer = showModal('复制页面链接',
        '<p>浏览器未确认复制。请选择下方链接并手动复制：</p><div class="field"><input class="route-copy-input" aria-label="当前页面链接" readonly></div>',
        [{ label: '完成' }]);
      var input = copyManualLayer.mask.querySelector('input');
      input.value = attempt.url; input.select();
    }
    try {
      if (typeof navigator.clipboard?.writeText === 'function') {
        var result = navigator.clipboard.writeText(attempt.url);
        if (typeof result?.then === 'function') {
          // 浏览器权限对话框可能久不返回；只结束页面等待，不声称取消系统写入。
          attempt.timer = setTimeout(function () { finish(false); }, 5000);
          result.then(function () { finish(true); }, function () { finish(false); });
          return;
        }
      }
    } catch (_) { /* 含同步拒绝，走同一手动入口。 */ }
    finish(false);
  }
  function wireCopy() {
    var top = document.querySelector('#shellRoot .top');
    if (!top || document.getElementById('copyRouteLink')) return;
    var b = document.createElement('button'); b.type = 'button'; b.id = 'copyRouteLink';
    b.className = 'iconbtn'; b.setAttribute('aria-label', '复制当前页面链接'); b.title = '复制当前页面链接';
    b.innerHTML = ic('copy'); b.onclick = copyLink; (top.querySelector(".top-utilities") || top).insertBefore(b, top.querySelector(".acctwrap"));
  }
  document.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('[data-go],[data-nav]'); if (!el) return;
    var r = routeOf(el); if (!r) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) {
      e.preventDefault(); e.stopPropagation();
      window.open(location.origin + location.pathname + '#' + r, '_blank', 'noopener');
    }
  }, true);
  document.addEventListener('auxclick', function (e) {
    if (e.button !== 1) return;
    var el = e.target.closest && e.target.closest('[data-go],[data-nav]'); if (!el) return;
    var r = routeOf(el); if (!r) return;
    e.preventDefault(); e.stopPropagation();
    window.open(location.origin + location.pathname + '#' + r, '_blank', 'noopener');
  }, true);
  new MutationObserver(function () { wireLinks(); wireCopy(); })
    .observe(document.documentElement, { childList: true, subtree: true });
  window.QFIX244 = { sanitize: sanitize, cap: CAP, cleanUrl: cleanUrl, copyLink: copyLink,
    entries: function () { return entries.slice(); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
