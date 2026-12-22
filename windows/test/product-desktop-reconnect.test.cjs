'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeElement(id = '') {
  const listeners = new Map();
  return {
    id,
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    autocomplete: '',
    dataset: {},
    width: 1,
    height: 1,
    children: [],
    setAttribute() {},
    focus() {},
    click() { if (typeof this.onclick === 'function') this.onclick(); },
    replaceChildren(...nodes) { this.children = nodes; },
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch(ev, arg) {
      for (const fn of listeners.get(ev) || []) fn(arg);
    },
    getContext() { return { putImageData() {} }; }
  };
}

function bootDesktop(apiOverrides = {}) {
  const ids = ['panel', 'status', 'detail', 'devices', 'refresh', 'next', 'stop',
    'welcome', 'workspace', 'submit', 'switch', 'auth-message', 'form-title',
    'account', 'password', 'logout', 'feedback', 'feedback-note'];
  const elements = new Map(ids.map(id => [id, makeElement(id)]));
  const canvas = makeElement('canvas');
  const mode = makeElement('mode');
  const modeNote = makeElement('modeNote');
  const winListeners = new Map();
  const timers = [];
  let timerSeq = 1;
  let online = true;
  let resetHandler = null;

  const calls = { list: 0, view: [], stop: 0, logout: 0 };
  const api = {
    async list() { calls.list++; return { state: 'directory', devices: [{ id: 'dev-1', name: 'Office PC', slot: 'slot-1' }], more: false }; },
    async next() { return { state: 'directory', devices: [], more: false }; },
    async view(slot) { calls.view.push(slot); return { state: 'ended' }; },
    async resume() { return { state: 'ended' }; },
    async pull() { return { state: 'ended' }; },
    async stop() { calls.stop++; return { state: 'stopped' }; },
    async login() { return true; },
    logout() { calls.logout++; },
    onReset(fn) { resetHandler = fn; },
    ...apiOverrides
  };

  const sandbox = {
    window: {
      qfrProduct: api,
      addEventListener(ev, fn) {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(fn);
      }
    },
    document: {
      documentElement: { dataset: {} },
      getElementById: id => elements.get(id) || null,
      querySelector: sel => sel === 'canvas' ? canvas : sel === 'header .tag' ? mode : sel === '.foot span' ? modeNote : null,
      createElement: tag => makeElement(tag)
    },
    navigator: { get onLine() { return online; } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: fn => { fn(); return 1; },
    setTimeout(fn, ms) {
      const id = timerSeq++;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = timers.find(x => x.id === id);
      if (t) t.cleared = true;
    },
    Uint8Array, Uint8ClampedArray, ImageData: function() {}, Number, Boolean, Error, Promise
  };

  const src = fs.readFileSync(path.join(__dirname, '..', 'product-desktop.js'), 'utf8');
  vm.runInNewContext(src, sandbox, { filename: 'product-desktop.js' });

  async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  }
  async function runPendingTimers() {
    const pending = timers.splice(0, timers.length);
    for (const t of pending) {
      if (!t.cleared) t.fn();
    }
    await flushMicrotasks();
  }
  function fireWindow(ev) {
    for (const fn of winListeners.get(ev) || []) fn();
  }
  async function signInUser() {
    elements.get('account').value = 'user01';
    elements.get('password').value = 'Password#2026';
    elements.get('submit').click();
    await flushMicrotasks();
  }

  return {
    elements, calls, fireWindow, signInUser, runPendingTimers, flushMicrotasks,
    setOnline(v) { online = v; },
    triggerReset(reason) { if (resetHandler) resetHandler(reason); }
  };
}

test('offline -> online triggers automatic reconnect recovery when signed in', async () => {
  const app = bootDesktop();
  await app.signInUser();
  assert.equal(app.calls.list, 1);

  app.setOnline(false);
  app.fireWindow('offline');
  assert.equal(app.calls.stop, 1);

  app.setOnline(true);
  app.fireWindow('online');
  await app.runPendingTimers();

  assert.equal(app.calls.list, 2);
  assert.match(app.elements.get('detail').textContent, /自动刷新/);
});

test('manual disconnect does NOT auto-reconnect after offline -> online', async () => {
  const app = bootDesktop();
  await app.signInUser();
  const listBefore = app.calls.list;

  // Manual stop
  app.elements.get('stop').dispatch('click');
  await app.flushMicrotasks();

  app.setOnline(false);
  app.fireWindow('offline');
  app.setOnline(true);
  app.fireWindow('online');
  await app.runPendingTimers();

  assert.equal(app.calls.list, listBefore);
});

test('revoked (unavailable) or logged-out state does NOT auto-reconnect on online', async () => {
  // Case A: logout
  const app1 = bootDesktop();
  await app1.signInUser();
  const before1 = app1.calls.list;
  app1.elements.get('logout').click();
  app1.setOnline(false);
  app1.fireWindow('offline');
  app1.setOnline(true);
  app1.fireWindow('online');
  await app1.runPendingTimers();
  assert.equal(app1.calls.list, before1);

  // Case B: revoked / unavailable reset while offline
  const app2 = bootDesktop();
  await app2.signInUser();
  const before2 = app2.calls.list;
  app2.setOnline(false);
  app2.fireWindow('offline');
  app2.triggerReset('unavailable');
  app2.setOnline(true);
  app2.fireWindow('online');
  await app2.runPendingTimers();
  assert.equal(app2.calls.list, before2);
});

test('duplicate rapid online events are deduplicated into a single reconnect attempt', async () => {
  const app = bootDesktop();
  await app.signInUser();
  const before = app.calls.list;

  app.setOnline(false);
  app.fireWindow('offline');

  app.setOnline(true);
  app.fireWindow('online');
  app.fireWindow('online');
  app.fireWindow('online');
  await app.runPendingTimers();

  assert.equal(app.calls.list, before + 1);
});
