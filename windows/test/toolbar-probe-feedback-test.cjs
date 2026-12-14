'use strict';
// Only render the local toolbar. No native process, device, transport or keyboard input.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const html = readFileSync(join(__dirname, '..', 'toolbar.html'), 'utf8');
const old = { state: 'ok', ok: true, at: '2026-12-13T08:10:00.000Z', ms: 9, detail: '服务器响应正常（HTTP 200）' };
const live = { state: 'bad', ok: false, at: '2026-12-13T08:11:00.000Z', ms: 6000, detail: '无法连接：连接超时' };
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
  assert.equal(el('desktopNetwork').textContent, '服务器检测未通过');
  initial.ui({probe: old, zoomPercent: 100});
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器检测未通过');
  assert.match(el('probe').getAttribute('aria-label'), /检测超时/);
  assert.match(el('desktopNetwork').title, /不代表远端首帧/);
  events.onProbeState({...live, state:'checking', ms:null, detail:'检测中…'});
  assert.equal(el('desktopNetwork').textContent, '服务器检测中');
});

test('without a broadcast, a newer initial result survives an older snapshot', async t => {
  const {initial, el} = fixture(t);
  initial.ui({probe:live, zoomPercent:100});
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器检测未通过');
  initial.probe(old);
  await flush();
  assert.equal(el('desktopNetwork').textContent, '服务器检测未通过');
});

test('checking reuses previous timestamp; earlier completed snapshot must not replace it', async t => {
  const {initial, el} = fixture(t);
  initial.probe({...old, state:'checking', ms:null, detail:'检测中…'});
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

// Match the producer in main.js/runProbe: ISO time, elapsed milliseconds and explicit state.
const passed = {state:'ok', ok:true, at:'2026-12-13T08:12:00.000Z', ms:20, detail:'服务器响应正常（HTTP 200）'};
const failed = {state:'bad', ok:false, at:'2026-12-13T08:13:00.000Z', ms:31, detail:'服务器异常（HTTP 503）'};

test('a failed HTTP check is not an offline verdict, and raw transport errors stay local', t => {
  const {events, el} = fixture(t);
  el('desktopTools').click();
  el('probe').click();
  for (const [detail, expected] of [
    [failed.detail, /HTTP 503/], ['服务器异常（HTTP 302）', /HTTP 302/],
    ['无法连接：连接超时', /检测超时/], ['无法连接：example.internal', /未取得响应/]
  ]) {
    events.onProbeState({...failed, detail});
    assert.equal(el('desktopNetwork').textContent, '服务器检测未通过');
    const text = el('probe').getAttribute('aria-label');
    assert.ok(el('probe').classList.contains('bad'));
    assert.match(text, expected);
    assert.match(text, /31 毫秒/);
    assert.equal(el('pdetail').textContent, text);
    assert.ok(el('desktopNetwork').title.startsWith(text) && el('probe').title.startsWith(text));
    assert.doesNotMatch(text, /不可达|离线|example\.internal/);
  }
});

test('contradictory, stale and malformed broadcasts clear the previous green state', t => {
  const {events, el} = fixture(t);
  el('desktopTools').click();
  el('probe').click();
  for (const invalid of [
    {...passed, ok:false}, {...passed, ok:'true'}, {...passed, stale:true}, {...passed, error:'error'},
    {...passed, ms:-1}, {...passed, ms:0.5}, {...passed, ms:null}, {...passed, at:'invalid'},
    {...passed, at:'2026-02-30T00:00:00.000Z'}, {...passed, detail:failed.detail},
    {...failed, detail:passed.detail}, {...failed, detail:'服务器异常（HTTP 200）'},
    {...failed, detail:null}, {...failed, state:'error'}, {}, null
  ]) {
    events.onProbeState(passed);
    assert.ok(el('probe').classList.contains('ok'));
    events.onProbeState(invalid);
    assert.ok(!el('probe').matches('.ok,.bad'));
    assert.match(el('desktopNetwork').textContent, /未确认/);
    assert.match(el('pdetail').textContent, /未确认/);
    assert.doesNotMatch(el('probe').title, /200|通过|NaN|undefined/);
  }
});

test('no live probe is not a green light; malformed startup times cannot outrank a valid snapshot', async t => {
  const {initial, el} = fixture(t);
  initial.probe({...passed, at:'zzz'});
  await flush();
  assert.match(el('probe').getAttribute('aria-label'), /未确认/);
  initial.ui({zoomPercent:100, probe:passed});
  await flush();
  assert.match(el('probe').title, /检测通过.*HTTP 200.*20 毫秒/);
  assert.ok(el('probe').classList.contains('ok'));
});

test('a missing live result cannot be overwritten by either delayed initial snapshot', async t => {
  const {initial, events, el} = fixture(t);
  events.onProbeState(null);
  initial.probe(passed);
  initial.ui({zoomPercent:100, probe:passed});
  await flush();
  assert.ok(!el('probe').matches('.ok,.bad'));
  assert.match(el('probe').getAttribute('aria-label'), /未确认/);
  events.onProbeState(passed);
  assert.equal(el('desktopNetwork').textContent, '服务器检测通过');
});

test('the first idle state and a running check do not report an old success or failure', t => {
  const {events, el} = fixture(t);
  events.onProbeState({state:'checking', ok:null, at:null, ms:null, detail:'尚未检测'});
  assert.equal(el('desktopNetwork').textContent, '服务器尚未检测');
  for (const p of [passed, failed]) {
    events.onProbeState(p);
    events.onProbeState({...p, state:'checking', ms:null, detail:'检测中…'});
    assert.ok(!el('probe').matches('.ok,.bad'));
    assert.equal(el('probe').getAttribute('aria-label'), '服务器检测中');
  }
});
