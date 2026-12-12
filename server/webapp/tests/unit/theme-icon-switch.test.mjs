import assert from 'node:assert/strict';
import { resolveThemeIcon, themeIconTransition, THEME_ICONS } from '../../theme-icon-switch.mjs';

const now = 1_800_000_000_000;
assert.equal(resolveThemeIcon(null, now), THEME_ICONS.standard);
assert.equal(resolveThemeIcon(undefined, now), THEME_ICONS.standard);
assert.equal(resolveThemeIcon({}, now), THEME_ICONS.standard);
assert.equal(resolveThemeIcon({ proActive: true }, now), THEME_ICONS.pro);
assert.equal(resolveThemeIcon({ proActive: true, proUntil: now + 1 }, now), THEME_ICONS.pro);
assert.equal(resolveThemeIcon({ proActive: true, proUntil: now }, now), THEME_ICONS.standard);
assert.equal(resolveThemeIcon({ proActive: true, proUntil: now - 1 }, now), THEME_ICONS.standard);
assert.equal(resolveThemeIcon({ proActive: false, proUntil: now + 9999 }, now), THEME_ICONS.standard);
assert.equal(themeIconTransition(null, { proActive: true }, now).changed, true);
assert.equal(themeIconTransition({ proActive: true }, null, now).changed, true);
assert.equal(themeIconTransition(null, null, now).changed, false);
console.log('theme-icon-switch: all assertions passed');
