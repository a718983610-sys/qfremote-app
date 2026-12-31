'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {fixture}=require('./control-fixture.cjs');
const {snapshotResponse}=require('../src/frame-assembler');
test('age alone cannot suppress a complete snapshot or pretend the old observation is fresh',async t=>{
 const {b,k,request}=await fixture(t);k._lastFullFrameMono-=3600000;
 b._requestSharedRefresh=async()=>({ok:false,cause:'fixture-refresh-unavailable'});
 const reply=await request('snapshot');assert.equal(reply.code,200,JSON.stringify(reply.body));
 assert.ok(Buffer.isBuffer(reply.body));assert.equal(k.snapshot().frameFresh,false);
 const wire=snapshotResponse(k.snapshot());assert.equal(wire.headers['X-Bridge-Frame-Complete'],'true');
 assert.equal(wire.headers['X-Bridge-Stale'],'true');assert.equal(wire.headers['X-Bridge-Frame-Fresh'],'false');
});
