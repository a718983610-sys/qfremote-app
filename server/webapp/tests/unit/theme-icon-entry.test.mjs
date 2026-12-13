import assert from 'node:assert/strict';
import { entitlementFromBoot, applyThemeIcon, initThemeIconEntry } from '../../theme-icon-entry.mjs';
assert.equal(entitlementFromBoot(null), null);
assert.equal(entitlementFromBoot({}), null);
assert.deepEqual(entitlementFromBoot({entitlement:{proActive:true,proUntil:9}}), {proActive:true,proUntil:9});
assert.deepEqual(entitlementFromBoot({entitlement:{proActive:'yes'}}), {proActive:false,proUntil:null});
function fakeDoc(){ const attrs={}; const link={a:{},setAttribute(k,v){this.a[k]=v}}; const img={a:{'data-theme-icon':'core'},getAttribute(k){return this.a[k]},setAttribute(k,v){this.a[k]=v}};
 return {documentElement:{setAttribute(k,v){attrs[k]=v}},attrs,link,img,querySelector:()=>link,querySelectorAll:()=>[img]}; }
let d=fakeDoc(); applyThemeIcon(d,null,1000);
assert.equal(d.attrs['data-pro-icon'],'standard'); assert.match(d.link.a.href,/icon-standard/); assert.match(d.img.a.src,/standard-core/);
d=fakeDoc(); applyThemeIcon(d,{proActive:true,proUntil:2000},1000);
assert.equal(d.attrs['data-pro-icon'],'pro'); assert.match(d.link.a.href,/icon-pro-1024/); assert.match(d.img.a.src,/pro-core/);
d=fakeDoc(); applyThemeIcon(d,{proActive:true,proUntil:500},1000);
assert.equal(d.attrs['data-pro-icon'],'standard');
// Simulate the delay actually elapsing rather than invoking a callback early.
const realNow = Date.now;
try {
  let now = 1000000, next, update;
  Date.now = () => now;
  const doc = fakeDoc();
  const win = {
    document: doc,
    __QF_BOOT__: { entitlement: {proActive: true, proUntil: now + 1000} },
    addEventListener(name, cb) { if (name === 'qf:entitlement') update = cb; },
    setTimeout(cb, delay) { next = { cb, delay }; return 1; },
    clearTimeout() { next = null; }
  };
  initThemeIconEntry(win);
  assert.equal(doc.attrs['data-pro-icon'], 'pro');
  now += next.delay; next.cb();
  assert.equal(doc.attrs['data-pro-icon'], 'standard');
  const until = now + 30 * 86400000;
  update({ detail: {proActive: true, proUntil: until} });
  assert.equal(next.delay, 2147483647);
  now += next.delay; next.cb();
  assert.equal(doc.attrs['data-pro-icon'], 'pro');
  assert.equal(next.delay, until - now + 50);
  const stale = next;
  update({ detail: {proActive: true, proUntil: until + 86400000} });
  now += stale.delay; stale.cb();
  assert.equal(doc.attrs['data-pro-icon'], 'pro');
  now = until + 86400000 + 50; next.cb();
  assert.equal(doc.attrs['data-pro-icon'], 'standard');
  assert.match(doc.link.a.href, /standard/);
  assert.match(doc.img.a.src, /standard-core/);
} finally { Date.now = realNow; }
console.log('theme-icon-entry: all assertions passed');
