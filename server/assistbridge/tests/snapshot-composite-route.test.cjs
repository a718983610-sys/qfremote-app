'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {fixture}=require('./control-fixture.cjs');const {solidJpeg,pixel,near}=require('./helpers.cjs');
function send(k,jpeg,x=0,y=0){const p=Buffer.alloc(8+jpeg.length);p.writeUInt16BE(3);p.writeUInt16BE(p.length,2);p.writeUInt16BE(x,4);p.writeUInt16BE(y,6);jpeg.copy(p,8);k._feedBinary(p);}
test('ordinary snapshot composes already received deltas when the host full-refresh path is unavailable',async t=>{
 const {b,k,request}=await fixture(t);
 send(k,solidJpeg(100,100,[220,30,30]));send(k,solidJpeg(16,16,[20,30,240]),20,20);
 let refreshes=0;b._requestSharedRefresh=async()=>{refreshes++;return{ok:false,cause:'fixture-refresh-unavailable'};};
 const reply=await request('snapshot');assert.equal(reply.code,200,JSON.stringify(reply.body));
 assert.equal(refreshes,0,'complete tile coverage does not need a host refresh');
 assert.ok(near(pixel({jpeg:reply.body},22,22),[20,30,240]));
 assert.ok(near(pixel({jpeg:reply.body},2,2),[220,30,30]));
 assert.ok(near(pixel({jpeg:reply.body},90,90),[220,30,30]));
});
module.exports={send};
