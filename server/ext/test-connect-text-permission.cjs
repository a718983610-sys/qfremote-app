'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t,readOnly){
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);w.sent=[];
 w.engine={location:{href:'https://app.qfremote.top/console-engine/?node=device-A&qfm=frame'},currentNode:{_id:'node//device-A'},desktop:{State:3,nodeid:'node//device-A',m:{}},showDeskTypeEx:text=>w.sent.push(text)};
 if(readOnly)w.engine.desktop.m.stopInput=true;
 run("Sess.active=true;Sess.nodeid='device-A';Sess.vm=11;Sess.frame={contentWindow:window.engine};");return{w,run};
}
test('Unicode typing respects the user/control read-only input flag just like mouse and touch',async t=>{
 const f=await fixture(t,true);assert.equal(f.run('sendDeskText("private text")'),false);assert.equal(f.w.sent.length,0);
});
test('default input permission remains open without requiring a health sample or receipt',async t=>{
 const f=await fixture(t,false);assert.equal(f.run('sendDeskText("normal text")'),true);assert.deepEqual([...f.w.sent],['normal text']);
});
