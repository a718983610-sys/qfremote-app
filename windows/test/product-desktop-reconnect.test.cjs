'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'product-desktop.js'), 'utf8');

function createHarness(initialDevices, overrides = {}) {
  const winListeners = new Map();
  const docListeners = new Map();
  const elements = new Map();
  let onLine = true;
  let hidden = false;
  let visibilityState = 'visible';
  let resetHandler = null;
  let activeElement = null;

  function makeEl(id, tag = 'div') {
    const elListeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    const el = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      textContent: '',
      value: '',
      defaultValue: '',
      dir: '',
      type: '',
      readOnly: false,
      open: false,
      width: 1,
      height: 1,
      dataset: {},
      children: [],
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        contains: c => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.has(k) ? attrs.get(k) : null,
      removeAttribute: k => attrs.delete(k),
      addEventListener: (ev, fn) => {
        if (!elListeners.has(ev)) elListeners.set(ev, []);
        elListeners.get(ev).push(fn);
      },
      dispatchEvent: (ev) => {
        const list = elListeners.get(ev.type || ev) || [];
        for (const fn of list) fn(ev);
      },
      click: () => {
        const list = elListeners.get('click') || [];
        for (const fn of list) fn({ button: 0 });
      },
      focus: () => { activeElement = el; },
      select: () => {},
      append: (...nodes) => el.children.push(...nodes),
      replaceChildren: (...nodes) => { el.children = [...nodes]; },
      contains: node => el === node || el.children.some(c => c && typeof c.contains === 'function' && c.contains(node)),
      querySelector: () => null,
      querySelectorAll: () => [],
      getContext: () => ({ putImageData: () => {} }),
    };
    return el;
  }

  for (const id of [
    'panel', 'status', 'detail', 'devices', 'jump-to-next', 'directory-top',
    'directory-page-count', 'stop-directory-wait', 'refresh', 'next', 'stop',
    'view-target', 'bridge-help', 'first-device-help', 'directory-version-help',
    'offline-network-guide', 'official-feedback', 'installed-version-check',
    'installed-version-status', 'installed-version-copy', 'installed-version-select',
    'installed-version-navigation', 'installed-version-dismiss', 'installed-version-close'
  ]) {
    elements.set(id, makeEl(id));
  }
  const canvas = makeEl('canvas', 'canvas');
  const body = makeEl('body', 'body');
  activeElement = body;

  const calls = { list: 0, view: [], stop: 0 };
  let currentListResponse = { state: 'directory', more: false, devices: initialDevices };
  let viewResponder = async (slot) => {
    const dev = Array.isArray(currentListResponse?.devices)
      ? currentListResponse.devices.find(d => d && d.slot === slot)
      : null;
    return {
      state: 'frame',
      width: 2,
      height: 2,
      pixels: new Uint8Array(16),
      turn: 1,
      id: dev ? dev.id : 'dev-1',
    };
  };

  const api = {
    list: async () => {
      calls.list++;
      if (overrides.list) return overrides.list(calls.list);
      return currentListResponse;
    },
    view: async (slot) => {
      calls.view.push(slot);
      return viewResponder(slot);
    },
    pull: () => new Promise(() => {}),
    stop: async () => { calls.stop++; return { state: 'stopped' }; },
    onReset: (fn) => { resetHandler = fn; },
    ...overrides.api,
  };

  const timers = [];
  let timerId = 1;
  const fakeSetTimeout = (fn, ms) => {
    const id = timerId++;
    timers.push({ id, fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const t = timers.find(x => x.id === id);
    if (t) t.cleared = true;
  };

  const windowObj = {
    qfrProduct: api,
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    dispatchEvent: (ev) => {
      const name = typeof ev === 'string' ? ev : ev.type;
      for (const fn of (winListeners.get(name) || [])) fn(typeof ev === 'string' ? { type: ev } : ev);
    },
  };

  const documentObj = {
    documentElement: { dataset: {} },
    body,
    get hidden() { return hidden; },
    get visibilityState() { return visibilityState; },
    get activeElement() { return activeElement; },
    getElementById: id => elements.get(id) || null,
    querySelector: sel => sel === 'canvas' ? canvas : null,
    querySelectorAll: () => [],
    createElement: tag => makeEl('el-' + Math.random().toString(36).slice(2, 6), tag),
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
  };

  const navigatorObj = {
    get onLine() { return onLine; },
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    navigator: navigatorObj,
    console,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    requestAnimationFrame: fn => { fn(); return 1; },
    matchMedia: windowObj.matchMedia,
    MutationObserver: class MutationObserver { observe() {} disconnect() {} },
    ImageData: class ImageData { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; } },
    Uint8Array,
    Uint8ClampedArray,
    AbortController,
    Promise,
    Symbol,
    Set,
    Map,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Error,
  };
  vm.runInNewContext(SOURCE, sandbox, { filename: 'product-desktop.js' });

  const flushMicrotasks = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };

  async function runNextTimer() {
    const t = timers.find(x => !x.cleared);
    if (!t) return false;
    t.cleared = true;
    t.fn();
    await flushMicrotasks();
    return true;
  }

  function setOnline(v) {
    onLine = v;
    windowObj.dispatchEvent(v ? 'online' : 'offline');
  }

  function setVisibility(isVisible) {
    hidden = !isVisible;
    visibilityState = isVisible ? 'visible' : 'hidden';
    for (const fn of (docListeners.get('visibilitychange') || [])) fn({ type: 'visibilitychange' });
  }

  function clickDeviceRow(index = 0) {
    const li = elements.get('devices').children[index];
    assert.ok(li, 'device row should exist');
    const btn = li.children.find(c => c.tagName === 'BUTTON');
    assert.ok(btn, 'device view button should exist');
    btn.click();
  }

  return {
    elements,
    calls,
    timers,
    flushMicrotasks,
    runNextTimer,
    setOnline,
    setVisibility,
    clickDeviceRow,
    setListResponse: r => { currentListResponse = r; },
    triggerReset: reason => resetHandler && resetHandler(reason),
  };
}

const DEV_A = { id: 'dev-A', name: '主力机A', platform: 'Windows', slot: 'slot-A', available: true, online: true, busy: false };
const DEV_B = { id: 'dev-B', name: '备用机B', platform: 'Windows', slot: 'slot-B', available: true, online: true, busy: false };

test('1. 真恢复：掉线后页面可见且锁定设备在线，受控退避后成功重连该锁定设备', async () => {
  const h = createHarness([DEV_A, DEV_B]);
  await h.flushMicrotasks();
  h.clickDeviceRow(0);
  await h.flushMicrotasks();
  assert.deepEqual(h.calls.view, ['slot-A']);

  h.setOnline(false);
  await h.flushMicrotasks();
  h.setListResponse({
    state: 'directory',
    more: false,
    devices: [
      DEV_B,
      { ...DEV_A, slot: 'slot-A-new' },
    ],
  });
  h.setOnline(true);
  await h.flushMicrotasks();
  assert.equal(h.calls.view.length, 1, 'should wait for backoff delay before reconnecting');
  assert.equal(await h.runNextTimer(), true);
  assert.deepEqual(h.calls.view, ['slot-A', 'slot-A-new'], 'must reconnect strictly to locked dev-A');
});

test('2. 退避耗尽：连续 3 次重连失败后停止重试并提示手动刷新', async () => {
  let attempt = 0;
  const h = createHarness([DEV_A], {
    list: async (n) => {
      if (n === 1) return { state: 'directory', more: false, devices: [DEV_A] };
      attempt++;
      return { state: 'unavailable' };
    },
  });
  await h.flushMicrotasks();
  h.clickDeviceRow(0);
  await h.flushMicrotasks();

  h.setOnline(false);
  await h.flushMicrotasks();
  h.setOnline(true);
  await h.flushMicrotasks();

  assert.equal(await h.runNextTimer(), true);
  assert.equal(await h.runNextTimer(), true);
  assert.equal(await h.runNextTimer(), true);
  assert.equal(await h.runNextTimer(), false, 'no 4th retry after backoff exhaustion');
  assert.equal(attempt, 3);
  assert.match(h.elements.get('status').textContent, /自动重连未成功/);
  assert.equal(h.elements.get('refresh').disabled, false);
});

test('3. 页面隐藏不重连：hidden 时 online 不触发重连，visibilitychange 回到 visible 后才受控重连', async () => {
  const h = createHarness([DEV_A]);
  await h.flushMicrotasks();
  h.clickDeviceRow(0);
  await h.flushMicrotasks();

  h.setOnline(false);
  await h.flushMicrotasks();
  h.setVisibility(false);
  h.setOnline(true);
  await h.flushMicrotasks();

  assert.equal(await h.runNextTimer(), false, 'must NOT schedule reconnect timer while hidden');
  assert.equal(h.calls.list, 1, 'must NOT call api.list while hidden');
  assert.match(h.elements.get('status').textContent, /等待页面回到前台/);

  h.setVisibility(true);
  await h.flushMicrotasks();
  assert.equal(await h.runNextTimer(), true);
  assert.equal(h.calls.list, 2);
  assert.deepEqual(h.calls.view, ['slot-A', 'slot-A']);
});

test('4. 目标被撤权/防误开错设备：锁定设备被撤权或不存在时中止重连，绝不自动打开其他已授权设备', async () => {
  const h = createHarness([DEV_A, DEV_B]);
  await h.flushMicrotasks();
  h.clickDeviceRow(0);
  await h.flushMicrotasks();
  assert.deepEqual(h.calls.view, ['slot-A']);

  h.setOnline(false);
  await h.flushMicrotasks();
  h.setListResponse({
    state: 'directory',
    more: false,
    devices: [
      { ...DEV_B, slot: 'slot-A' },
      { ...DEV_A, available: false },
    ],
  });
  h.setOnline(true);
  await h.flushMicrotasks();
  assert.equal(await h.runNextTimer(), true);
  assert.deepEqual(h.calls.view, ['slot-A'], 'MUST NOT open DEV_B even if slot-A was reused');
  assert.match(h.elements.get('status').textContent, /已不可用或已撤销授权/);
  assert.equal(await h.runNextTimer(), false, 'must stop retrying after revocation');
});

test('5. 设备列表为空或格式异常兜底：null/非数组/缺字段元素不崩溃且不开错设备', async () => {
  for (const badDevices of [null, undefined, 'not-an-array', { bad: 1 }, [], [null, 123, {}, { id: '' }]]) {
    const h = createHarness([DEV_A]);
    await h.flushMicrotasks();
    h.clickDeviceRow(0);
    await h.flushMicrotasks();

    h.setOnline(false);
    await h.flushMicrotasks();
    h.setListResponse({ state: 'directory', more: false, devices: badDevices });
    h.setOnline(true);
    await h.flushMicrotasks();
    assert.equal(await h.runNextTimer(), true);
    assert.deepEqual(h.calls.view, ['slot-A'], 'must not open any device on malformed list');
    assert.match(h.elements.get('status').textContent, /已不可用或已撤销授权/);
  }
});

test('6. 手动断开与退出登录：手动 stop 或 onReset(unavailable/logout) 后掉线再上线绝不自动重连', async () => {
  const h1 = createHarness([DEV_A]);
  await h1.flushMicrotasks();
  h1.clickDeviceRow(0);
  await h1.flushMicrotasks();
  h1.elements.get('stop').click();
  await h1.flushMicrotasks();

  h1.setOnline(false);
  await h1.flushMicrotasks();
  h1.setOnline(true);
  await h1.flushMicrotasks();
  assert.equal(await h1.runNextTimer(), false, 'no reconnect after manual disconnect');
  assert.deepEqual(h1.calls.view, ['slot-A']);

  const h2 = createHarness([DEV_A]);
  await h2.flushMicrotasks();
  h2.clickDeviceRow(0);
  await h2.flushMicrotasks();
  h2.triggerReset('unavailable');
  await h2.flushMicrotasks();

  h2.setOnline(false);
  await h2.flushMicrotasks();
  h2.setOnline(true);
  await h2.flushMicrotasks();
  assert.equal(await h2.runNextTimer(), false, 'no reconnect after sign-out/unavailable');
  assert.deepEqual(h2.calls.view, ['slot-A']);
});

test('7. 连续两次 offline 回归：双 offline 不清空重连目标，恢复后仍锁定原设备', async () => {
  const h = createHarness([DEV_A, DEV_B]);
  await h.flushMicrotasks();
  h.clickDeviceRow(0);
  await h.flushMicrotasks();
  assert.deepEqual(h.calls.view, ['slot-A']);

  // 连续触发两次 offline（模拟真实浏览器/网卡抖动双 offline 事件）
  h.setOnline(false);
  await h.flushMicrotasks();
  h.setOnline(false);
  await h.flushMicrotasks();

  h.setOnline(true);
  await h.flushMicrotasks();
  assert.equal(await h.runNextTimer(), true, 'must schedule reconnect after double offline');
  assert.equal(h.calls.list, 2, 'must refresh directory once on recovery');
  await h.flushMicrotasks();
  assert.deepEqual(h.calls.view, ['slot-A', 'slot-A'], 'must reconnect locked DEV_A without clearing target');
  assert.match(h.elements.get('status').textContent, /正在只读查看/);
});
