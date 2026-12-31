'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');const {setTimeout:delay}=require('node:timers/promises');
const {fixture}=require('./control-fixture.cjs');
test('a complete quiet desktop remains observable with honest age instead of terminating its stream',async t=>{
 const {b,k,opened}=await fixture(t);k._lastFullFrameMono-=3600000;
 const req=new EventEmitter(),res=new EventEmitter(),parts=[];let ended=false;
 res.writeHead=status=>{res.status=status;};res.write=part=>{parts.push(Buffer.isBuffer(part)?part:Buffer.from(part));return true;};
 res.end=()=>{ended=true;};t.after(()=>req.emit('close'));
 await b._routeObserveStream(req,res,opened.observeToken);assert.equal(res.status,200);
 await delay(1100);
 assert.equal(ended,false,'observation age must not disconnect the viewer');
 const wire=Buffer.concat(parts).toString('latin1');
 assert.match(wire,/Content-Type: image\/jpeg/);assert.match(wire,/X-Bridge-Frame-Complete: true/);
 assert.match(wire,/X-Bridge-Frame-Fresh: stale/);assert.match(wire,/X-Bridge-Frame-Age-Ms: [1-9][0-9]{6,}/);
 assert.equal(k.snapshot().frameFresh,false);req.emit('close');assert.equal(ended,true);
});
