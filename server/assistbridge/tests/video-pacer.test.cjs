'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {createVideoPacer}=require('../src/video-pacer');
test('short ordinary buffer drains never reduce the fast source target',()=>{
 let clock=0;const requests=[],p=createVideoPacer({now:()=>clock,requestRate:x=>requests.push(x)});
 for(let i=0;i<100;i++){p.blocked();clock+=30;p.tick();p.drained();clock+=20;p.tick();}
 assert.deepEqual(requests,[]);assert.equal(p.view().requestedFps,60);assert.equal(p.view().qualityChanged,false);
});
test('persistent measured write pressure paces full-quality frames and automatically returns to the original target',()=>{
 let clock=0;const requests=[],p=createVideoPacer({now:()=>clock,requestRate:x=>requests.push(x)});
 p.blocked();clock=249;p.tick();assert.equal(requests.length,0);
 clock=400;p.tick();assert.equal(p.view().requestedFps,2);p.drained();
 for(let i=0;i<8;i++){clock+=2000;p.tick();}
 assert.equal(p.view().requestedFps,60);assert.equal(requests.at(-1),60);
 assert.equal(p.view().hostRateApplied,false,'only the request is observed');
 p.stop();p.blocked();clock+=10000;p.tick();assert.equal(requests.at(-1),60);
});
