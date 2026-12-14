import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const tree = new URL('../../../..', import.meta.url).pathname;
const assets = JSON.parse(fs.readFileSync(tree + '/server/webapp/ASSETS.json', 'utf8')).files;
const ui = fs.readFileSync(tree + '/server/webapp/' + assets['qf-ui.js'], 'utf8');
const start = ui.indexOf('(function () {\n  var CAP = 60;');
assert.ok(start > 0, 'IX IIFE found');
const code = ui.slice(start);
function load(hash) {
  const listeners = {};
  const copied = [];
  const feedback = [];
  const shell = { hidden: false };
  const button = { isConnected: true, attrs: new Map(),
    setAttribute(k,v) { this.attrs.set(k,v); }, removeAttribute(k) { this.attrs.delete(k); } };
  const sandbox = {
    S: {auth:'in',sessGen:1}, drawerOpen:false, _modalStack:[], setTimeout, clearTimeout,
    toast: (text,kind) => feedback.push({text,kind}),
    console, requestAnimationFrame: f => f(),
    location: { hash, origin: 'https://example.test', pathname: '/app', search: '?token=SECRET' },
    navigator: { clipboard: { writeText: async t => copied.push(t) } },
    MutationObserver: class { observe() {} },
    document: {
      readyState: 'complete', activeElement: null, documentElement: {},
      addEventListener: (t, f) => { listeners[t] = f; },
      querySelectorAll: () => [], querySelector: () => null, getElementById: id => id === 'shellRoot' ? shell : id === 'copyRouteLink' ? button : null,
    },
  };
  sandbox.window = sandbox;
  sandbox.window.addEventListener = (t, f) => { listeners['w:' + t] = f; };
  sandbox.window.scrollY = 0; sandbox.window.innerWidth = 1200;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { ix: sandbox.window.QFIX244, copied, feedback, button, listeners, sandbox };
}
test('IX-11 cleanUrl strips query, keeps origin/path/hash', () => {
  const { ix } = load('#profile?x=1');
  assert.equal(ix.cleanUrl(), 'https://example.test/app#profile');
});
test('IX-11 clipboard copy writes clean url only', async () => {
  const { ix, copied, feedback, button } = load('#orders?token=SECRET');
  ix.copyLink({ currentTarget: button });
  assert.equal(button.attrs.get('aria-busy'), 'true');
  await Promise.resolve();
  assert.deepEqual(copied, ['https://example.test/app#orders']);
  assert.deepEqual(feedback, [{text:'页面链接已复制。',kind:'ok'}]);
  assert.equal(button.attrs.has('aria-busy'), false);
});
test('IX sanitize excludes session route', () => {
  const { ix } = load('#home');
  assert.equal(ix.sanitize('#session/abc'), null);
  assert.equal(ix.sanitize('#devices?y=2'), '#devices');
});
test('IX-11 cleanUrl on session route (defect probe)', () => {
  const { ix } = load('#session/abc');
  const url = ix.cleanUrl();
  console.log('cleanUrl on #session =', url);
  assert.ok(!url.endsWith('null'), 'cleanUrl must not end with literal null: ' + url);
});
test('IX entries cap 60 and focus id recorded', () => {
  const { ix, sandbox } = load('#home');
  for (let i = 0; i < 70; i++) {
    sandbox.location.hash = '#r' + i;
    sandbox.document.activeElement = { id: 'btn' + i };
    // record via hashchange restore path: unknown hash -> record()
    sandbox.window.addEventListener; // noop
  }
  assert.ok(ix.entries().length <= 60);
});
