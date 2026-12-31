/* Homepage only. Enhance the existing, keyboard-accessible website tabs.
   Pausing and manual selection always take priority over automatic changes. */
(() => {
  'use strict';
  const group = document.querySelector('.home [data-tabs="workflows"]');
  const rail = group?.querySelector('[role="tablist"]');
  const toggle = group?.querySelector('.hm-toggle');
  const tabs = [...(rail?.querySelectorAll('[role="tab"]') || [])];
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  if (!group || !rail || rail.hidden || !toggle || tabs.length < 2 ||
      panels.some(panel => panel?.getAttribute('role') !== 'tabpanel') ||
      !('IntersectionObserver' in window)) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const deepLink = () => {
    try { return group.contains(document.getElementById(decodeURIComponent(location.hash.slice(1)))); }
    catch { return false; }
  };
  const delay = 7500;
  let timer;
  let visible = false;
  let hovered = false;
  let playing = !reduced.matches && !deepLink() && !navigator.connection?.saveData && !group.contains(document.activeElement);
  function refresh() {
    clearTimeout(timer);
    const label = playing ? '暂停自动切换' : '自动切换界面示例';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.dataset.playing = String(playing);
    if (!visible || hovered || !playing || document.hidden) return;
    timer = setTimeout(() => {
      const current = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
      if (current < 0 || !visible || !playing || hovered || document.hidden) return;
      // site.js selects the panel; click without focus, hash or scroll changes.
      tabs[(current + 1) % tabs.length].click();
      refresh();
    }, delay);
  }
  function stop() { playing = false; refresh(); }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    refresh();
  }, { threshold:0.1 });
  observer.observe(group);
  toggle.addEventListener('click', () => { playing = !playing; hovered = false; refresh(); });
  rail.addEventListener('click', e => { if (e.isTrusted) stop(); });
  group.addEventListener('focusin', e => { if (!toggle.contains(e.target)) stop(); });
  group.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') { hovered = true; refresh(); } });
  group.addEventListener('pointerleave', () => { hovered = false; refresh(); });
  group.addEventListener('pointerdown', e => { if (!toggle.contains(e.target)) stop(); });
  group.addEventListener('keydown', e => { if (!toggle.contains(e.target)) stop(); });
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('hashchange', () => { if (deepLink()) stop(); });
  window.addEventListener('pagehide', () => clearTimeout(timer));
  window.addEventListener('pageshow', refresh);
  if (reduced.addEventListener) reduced.addEventListener('change', stop);
  else if (reduced.addListener) reduced.addListener(stop);
  toggle.hidden = false;
  refresh();
})();

