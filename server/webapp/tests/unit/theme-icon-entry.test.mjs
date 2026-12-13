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
console.log('theme-icon-entry: all assertions passed');

{ let cb=null; const d2=fakeDoc();
  const win={document:{...d2,body:null},__QF_BOOT__:{entitlement:{proActive:true,proUntil:Date.now()+1000}},addEventListener(){},setTimeout:(f)=>{cb=f;return 1;},clearTimeout(){}};
  initThemeIconEntry(win); assert.equal(d2.attrs['data-pro-icon'],'pro'); assert.ok(cb); cb();
  assert.equal(d2.attrs['data-pro-icon'],'standard'); }
