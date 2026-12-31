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
test('rate changes alter only the existing compression interval, retaining quality and scale bytes',async()=>{
 const {KvmSession}=require('../src/kvm');const k=new KvmSession({nodeid:'node//PACING-BYTE-FIXTURE'}),packets=[];
 k.paired=true;k.closed=false;k.ctrlClosed=false;k.setSessionGeneration(1);
 k.relay={closed:false,sendBinary:async packet=>{packets.push(Buffer.from(packet));return{status:'SENT_ACCEPTED'};}};
 const original=k.enc.compression();assert.equal((await k.setVideoRate(60)).ok,true);assert.equal((await k.setVideoRate(2)).ok,true);
 for(const packet of packets)assert.deepEqual(packet.subarray(0,8),original.subarray(0,8));
 assert.equal(packets[0].readUInt16BE(8),17);assert.equal(packets[1].readUInt16BE(8),500);
});
