'use strict';
// Only render the local toolbar. No native process, device, transport or keyboard input.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const html = readFileSync(join(__dirname, '..', 'toolbar.html'), 'utf8');
const old = { state: 'ok', ok: true, at: '2026-12-13T08:10:00Z', detail: '启动时检测成功' };
const live = { state: 'bad', ok: false, at: '2026-12-13T08:11:00Z', detail: '最近一次检测超时' };
const flush = () => new Promise(done => setImmediate(done));

function fixture(t) {
  const calls = [], events = {}, initial = {}, timers = new Map();
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', err => calls.push(err.message));
  let id = 0;
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', virtualConsole,
    beforeParse(w) {
      w.requestAnimationFrame = () => 1;
      w.setTimeout = (fn, ms) => { timers.set(++id, {fn, ms}); return id; };
      w.clearTimeout = n => timers.delete(n);
      w.qfNav = new Proxy({
        getAutoLaunch: async () => false, getVersion: async () => '3.0.0',
        getUpdateState: async () => null,
        getUiState: () => new Promise(resolve => { initial.ui = resolve; }),
        getProbe: () => new Promise(resolve => { initial.probe = resolve; })
      }, {get(target, key) {
        if (key in target) return target[key];
        if (key.startsWith('on')) return handler => { events[key] = handler; };
        return () => calls.push(key);
      }});
    }
  });
  t.after(() => { dom.window.close(); assert.deepEqual(calls, []); });
  const el = name => dom.window.document.getElementById(name);
  const expanded = name => el(name).getAttribute('aria-expanded') === 'true';
  const fire = ms => {
    for (const [n, timer] of [...timers]) if (timer.ms === ms && timers.delete(n)) timer.fn();
  };
  events.onViewState('session', {title: 'Fixture', focus: true, inputHere: false});
  return { initial, events, el, expanded, fire };
}

test('both late startup reads yield to a live probe broadcast', async t => {
  const {initial, events, el} = fixture(t);
  events.onProbeState(live);
  initial.probe(old);
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器不可达');
  initial.ui({probe: old, zoomPercent: 100});
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器不可达');
  assert.match(el('probe').getAttribute('aria-label'), /检测超时/);
  assert.match(el('desktopNetwork').title, /不代表远端首帧/);
  events.onProbeState({...live, state:'checking'});
  assert.equal(el('desktopNetwork').textContent, '服务器检测中');
});

test('without a broadcast, a newer initial result survives an older snapshot', async t => {
  const {initial, el} = fixture(t);
  initial.ui({probe:live, zoomPercent:100});
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器不可达');
  initial.probe(old);
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器不可达');
});

test('checking reuses previous timestamp; earlier completed snapshot must not replace it', async t => {
  const {initial, el} = fixture(t);
  initial.probe({...old, state:'checking'});
  await flush();
  initial.ui({probe:old, zoomPercent:100});
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器检测中');
});

test('detail owns its reading time, then automatic collapse resumes', t => {
  const {events,el,expanded,fire} = fixture(t);
  el('desktopTools').click();
  el('probe').click();
  fire(2500);
  assert.ok(expanded('desktopTools') && expanded('probe'));
  events.onProbeState(live);
  assert.match(el('pdetail').textContent, /检测超时/);
  fire(6000);
  assert.ok(!expanded('probe') && expanded('desktopTools'));
  fire(2500);
  assert.equal(expanded('desktopTools'), false);
});

test('explicit collapse clears hidden detail and reopening starts clean', t => {
  const {el,expanded,fire} = fixture(t);
  el('desktopTools').click();
  el('probe').click();
  el('desktopTools').click();
  assert.ok(!expanded('probe') && !el('pdetail').classList.contains('show'));
  el('desktopTools').click();
  assert.equal(expanded('probe'), false);
  fire(2500);
  assert.equal(expanded('desktopTools'), false);
});

test('pinned toolbar, live display and local feedback remain independent', t => {
  const {el,events,expanded,fire} = fixture(t);
  el('desktopTools').click();
  el('desktopPinTools').click();
  el('probe').click();
  events.onShotFeedback({ok:true, text:'测试提示'});
  assert.equal(expanded('probe'), false);
  assert.ok(el('toast').classList.contains('show'));
  fire(4500); fire(6000); fire(2500);
  assert.ok(expanded('desktopTools'));
  assert.ok(!el('toast').classList.contains('show'));
  events.onViewState('devices',null);
  assert.ok(!expanded('desktopTools') && !expanded('probe'));
});
