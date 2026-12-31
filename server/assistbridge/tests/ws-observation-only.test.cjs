'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const {WS}=require('../src/ws-client');
test('missing pong and socket inactivity are diagnostics; a writable connection can still carry input bytes',async()=>{
 const socket=new EventEmitter(),writes=[],events=[];
 socket.destroyed=false;socket.writable=true;socket.setNoDelay=()=>{};socket.setKeepAlive=()=>{};socket.setTimeout=()=>{};
 socket.write=(bytes,callback)=>{writes.push(bytes);callback?.();return true;};socket.destroy=()=>{socket.destroyed=true;socket.emit('close');};
 const ws=new WS(socket,Buffer.alloc(0),{pingEnabled:false,pongMissLimit:1,socketTimeoutMs:100,onTransportEvent:e=>events.push(e)});
 try{
  ws._notePongMiss('fixture-missing-pong');
  assert.equal(ws.closed,false,'a missing diagnostic pong cannot close a writable transport');
  socket.emit('timeout');assert.equal(ws.closed,false);
  assert.equal((await ws.sendBinary(Buffer.from([1,2,3]))).status,'SENT_ACCEPTED');assert.ok(writes.length);
  assert.ok(events.some(e=>e.ev==='pong-timeout'));assert.ok(events.some(e=>e.ev==='socket-timeout'));
  socket.destroy();assert.equal(ws.closed,true);
  assert.notEqual((await ws.sendBinary(Buffer.from([4]))).status,'SENT_ACCEPTED');
 }finally{ws.terminate();}
});
