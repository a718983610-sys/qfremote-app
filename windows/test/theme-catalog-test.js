'use strict';
const assert = require('node:assert');
const { THEME_CATALOG, resolveTheme } = require('../theme-catalog');
assert.ok(THEME_CATALOG.filter(t => t.tier === 'normal').length >= 3);
assert.ok(THEME_CATALOG.some(t => t.id === 'pro-black-gold' && t.mode === 'dark'));
assert.strictEqual(resolveTheme('paper').mode, 'light');
assert.strictEqual(resolveTheme('unknown').id, 'classic');
console.log('theme-catalog PASS');
