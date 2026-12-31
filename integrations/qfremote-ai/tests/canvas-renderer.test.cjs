'use strict';
const {test,before,after}=require('node:test');const assert=require('node:assert/strict');
const {chromium}=require('playwright');const path=require('node:path');
const {solidJpeg}=require('../../../server/assistbridge/tests/helpers.cjs');
let browser;
before(async()=>{browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});});
after(async()=>browser?.close());
const tile=(w,h,color,x=0,y=0)=>({x,y,w,h,jpegBase64:solidJpeg(w,h,color).toString('base64')});
const frame=(seq,rects)=>({seq,width:32,height:32,current:true,complete:true,rects});
async function page(t){const p=await browser.newPage();t.after(()=>p.close());await p.setContent('<canvas id="screen"></canvas>');
 await p.addScriptTag({path:path.resolve(__dirname,'../canvas-renderer.js')});return p;}
test('real Chromium decodes reused JPEGs, restores moved regions and crops MCU bottom padding',async t=>{
 const p=await page(t),base=tile(32,32,[200,30,30]),patch=tile(8,8,[20,30,220],4,4);
 const result=await p.evaluate(async({base,patch})=>{
   const c=document.querySelector('canvas'),r=QfrCanvasRenderer.createCanvasRenderer({canvas:c});
   await r.submit({seq:1,width:32,height:32,current:true,complete:true,rects:[base,patch]});
   const moved={...patch,x:20,y:20};const paint=await r.submit({seq:2,width:32,height:32,current:true,complete:true,rects:[base,moved]});
   const pixel=(x,y)=>[...c.getContext('2d').getImageData(x,y,1,1).data].slice(0,3);
   const out={old:pixel(5,5),new:pixel(21,21),paint,stats:r.stats()};r.dispose();out.after=r.stats();return out;
 },{base,patch});
 assert.ok(result.old[0]>170&&result.old[2]<60);assert.ok(result.new[2]>180&&result.new[0]<60);
 assert.equal(result.stats.decodes,2);assert.equal(result.stats.cacheHits,2);assert.equal(result.stats.maxPending,1);
 assert.deepEqual(result.paint.damage,{x:4,y:4,w:24,h:24});assert.equal(result.after.decodedBytes,0);
 const padded=tile(32,40,[60,120,40]);await p.evaluate(async f=>{
  const r=QfrCanvasRenderer.createCanvasRenderer({canvas:document.querySelector('canvas')});
  await r.submit(f);r.dispose();
 },frame(3,[{...padded,h:32,encodedHeight:40}]));
});
test('bad coverage, corrupt JPEG and stale sequence never paint a false complete picture',async t=>{
 const p=await page(t),base=tile(32,32,[40,90,120]);const result=await p.evaluate(async f=>{
  const c=document.querySelector('canvas'),r=QfrCanvasRenderer.createCanvasRenderer({canvas:c});let errors=0;
  await r.submit(f);const old=await r.submit({...f,seq:1});
  for(const bad of [{...f,seq:2,rects:[{...f.rects[0],w:8,h:8}]},
    {...f,seq:3,rects:[{...f.rects[0],jpegBase64:'bm90IGpwZWc='}]}]){try{await r.submit(bad);}catch{errors++;}}
  const out={errors,old,stats:r.stats()};r.dispose();return out;
 },frame(1,[base]));assert.equal(result.errors,2);assert.equal(result.old.reason,'old-sequence');assert.equal(result.stats.painted,1);
});
test('a slow decoder keeps one pending recipe and disconnect discards in-flight pixels',async t=>{
 const p=await page(t);const result=await p.evaluate(async f=>{
  const canvas=document.querySelector('canvas');let release;const gate=new Promise(done=>release=done);
  const r=QfrCanvasRenderer.createCanvasRenderer({canvas,decode:async()=>{await gate;return {width:32,height:32,close(){}};},paintTurn:async()=>{}});
  const first=r.submit(f);await Promise.resolve();const discarded=r.submit({...f,seq:2});const last=r.submit({...f,seq:3});
  r.dispose();release();const results=await Promise.all([first,discarded,last]);return {results,stats:r.stats()};
 },frame(1,[tile(32,32,[80,90,100])]));assert.equal(result.stats.maxPending,1);assert.equal(result.stats.painted,0);assert.equal(result.stats.decodedBytes,0);
 assert.equal(result.results[1].reason,'superseded');
});
test('host cursor shapes and hidden state change the real pointer without drawing trails into picture pixels',async t=>{
 const p=await page(t);const result=await p.evaluate(()=>{
  const canvas=document.querySelector('canvas'),r=QfrCanvasRenderer.createCanvasRenderer({canvas});
  r.cursor({shape:'pointer',visible:true});const shown=canvas.style.cursor;
  r.cursor({shape:'none',visible:false});const hidden=canvas.style.cursor;r.reset();const reset=canvas.style.cursor;
  return {shown,hidden,reset,painted:r.stats().painted};
 });assert.deepEqual(result,{shown:'pointer',hidden:'none',reset:'default',painted:0});
});
