// Theme/Pro icon entry wiring (real source wired 2026-12-12):
// boot: window.__QF_BOOT__.entitlement (boot-data.mjs whitelist, from
// license-core buildStatusView read-only projection); live updates:
// app checkSessionInner dispatches CustomEvent('qf:entitlement',{detail})
// after every /license/api/me (login/purchase/activate/redeem), so the
// icon switches without reload. Missing/expired -> standard (downgrade).
// Brand slots render dynamically (renderNavs/brandBlock), so a
// MutationObserver re-applies to late-added [data-theme-icon] nodes.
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
  let expiryTimer = null;
  const scheduleExpiry = () => {
    if (expiryTimer !== null && typeof win.clearTimeout === 'function') win.clearTimeout(expiryTimer);
    expiryTimer = null;
    const until = current && current.proActive ? current.proUntil : null;
    if (typeof until === 'number' && until > Date.now() && typeof win.setTimeout === 'function') {
      // 页面开着时 Pro 到期主动降级标准图标，不等刷新/checkSession。
      expiryTimer = win.setTimeout(() => { current = { proActive: false, proUntil: until }; applyThemeIcon(doc, current); }, Math.min(until - Date.now() + 50, 2147483647));
    }
  };
  applyThemeIcon(doc, current);
  scheduleExpiry();
  if (typeof win.addEventListener === 'function') {
    win.addEventListener('qf:entitlement', (ev) => {
      current = entitlementFromBoot({ entitlement: ev && ev.detail });
      applyThemeIcon(doc, current);
      scheduleExpiry();
    });
  }
  if (doc && doc.body && typeof win.MutationObserver === 'function') {
    new win.MutationObserver((ms) => { if (ms.some((m) => [...m.addedNodes].some((n) => n.querySelector && (n.matches?.('[data-theme-icon]') || n.querySelector('[data-theme-icon]'))))) applyThemeIcon(doc, current); })
      .observe(doc.body, { childList: true, subtree: true });
  }
  return () => current;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') initThemeIconEntry(window);
