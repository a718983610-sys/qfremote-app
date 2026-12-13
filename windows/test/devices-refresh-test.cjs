// Local renderer regression only. No Electron, network, real devices or IPC.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const html = readFileSync(join(__dirname, '..', 'devices.html'), 'utf8');
const waitForRender = () => new Promise(resolve => setImmediate(resolve));
function snapshot(online = true, id = 'fixture') {
  return { ok: true, model: { total: 1, onlineCount: Number(online),
    groups: [{ name: 'group', devices: [{ id, name: 'Fixture', online }] }] } };
}
function fixture(t) {
  const pending = [], opened = [], errors = [], events = {};
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', virtualConsole,
    beforeParse(w) {
      w.matchMedia = () => ({ matches: true });
      w.qfDevices = {
        list: () => new Promise(resolve => pending.push(resolve)),
        open: (id, name, mode) => opened.push([id, mode]),
        onReset: fn => { events.reset = fn; }, onClear: fn => { events.clear = fn; },
        onTheme: () => {}
      };
    }
  });
  t.after(() => { dom.window.close(); assert.deepEqual(errors, []); });
  const doc = dom.window.document;
  const get = id => doc.getElementById(id);
  const actions = Array.from(doc.querySelectorAll('.actions button'));
  assert.equal(actions.length, 3);
  const resolve = async result => {
    assert.ok(pending.length, 'missing pending list read');
    pending.shift()(result);
    await waitForRender();
  };
  return { doc, get, pending, opened, events, actions, resolve };
}

test('refresh invalidates previous online actions and ignores a second click', async t => {
  const {doc, get, pending, opened, actions, resolve} = fixture(t);
  await resolve(snapshot());
  doc.querySelector('.row').click();
  assert.ok(actions.every(b => !b.disabled));
  get('refreshBtn').click();
  actions.forEach(b => b.click());
  assert.deepEqual(opened, []);
  assert.ok(actions.every(b => b.disabled));
  assert.equal(get('count').textContent, '');
  assert.equal(get('groups').getAttribute('aria-busy'), 'true');
  assert.match(get('refreshBtn').textContent, /刷新中/);
  get('refreshBtn').click();
  assert.equal(pending.length, 1);
  await resolve(snapshot(false));
  assert.ok(doc.querySelector('.row.sel'));
  assert.ok(actions.every(b => b.disabled));
  assert.equal(get('groups').getAttribute('aria-busy'), 'false');
  assert.equal(get('refreshBtn').disabled, false);
  get('refreshBtn').click();
  await resolve(snapshot());
  actions.forEach(b => b.click());
  assert.deepEqual(opened, ['desktop', 'files', 'terminal'].map(mode => ['fixture', mode]));
});

test('superseded data cannot end refresh or repopulate after logout', async t => {
  const {doc, get, events, pending, resolve} = fixture(t);
  events.reset();
  assert.equal(pending.length, 2);
  await resolve(snapshot(true,'old'));
  assert.equal(doc.querySelector('.row'), null);
  assert.equal(get('refreshBtn').disabled, true);
  events.clear();
  assert.equal(get('groups').getAttribute('aria-busy'), 'false');
  assert.equal(get('refreshBtn').disabled, false);
  await resolve(snapshot(true,'late'));
  assert.equal(doc.querySelector('.row'), null);
  assert.equal(get('count').textContent, '');
  events.reset();
  await resolve({ok:false, reason:'offline'});
  assert.equal(get('refreshBtn').disabled, false);
  assert.equal(get('retryBtn').style.display, '');
  get('retryBtn').click();
  await resolve(snapshot(true,'new'));
  assert.equal(doc.querySelector('.row').dataset.nodeId, 'new');
  assert.equal(doc.querySelector('.row.sel'), null);
});

test('device actions retain their labels and precede long metadata', t => {
  const {doc, get, actions} = fixture(t);
  assert.deepEqual(actions.map(b => b.textContent.trim()), ['连接','文件管理','终端']);
  for (const b of [...actions, get('refreshBtn')]) assert.ok(b.querySelector('svg[aria-hidden="true"]'));
  const children = Array.from(get('detail').children);
  for (const key of ['dMeta', 'metrics']) {
    assert.ok(children.indexOf(doc.querySelector('.actions')) < children.indexOf(get(key)));
  }
});
