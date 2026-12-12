// Theme/Pro icon entry wiring. Real entitlement source not ready yet:
// reads only server-injected boot data (window.__QF_BOOT__.entitlement);
// anything missing/unknown safely downgrades to the standard icon.
// Future real source: dispatch window CustomEvent('qf:entitlement',{detail})
// on purchase/upgrade/expire; this entry re-applies without reload.
import { resolveThemeIcon } from './theme-icon-switch.mjs';

export function entitlementFromBoot(boot) {
  const e = boot && typeof boot === 'object' ? boot.entitlement : null;
  if (!e || typeof e !== 'object') return null;
  return { proActive: e.proActive === true, proUntil: e.proUntil ?? null };
}

export function applyThemeIcon(doc, entitlement, now = Date.now()) {
  const icon = resolveThemeIcon(entitlement, now);
  const isPro = icon.full.includes('icon-pro');
  if (doc && doc.documentElement) doc.documentElement.setAttribute('data-pro-icon', isPro ? 'pro' : 'standard');
  if (doc && typeof doc.querySelector === 'function') {
    const link = doc.querySelector('link[rel="icon"]');
    if (link) { link.setAttribute('href', icon.full); link.setAttribute('type', 'image/png'); }
    doc.querySelectorAll('[data-theme-icon]').forEach((el) => {
      el.setAttribute('src', el.getAttribute('data-theme-icon') === 'core' ? icon.core : icon.full);
    });
  }
  return icon;
}

export function initThemeIconEntry(win = globalThis) {
  const doc = win.document;
  let current = entitlementFromBoot(win.__QF_BOOT__);
  applyThemeIcon(doc, current);
  if (typeof win.addEventListener === 'function') {
    win.addEventListener('qf:entitlement', (ev) => {
      current = entitlementFromBoot({ entitlement: ev && ev.detail });
      applyThemeIcon(doc, current);
    });
  }
  return () => current;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') initThemeIconEntry(window);
