'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');const {setTimeout:delay}=require('node:timers/promises');
const {fixture,NODE}=require('./control-fixture.cjs');const {claimFromProState,mintTicket}=require('../src/fast-lane-gate');
test('persistent stream backpressure requests a lower source rate while authorized input remains usable',async t=>{
 const {b,token}=await fixture(t,{open:false});const rates=[];
 const request=async(path,body,headers={})=>{
  const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);req.method=body?'POST':'GET';req.url=path;
  req.headers={authorization:'Bearer '+token.plaintext,...headers};
  const res={writeHead(code){this.code=code;},end(text){this.body=JSON.parse(text);}};await b._handle(req,res);return res;
 };
 assert.equal((await request('/session/open',{nodeId:NODE})).code,200);const k=b.session.kvm;
 // This records rate REQUESTS, never claims the simulated host applied them.
 k.setVideoRate=async fps=>{rates.push(fps);return {status:'SENT_ACCEPTED'};};
 b.cfg.entitlementSecret='local-pacing-fixture-secret';b.fastAuthority=()=>true;b.cfg.fastBackpressureResetMs=2500;
 const ticket=mintTicket(claimFromProState({permanent:true},Date.now(),{account:'fixture',deviceId:'fixture-device',keyId:'fixture-key'}),b.cfg.entitlementSecret);
 const headers={'x-qfr-entitlement':ticket};assert.equal((await request('/session/'+b.session.id+'/fast/open',{channel:'video'},headers)).code,200);
 const req=Readable.from([]);req.method='GET';req.url='/session/'+b.session.id+'/fast/stream';req.headers={...headers,authorization:'Bearer '+token.plaintext};
 const response=new EventEmitter();response.drop=true;response.lines=[];response.writeHead=()=>{};
 response.write=line=>{response.lines.push(JSON.parse(line));return !response.drop;};response.end=()=>{};response.destroy=()=>{response.destroyed=true;};
 t.after(()=>response.emit('close'));
 // The stream handler receives a real request via the same signed fast path.
 await b._handle(req,response);
 await delay(400);
 assert.ok(rates.some(fps=>fps<60),JSON.stringify({rates,lines:response.lines}));
 const sent=await b.fastSendInput({opId:'input-under-pressure',tier:'snapshot',kind:'key',code:65});assert.equal(sent.ok,true);
 response.drop=false;response.emit('drain');
});
