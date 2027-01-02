// Pro/standard theme icon switching (pure logic, no entitlement source).
// Rule (owner, 2026-12-06): Pro active -> Pro black-gold icon;
// Pro expired/inactive/unknown -> standard black-white icon (safe downgrade).
// Core ring+dot artwork is never modified here; only asset selection.
export const THEME_ICONS = Object.freeze({
  standard: Object.freeze({
    full: 'assets/theme/icon-standard-1024.png',
    core: 'assets/theme/icon-standard-core-1024.png',
    favicon: 'favicon-6039b948.ico',
  }),
  pro: Object.freeze({
    full: 'assets/theme/icon-pro-1024.png',
    core: 'assets/theme/icon-pro-core-1024.png',
    favicon: 'favicon-pro.ico',
  }),
});

// entitlement: { proActive?: boolean, proUntil?: number } | null | undefined
// now: epoch ms. Unknown/missing entitlement downgrades to standard.
export function resolveThemeIcon(entitlement, now = Date.now()) {
  const active = !!entitlement && entitlement.proActive === true &&
    (entitlement.proUntil == null || Number(entitlement.proUntil) > now);
  return active ? THEME_ICONS.pro : THEME_ICONS.standard;
}

export function themeIconTransition(prevEntitlement, nextEntitlement, now = Date.now()) {
  const from = resolveThemeIcon(prevEntitlement, now);
  const to = resolveThemeIcon(nextEntitlement, now);
  return { changed: from !== to, from, to };
}
