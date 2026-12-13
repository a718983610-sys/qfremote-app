import test from 'node:test';
import assert from 'node:assert/strict';
import { initThemeIconEntry } from '../../theme-icon-entry.mjs';

test('visible expiry, renewal and account switch use only the latest grant', t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10_000});
  const doc=new EventTarget(), win=new EventTarget();
  let palette; doc.documentElement={setAttribute(_,value){palette=value;}};
  Object.assign(win,{document:doc,setTimeout,clearTimeout});
  const grant=(end)=>win.dispatchEvent(new CustomEvent('qf:entitlement',{detail:end?{proActive:true,proUntil:end}:null}));
  initThemeIconEntry(win);
  assert.equal(palette,'standard');
  grant(10_100);assert.equal(palette,'pro');
  t.mock.timers.tick(100);assert.equal(palette,'standard');
  grant(10_200);grant(10_350);t.mock.timers.tick(100);assert.equal(palette,'pro');
  t.mock.timers.tick(150);assert.equal(palette,'standard');
  grant(10_900);grant(null);t.mock.timers.tick(600);assert.equal(palette,'standard');
});
