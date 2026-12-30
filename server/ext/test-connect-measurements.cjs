'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t){
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);let now=1000;w.performance.now=()=>now;
 const doc=w.document.implementation.createHTMLDocument('engine');doc.body.innerHTML='<span id="deskstatus">Connected</span><canvas id="Desk" width="640" height="480"></canvas>';
 w.engine={location:{href:'https://app.qfremote.top/console-engine/?node=device-A&qfm=frame'},currentNode:{_id:'node//device-A'},desktop:{State:3,nodeid:'node//device-A',m:{Canvas:{drawImage:()=>{}}}}};w.engineDoc=doc;
 run("Sess.active=true;Sess.gen=3;Sess.nodeid='device-A';Sess.vm=11;Sess.clickT0=100;Sess.t0=500;Sess.frame={contentWindow:window.engine,contentDocument:window.engineDoc};Sess.state='connecting';");
 return{w,run,time:v=>now=v,view:w.document.getElementById('view')};
}
test('a connected label with a non-connected redirector cannot claim transport connected',async t=>{
 const f=await fixture(t);f.w.engine.desktop.State=1;assert.notEqual(f.run('probeFrame()'),'connected');
});
test('connection latency includes resolution and preflight and is not overwritten by reconnect',async t=>{
 const f=await fixture(t);f.run('setConnected(document.getElementById("view"))');assert.equal(f.run('Sess.connectMs'),900);
 f.time(1200);f.run('setLost(document.getElementById("view"))');f.time(1800);f.run('setConnected(document.getElementById("view"))');
 assert.equal(f.run('Sess.connectMs'),900);assert.equal(f.run('Sess.reconnectMs'),600);
});
test('canvas dimensions and FirstDraw screen-size flag cannot invent a first picture or host receipt',async t=>{
 const f=await fixture(t);f.w.engine.desktop.m.FirstDraw=true;f.run('probeFrame();setConnected(document.getElementById("view"));');
 assert.equal(f.run('Sess.firstFrameMs'),null);assert.equal(f.run('Sess.hostReceipt'), 'unavailable');assert.equal(f.run('Sess.inputEchoMs'),null);
 f.time(1400);f.w.engine.desktop.m.Canvas.drawImage('test-tile');assert.equal(f.run('Sess.firstFrameMs'),1300);
});
test('a failed draw and a draw from a superseded device do not fabricate a first picture',async t=>{
 const f=await fixture(t);f.run('probeFrame()');f.run("Sess.nodeid='device-B';");f.w.engine.desktop.m.Canvas.drawImage('old-tile');assert.equal(f.run('Sess.firstFrameMs'),null);
});
