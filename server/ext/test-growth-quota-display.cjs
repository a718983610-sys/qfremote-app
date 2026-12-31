'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const license = require('../../windows/license');
test('Windows preserves the explicit unlimited sentinel and defaults to 2+2', () => {
  assert.equal(license.parseMe({ ok: true }).slotsMobileMax, 2);
  const pro = license.parseMe({ ok: true, slots: { pc: 5, mobile: 7, pcMax: null, mobileMax: null } });
  assert.equal(pro.slotsPcMax, null);
  assert.equal(pro.slotsMobileMax, null);
});
test('Windows actual quota rendering shows unlimited instead of a standard fallback for Pro', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../windows/about.html'), 'utf8');
  const expression = source.split('\n').find(line => line.includes("getElementById('licSlots').textContent =") && line.includes('me.'));
  let text;
  const document = { getElementById() { return { set textContent(value) { text = value; } }; } };
  const pro = license.parseMe({ ok: true, entitlement: { proActive: true }, slots: { pc: 5, mobile: 7, pcMax: null, mobileMax: null } });
  vm.runInNewContext(expression, { document, me: pro });
  assert.match(text, /电脑 5.*不限.*移动设备 7.*不限/); // web verified display口径 (license-test I7) supersedes growth 手机 wording
});
test('the generated account-status page renders the server Pro quota as unlimited', async () => {
  const html = require('./license-pages').statusPageHtml();
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('var curUser='));
  const elements = new Map(), get = id => {
    if (!elements.has(id)) elements.set(id, { value: 'test', innerHTML: '', style: {} });
    return elements.get(id);
  };
  const document = { getElementById: get };
  vm.runInNewContext(script, { document, URLSearchParams, Date, console,
    fetch: async () => ({ json: async () => ({ ok: true, view: {
      planName: 'Pro', hasKey: false, slots: { pc: 5, mobile: 7, pcMax: null, mobileMax: null },
    } }) }),
  });
  get('qBtn').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(get('out').innerHTML, /电脑 5\/不限.*手机 7\/不限/);
});
test('Android pure Dart parser agrees with the same authoritative quota protocol', () => {
  const result = spawnSync(process.env.GROWTH_DART || 'dart',
    ['--enable-asserts', path.join(__dirname, '../../android-app/test/growth_quota_test.dart')],
    { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, String(result.error || '') + result.stdout + result.stderr);
  assert.match(result.stdout, /5 Android quota assertions passed/);
});
