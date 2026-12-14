'use strict';
// Local renderer fixtures only. No Electron IPC, production requests or keys.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM } = require('jsdom');
const html = readFileSync(join(__dirname, '..', 'license-gate.html'), 'utf8');
const base = (username = 'fixture-a', hasClaimBox = true) => ({
  username,
  copy: { title: 'Fixture', body: 'Fixture', hasClaimBox }
});
const flush = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t) {
  let render, finish;
  const calls = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(w) {
      w.qfGate = {
        getState: async () => base(),
        onState: fn => { render = fn; },
        claim: value => {
          calls.push(value);
          return new Promise(resolve => { finish = resolve; });
        }
      };
    }
  });
  t.after(() => dom.window.close());
  await flush();
  const d = dom.window.document, input = d.getElementById('claimInput');
  const button = d.getElementById('claimBtn'), out = d.getElementById('claimOut');
  return {
    calls, input, button, out, render,
    type(value) {
      input.value = value;
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    },
    composingEnter() {
      input.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
        key: 'Enter', isComposing: true, bubbles: true
      }));
    },
    async reply(value) { finish(value); await flush(); }
  };
}

test('same account claim receipt leaves edited draft intact', async t => {
  const f = await fixture(t);
  f.type('fixture-first');
  f.button.click();
  f.render(base()); // same claimant, new UI snapshot
  f.type('fixture-next');
  await f.reply({ ok: true, display: '已领取。' });
  assert.equal(f.out.textContent, '已领取。');
  assert.equal(f.input.value, 'fixture-next');
  assert.equal(f.button.disabled, false);
  assert.deepEqual(f.calls, ['fixture-first']);
});

test('account or claim panel change drops prior reply and draft', async t => {
  const f = await fixture(t);
  f.type('fixture-old');
  f.button.click();
  f.render(base('fixture-b', false));
  assert.equal(f.input.value, '');
  f.render(base('fixture-a')); // same text identity cannot reopen the old epoch
  f.type('fixture-new');
  await f.reply({ ok: true, display: '不属于当前回执' });
  assert.equal(f.input.value, 'fixture-new');
  assert.equal(f.out.textContent, '');
  assert.equal(f.button.disabled, false);
});

test('malformed receipt neither reports success nor discards input', async t => {
  const f = await fixture(t);
  f.type('fixture-input');
  f.button.click();
  await f.reply({ ok: 'true', display: '伪成功' });
  assert.equal(f.input.value, 'fixture-input');
  assert.equal(f.out.textContent, '领取结果未确认，请重新检查状态。');
  assert.equal(f.button.disabled, false);
});

test('input method confirmation Enter does not submit a claim', async t => {
  const f = await fixture(t);
  f.type('fixture-input');
  f.composingEnter();
  assert.deepEqual(f.calls, []);
});

test('confirmed success still clears the unchanged submitted input', async t => {
  const f = await fixture(t);
  f.type('fixture-input');
  f.button.click();
  await f.reply({ ok: true, display: '已领取。' });
  assert.equal(f.input.value, '');
  assert.equal(f.out.textContent, '已领取。');
  assert.equal(f.button.disabled, false);
});
